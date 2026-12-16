/** 사용자 훅을 하네스 훅 처리기로 만든다(spec 2 6절). */

import { mergeOutcomes, type HookHandler, type HookHandlers, type HookInput, type HookOutcome, type HookPoint } from "../hooks.js";
import type { HookCommandSpec } from "../store/types.js";
import { interpretHookResult, toHookStdin, unsupportedFieldWarning } from "./output.js";
import { runHookCommand } from "./spawn.js";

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

const HOOK_POINTS: readonly HookPoint[] = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "PreCompact",
  "SubagentStop",
  "Notification",
  "PermissionRequest",
  "StopFailure",
];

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

export function createUserHookHandlers(source: () => UserHookSet, deps: UserHookDeps): HookHandlers {
  const warnedFields = new Set<string>();
  const warnedMatchers = new Set<string>();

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
    const result = await runHookCommand(spec, stdin, {
      cwd: input.cwd,
      env,
      timeoutMs: commandTimeoutMs(input.point, spec),
      signal,
    });
    // 분배기가 이미 기다림을 그만둔 결과는 쓰지도 경고하지도 않는다
    if (signal.aborted) return {};
    const interpreted = interpretHookResult(input.point, result, spec);
    if (interpreted.warning !== undefined) deps.onWarning(interpreted.warning);
    for (const field of interpreted.unsupportedFields ?? []) {
      if (warnedFields.has(field)) continue;
      warnedFields.add(field);
      deps.onWarning(unsupportedFieldWarning(field));
    }
    return interpreted.outcome;
  }

  /** async 훅: 기다리지 않고 결과를 버린다. 턴의 abort와는 묶지 않고 시간 제한만 둔다 */
  function runDetached(input: HookInput, spec: HookCommandSpec, stdin: string, env: Record<string, string | undefined>): void {
    void runHookCommand(spec, stdin, {
      cwd: input.cwd,
      env,
      timeoutMs: commandTimeoutMs(input.point, spec),
      signal: new AbortController().signal,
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
        for (const group of groups) {
          const env = set.env(group);
          for (const spec of group.hooks) {
            if (spec.async === true) runDetached(input, spec, stdin, env);
            else pending.push(runOne(input, spec, stdin, env, signal));
          }
        }
        return mergeOutcomes(point, await Promise.all(pending));
      },
    };
  }

  const handlers: HookHandlers = {};
  for (const point of HOOK_POINTS) handlers[point] = handlerFor(point);
  return handlers;
}
