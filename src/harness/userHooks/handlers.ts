/** 사용자 훅을 하네스 훅 처리기로 만든다(spec 2 6절). */

import { mergeOutcomes, type HookHandler, type HookHandlers, type HookInput, type HookOutcome, type HookPoint } from "../hooks.js";
import { HOOK_EVENT_NAMES, type HookCommandSpec } from "../store/types.js";
import { interpretHookResult, toHookStdin, unsupportedFieldWarning, type HookRunResult } from "./output.js";
import { KILL_GRACE_MS, runHookCommand, signalProcessGroup, type RunHookOptions } from "./spawn.js";

export interface ResolvedHookGroup {
  matcher?: string;
  hooks: HookCommandSpec[];
  origin: "app" | "plugin" | "project";
  pluginRoot?: string;
  pluginData?: string;
}

export interface UserHookSet {
  groups: Partial<Record<HookPoint, ResolvedHookGroup[]>>;
  /** 그룹의 훅을 실행할 환경 변수(`buildHookEnv`) */
  env: (group: ResolvedHookGroup) => Record<string, string | undefined>;
}

export interface UserHookDeps {
  onWarning: (message: string) => void;
}

export interface UserHookHandlers {
  /** 분배기에 넘길 12개 지점 처리기 */
  handlers: HookHandlers;
  /** 실행 중인 훅(async 포함)의 프로세스 그룹에 SIGTERM, 1초 뒤에도 남았으면 SIGKILL을 보낸다 */
  close(): Promise<void>;
}

/** Claude Code 기본 시간 제한 */
const DEFAULT_TIMEOUT_MS = 600_000;
const USER_PROMPT_SUBMIT_TIMEOUT_MS = 30_000;
const SESSION_END_TIMEOUT_MS = 1_500;
const SESSION_END_MAX_TIMEOUT_MS = 60_000;
/** 분배기가 처리기를 기다리는 시간은 훅 시간 제한에 이만큼 더한다(프로세스를 끝낼 여유) */
const DISPATCH_MARGIN_MS = 1_000;

/** 하네스 프로세스 환경 + `CLAUDE_PROJECT_DIR`, 플러그인 훅이면 `CLAUDE_PLUGIN_ROOT`·`CLAUDE_PLUGIN_DATA` */
export function buildHookEnv(
  projectDir: string,
  group: ResolvedHookGroup,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base, CLAUDE_PROJECT_DIR: projectDir };
  if (group.origin === "plugin") {
    if (group.pluginRoot !== undefined) env.CLAUDE_PLUGIN_ROOT = group.pluginRoot;
    if (group.pluginData !== undefined) env.CLAUDE_PLUGIN_DATA = group.pluginData;
  }
  return env;
}

