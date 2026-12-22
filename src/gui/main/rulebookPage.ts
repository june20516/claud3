// 관리 창 › 하네스 › 룰북(spec 3c-2a)의 main 쪽 처리: 전역 룰북 읽기·버전 확인 저장, 프로젝트별 읽는 파일 목록, 열기.
// Electron을 모른다(파일 열기는 주입).
import { stat, realpath } from "node:fs/promises";
import { basename, extname } from "node:path";

import { findProjectRoot, readRulebookChain } from "../../harness/config/rulebook.js";
import type { HarnessStore } from "../../harness/store/store.js";
import { rulebookVersion } from "../../harness/store/store.js";
import { shortenDirectory } from "../../workspaceInfo.js";
import {
  RULEBOOK_MAX_BYTES,
  type RulebookDoc,
  type RulebookFile,
  type RulebookFiles,
  type RulebookSaveResult,
} from "../shared/ipc.js";
import { isExecutable, type FileShell } from "./fileAccess.js";

export interface RulebookPageDeps {
  store: Pick<HarnessStore, "paths" | "readRulebook" | "writeRulebookIf">;
  /** 디렉터리마다 읽는 룰북 파일 이름(앱 설정 `rulebookNames`, 없으면 하네스 기본) */
  rulebookNames(): readonly string[];
  /** 최근 프로젝트 경로(최근순) */
  recentProjects(): Promise<string[]>;
  homeDir: string;
  /** 기본 앱으로 열기·Finder에서 위치 보이기(보조 패널 파일 접근과 같은 계약) */
  shell: FileShell;
  onWarning(text: string): void;
}

export interface RulebookPage {
  read(): Promise<RulebookDoc>;
  save(text: string, baseVersion: string, force: boolean): Promise<RulebookSaveResult>;
  files(projectPath?: string): Promise<RulebookFiles>;
  open(path: string): Promise<boolean>;
}

export function createRulebookPage(deps: RulebookPageDeps): RulebookPage {
  const { store } = deps;
  /** 가장 최근 목록 요청의 경로. 열기는 이 안의 것만 받는다 */
  let listed = new Set<string>();
  /** 목록 요청 순번. 늦게 끝난 옛 요청이 열기 허용 목록을 바꾸지 않게 한다 */
  let filesRequest = 0;

  async function read(): Promise<RulebookDoc> {
    try {
      const text = await store.readRulebook();
      return { text, version: rulebookVersion(text) };
    } catch {
      return { error: "read" };
    }
  }

  async function save(text: string, baseVersion: string, force: boolean): Promise<RulebookSaveResult> {
    if (Buffer.byteLength(text, "utf8") > RULEBOOK_MAX_BYTES) return { ok: false, reason: "tooLarge" };
    try {
      const result = await store.writeRulebookIf(text, baseVersion, force);
      return result.written ? { ok: true, version: result.version } : { ok: false, reason: "conflict" };
    } catch (error) {
      deps.onWarning(`룰북을 저장하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
      return { ok: false, reason: "write" };
    }
  }

  const fileOf = (path: string, kind: RulebookFile["kind"], empty: boolean): RulebookFile => ({
    path,
    display: shortenDirectory(path, deps.homeDir),
    kind,
    empty,
  });

  async function files(projectPath?: string): Promise<RulebookFiles> {
    const request = ++filesRequest;
    try {
      const recent = await deps.recentProjects();
      const globalPath = store.paths.rulebook;
      const globalEmpty = (await store.readRulebook()).trim() === "";
      const list: RulebookFile[] = [fileOf(globalPath, "global", globalEmpty)];
      const selected = projectPath !== undefined && recent.includes(projectPath) ? projectPath : recent[0];
      if (selected !== undefined) {
        // 대화와 같은 함수·같은 루트로 만든다. cwd는 루트(하위 폴더 룰북은 대화 중에 더해지므로 보이지 않는다)
        const projectRoot = await findProjectRoot(selected);
        const chain = await readRulebookChain({
          globalRulebook: globalPath,
          projectRoot,
          cwd: projectRoot,
          names: deps.rulebookNames(),
          homeDir: deps.homeDir,
          onWarning: deps.onWarning,
        });
        for (const file of chain.files) {
          if (file !== globalPath) list.push(fileOf(file, "project", false));
        }
      }
      if (request === filesRequest) listed = new Set(list.map((file) => file.path));
      return {
        projects: recent.map((path) => ({ path, label: basename(path) || path })),
        ...(selected === undefined ? {} : { selected }),
        files: list,
      };
    } catch {
      return { error: "read" };
    }
  }

  /**
   * 목록에 든 경로를 링크를 푼 실제 경로로 판정해 연다. 프로젝트 룰북은 남의 저장소 파일이라 링크 뒤에 실행 파일이 있을 수
   * 있다: 실행될 수 있으면(보조 패널과 같은 판정) 열지 않고 Finder에서 위치만 보이고, 일반 `.md` 파일만 기본 앱으로 연다
   */
  async function open(path: string): Promise<boolean> {
    if (!listed.has(path)) return false;
    try {
      const real = await realpath(path);
      if (!(await stat(real)).isFile()) return false;
      if (await isExecutable(real)) {
        deps.shell.showItemInFolder(real);
        return true;
      }
      if (extname(real).toLowerCase() !== ".md") return false;
      return (await deps.shell.openPath(real)) === "";
    } catch {
      return false;
    }
  }

  return { read, save, files, open };
}
