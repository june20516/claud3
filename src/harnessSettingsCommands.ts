/**
 * `/permissions`·`/trust` 명령 (spec 2 5절 "터미널 명령"). 하네스 저장소의 권한 규칙과 프로젝트 신뢰 설정을 보고 바꾼다.
 * 프로젝트 설정의 키는 구성 해석·시작 질문과 같은 프로젝트 루트다.
 */
import { relative } from "node:path";
import { findProjectRoot } from "./harness/config/rulebook.js";
import { projectSettingFiles, resolveHarnessConfig } from "./harness/config/resolve.js";
import { parseRule } from "./harness/permissionRules/parse.js";
import type { HarnessStore } from "./harness/store/store.js";
import type { RuleLists } from "./harness/store/types.js";

export interface HarnessSettingsDeps {
  store: HarnessStore;
  cwd: string;
  homeDir: string;
  onWarning: (message: string) => void;
}

type RuleKind = keyof RuleLists;
const RULE_KINDS: readonly RuleKind[] = ["allow", "ask", "deny"];

const PERMISSIONS_USAGE = "사용법: /permissions [rm <번호> | global on|off | new-projects ask|apply]";
const TRUST_USAGE = "사용법: /trust [on|off]";
const APPLY_NOTE = "다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear";
const REPOSITORY_RULE_MESSAGE = "저장소 규칙은 여기서 지울 수 없습니다. 그 프로젝트의 .claude/settings 파일에서 지워 주세요";
const UNTRUSTED_NOTE = "저장소 규칙은 신뢰하지 않아 읽지 않습니다 (/trust on)";
const UNDECIDED = "아직 정하지 않음 (지금은 신뢰하지 않음으로 동작)";

/** 출력에 나온 한 줄. `rm <번호>`가 같은 순서로 대상을 찾는다 */
interface RuleEntry {
  number: number;
  kind: RuleKind;
  text: string;
  source: "global" | "project" | "repository";
}