/** 훅 명령 하나의 시간 제한 */
function commandTimeoutMs(point: HookPoint, spec: HookCommandSpec): number {
  if (point === "SessionEnd") {
    return spec.timeout === undefined ? SESSION_END_TIMEOUT_MS : Math.min(spec.timeout * 1000, SESSION_END_MAX_TIMEOUT_MS);
  }
  if (spec.timeout !== undefined) return spec.timeout * 1000;
  return point === "UserPromptSubmit" ? USER_PROMPT_SUBMIT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

/** matcher를 맞춰 볼 대상. undefined면 matcher를 보지 않는 지점 */
function matchTarget(input: HookInput): string | undefined {
  switch (input.point) {
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionRequest":
      return input.toolName;
    case "SessionStart":
      return input.source;
    case "SessionEnd":
      return input.reason;
    case "PreCompact":
      return input.trigger;
    case "Notification":
      return input.notificationType;
    default:
      return undefined;
  }
}

/** 같은 명령인지 가르는 키(command와 args) */
function commandKey(spec: HookCommandSpec): string {
  return JSON.stringify([spec.command, spec.args ?? null]);
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

export function createUserHookHandlers(source: () => UserHookSet, deps: UserHookDeps): UserHookHandlers {
  const warnedFields = new Set<string>();
  const warnedMatchers = new Set<string>();
  /** close가 abort한다. 모든 훅 실행이 이 signal에도 묶인다 */
  const closing = new AbortController();
  /** 실행 중인 훅의 프로세스 그룹 id와 실행 */
  const liveGroups = new Set<number>();
  const running = new Set<Promise<HookRunResult>>();

  /** 실행을 추적하며 훅 명령을 돌린다. signal은 close와 묶은 것으로 바꿔 넘긴다 */
  function runTracked(spec: HookCommandSpec, stdin: string, opts: RunHookOptions): Promise<HookRunResult> {
    let pgid: number | undefined;
    const pending = runHookCommand(spec, stdin, {
      ...opts,
      onSpawn: (id) => {
        pgid = id;
        liveGroups.add(id);
      },
    });
    running.add(pending);
    void pending.then(() => {
      running.delete(pending);
      if (pgid !== undefined) liveGroups.delete(pgid);
    });
    return pending;
  }

  /** 정규식 전체 일치. 빈 값·`*`는 전부, 잘못된 정규식은 한 번 경고하고 맞지 않는 것으로 본다 */
  function matches(matcher: string | undefined, target: string | undefined): boolean {
    if (target === undefined || matcher === undefined || matcher === "" || matcher === "*") return true;
    try {
      return new RegExp(`^(?:${matcher})$`).test(target);
    } catch {
      if (!warnedMatchers.has(matcher)) {
        warnedMatchers.add(matcher);
        deps.onWarning(`훅 matcher "${matcher}"는 정규식이 아니라 건너뜁니다`);
      }
      return false;
    }
  }

  async function runOne(
    input: HookInput,
    spec: HookCommandSpec,
    stdin: string,
    env: Record<string, string | undefined>,
    signal: AbortSignal,
  ): Promise<HookOutcome> {
    const combined = AbortSignal.any([signal, closing.signal]);
    const result = await runTracked(spec, stdin, {
      cwd: input.cwd,
      env,
      timeoutMs: commandTimeoutMs(input.point, spec),
      signal: combined,
    });
    // 분배기가 기다림을 그만뒀거나 닫는 중이면 결과를 쓰지도 경고하지도 않는다
    if (combined.aborted) return {};
    const interpreted = interpretHookResult(input.point, result, spec);
    if (interpreted.warning !== undefined) deps.onWarning(interpreted.warning);
    for (const field of interpreted.unsupportedFields ?? []) {
      if (warnedFields.has(field)) continue;
      warnedFields.add(field);
      deps.onWarning(unsupportedFieldWarning(field));
    }
    return interpreted.outcome;
  }

  /** async 훅: 기다리지 않고 결과를 버린다. 턴의 abort와는 묶지 않고 시간 제한과 close만 둔다 */
  function runDetached(input: HookInput, spec: HookCommandSpec, stdin: string, env: Record<string, string | undefined>): void {
    void runTracked(spec, stdin, {
      cwd: input.cwd,
      env,
      timeoutMs: commandTimeoutMs(input.point, spec),
      signal: closing.signal,
    });
  }

  function handlerFor(point: HookPoint): HookHandler {
    return {
      get timeoutMs() {
        const timeouts = (source().groups[point] ?? [])
          .flatMap((group) => group.hooks)
          .filter((spec) => spec.async !== true)
          .map((spec) => commandTimeoutMs(point, spec));
        return timeouts.length > 0 ? Math.max(...timeouts) + DISPATCH_MARGIN_MS : undefined;
      },

      async run(input, signal) {
        const set = source();
        const target = matchTarget(input);
        const groups = (set.groups[point] ?? []).filter((group) => matches(group.matcher, target));
        if (groups.length === 0) return {};

        const stdin = JSON.stringify(toHookStdin(input));
        const pending: Promise<HookOutcome>[] = [];
        // 같은 명령이 여러 그룹에 있으면 처음 것(그 그룹의 환경)만 실행한다
        const seen = new Set<string>();
        for (const group of groups) {
          const env = set.env(group);
          for (const spec of group.hooks) {
            const key = commandKey(spec);
            if (seen.has(key)) continue;
            seen.add(key);
            if (spec.async === true) runDetached(input, spec, stdin, env);
            else pending.push(runOne(input, spec, stdin, env, signal));
          }
        }
        return mergeOutcomes(point, await Promise.all(pending));
      },
    };
  }

  const handlers: HookHandlers = {};
  for (const point of HOOK_EVENT_NAMES) handlers[point] = handlerFor(point);

  return {
    handlers,
    async close() {
      const groups = [...liveGroups];
      // 각 실행이 abort를 받아 그룹에 SIGTERM을 보낸다
      closing.abort();
      await Promise.all(running);
      // SIGKILL 타이머는 앱 종료를 붙잡지 않으므로, 남은 그룹이 있으면 여기서 기다렸다가 직접 보낸다
      const remaining = groups.filter(groupAlive);
      if (remaining.length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS));
      for (const pgid of remaining) signalProcessGroup(pgid, "SIGKILL");
    },
  };
}