interface PermissionsView {
  sections: { title: string; entries: RuleEntry[] }[];
  entries: RuleEntry[];
  trusted: boolean;
  newProjects: "ask" | "apply";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function entriesOf(lists: RuleLists, source: RuleEntry["source"], start: number): RuleEntry[] {
  const entries: RuleEntry[] = [];
  for (const kind of RULE_KINDS) {
    for (const text of lists[kind]) entries.push({ number: start + entries.length, kind, text, source });
  }
  return entries;
}

/** 지금 보이는 규칙 전부. 번호는 전역 → 이 프로젝트 → 저장소 순으로 매긴다 */
async function readView(deps: HarnessSettingsDeps): Promise<PermissionsView> {
  const { store } = deps;
  const projectRoot = await findProjectRoot(deps.cwd);
  const project = await store.readProject(projectRoot);
  const global = await store.readPermissions();
  const applied = project.applyGlobal ?? true;
  const trusted = project.trusted ?? false;
  // 저장소 규칙은 구성 해석이 읽은 값을 쓴다: 목록은 (전역) → 프로젝트 → settings.json → settings.local.json 순이다
  let repository: RuleLists = { allow: [], ask: [], deny: [] };
  if (trusted) {
    const config = await resolveHarnessConfig({
      store,
      cwd: deps.cwd,
      homeDir: deps.homeDir,
      userConfig: {},
      onWarning: deps.onWarning,
    });
    const files = config.rules.lists.slice(applied ? 2 : 1);
    repository = {
      allow: files.flatMap((list) => list.allow),
      ask: files.flatMap((list) => list.ask),
      deny: files.flatMap((list) => list.deny),
    };
  }
  const globalEntries = entriesOf(global, "global", 1);
  const projectEntries = entriesOf(project.permissions, "project", globalEntries.length + 1);
  const repositoryEntries = entriesOf(repository, "repository", globalEntries.length + projectEntries.length + 1);
  return {
    sections: [
      { title: applied ? "전역" : "전역(적용 안 함)", entries: globalEntries },
      { title: "이 프로젝트", entries: projectEntries },
      { title: "저장소", entries: repositoryEntries },
    ],
    entries: [...globalEntries, ...projectEntries, ...repositoryEntries],
    trusted,
    newProjects: global.newProjects,
  };
}

function entryLine(entry: RuleEntry): string {
  const invalid = "invalid" in parseRule(entry.text) ? " (해석 못함)" : "";
  return `${entry.number}. ${entry.kind} ${entry.text}${invalid}`;
}

function formatView(view: PermissionsView): string {
  const lines: string[] = [];
  for (const section of view.sections) {
    if (section.entries.length === 0) continue;
    lines.push(section.title, ...section.entries.map(entryLine));
  }
  if (lines.length === 0) lines.push("적용 중인 규칙이 없습니다");
  if (!view.trusted) lines.push(UNTRUSTED_NOTE);
  lines.push(`새 프로젝트: ${view.newProjects}`);
  return lines.join("\n");
}

/** 목록에서 같은 규칙을 지운다. 그 사이 디스크가 바뀌었으면 같은 글의 첫 항목을 지운다 */
function withoutRule(list: string[], index: number, text: string): string[] {
  const at = list[index] === text ? index : list.indexOf(text);
  return at < 0 ? list : list.filter((_, i) => i !== at);
}

async function removeRule(deps: HarnessSettingsDeps, argument: string): Promise<string> {
  if (!/^\d+$/.test(argument)) return PERMISSIONS_USAGE;
  const view = await readView(deps);
  const entry = view.entries.find((candidate) => candidate.number === Number(argument));
  if (entry === undefined) {
    return view.entries.length === 0 ? "지울 규칙이 없습니다" : `1~${view.entries.length}번 중에서 골라 주세요`;
  }
  if (entry.source === "repository") return REPOSITORY_RULE_MESSAGE;
  // 번호는 전체 순서이므로 종류별 목록 안의 위치로 바꾼다
  const sameKind = view.entries.filter((candidate) => candidate.source === entry.source && candidate.kind === entry.kind);
  const index = sameKind.indexOf(entry);
  if (entry.source === "global") {
    await deps.store.updatePermissions((previous) => ({
      ...previous,
      [entry.kind]: withoutRule(previous[entry.kind], index, entry.text),
    }));
  } else {
    const projectRoot = await findProjectRoot(deps.cwd);
    await deps.store.updateProject(projectRoot, (previous) => ({
      ...previous,
      permissions: { ...previous.permissions, [entry.kind]: withoutRule(previous.permissions[entry.kind], index, entry.text) },
    }));
  }
  return `지웠습니다: ${entry.kind} ${entry.text}\n${APPLY_NOTE}`;
}

async function setApplyGlobal(deps: HarnessSettingsDeps, apply: boolean): Promise<string> {
  const projectRoot = await findProjectRoot(deps.cwd);
  await deps.store.updateProject(projectRoot, (previous) => ({ ...previous, applyGlobal: apply }));
  return `${apply ? "이 프로젝트에 전역 규칙을 적용합니다" : "이 프로젝트에 전역 규칙을 적용하지 않습니다"}\n${APPLY_NOTE}`;
}

async function setNewProjects(deps: HarnessSettingsDeps, value: "ask" | "apply"): Promise<string> {
  await deps.store.updatePermissions((previous) => ({ ...previous, newProjects: value }));
  const message = value === "apply" ? "새 프로젝트는 전역 규칙을 묻지 않고 적용합니다" : "새 프로젝트는 전역 규칙을 적용할지 묻습니다";
  return `${message}\n${APPLY_NOTE}`;
}

async function permissionsOutput(deps: HarnessSettingsDeps, argument: string): Promise<string> {
  const [verb, value, ...extra] = argument.split(/\s+/).filter((part) => part !== "");
  if (verb === undefined) return formatView(await readView(deps));
  if (extra.length > 0 || value === undefined) return PERMISSIONS_USAGE;
  if (verb === "rm") return removeRule(deps, value);
  if (verb === "global" && (value === "on" || value === "off")) return setApplyGlobal(deps, value === "on");
  if (verb === "new-projects" && (value === "ask" || value === "apply")) return setNewProjects(deps, value);
  return PERMISSIONS_USAGE;
}

/** 쓰기 실패는 예외 없이 이유를 담은 문구로 낸다 */
export async function runPermissionsCommand(deps: HarnessSettingsDeps, argument: string): Promise<string> {
  try {
    return await permissionsOutput(deps, argument);
  } catch (error) {
    return `권한 설정을 저장하지 못했습니다: ${errorText(error)}`;
  }
}

async function trustReport(deps: HarnessSettingsDeps): Promise<string> {
  const projectRoot = await findProjectRoot(deps.cwd);
  const { trusted } = await deps.store.readProject(projectRoot);
  const state = trusted === null ? UNDECIDED : trusted ? "예" : "아니오";
  const files = await projectSettingFiles(projectRoot);
  const fileLines = files.length === 0 ? ["읽는 파일: 없음"] : ["읽는 파일:", ...files.map((file) => `  ${relative(projectRoot, file) || file}`)];
  return [`신뢰: ${state}`, ...fileLines].join("\n");
}

async function setTrusted(deps: HarnessSettingsDeps, trusted: boolean): Promise<string> {
  const projectRoot = await findProjectRoot(deps.cwd);
  await deps.store.updateProject(projectRoot, (previous) => ({ ...previous, trusted }));
  return `${trusted ? "이 프로젝트를 신뢰합니다" : "이 프로젝트를 신뢰하지 않습니다"}\n${APPLY_NOTE}`;
}

export async function runTrustCommand(deps: HarnessSettingsDeps, argument: string): Promise<string> {
  try {
    const value = argument.trim();
    if (value === "") return await trustReport(deps);
    if (value === "on" || value === "off") return await setTrusted(deps, value === "on");
    return TRUST_USAGE;
  } catch (error) {
    return `신뢰 설정을 처리하지 못했습니다: ${errorText(error)}`;
  }
}
