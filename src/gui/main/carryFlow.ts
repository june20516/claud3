// 이어가기 흐름(spec 6.1절): 요약해서 새 대화로 이어가기와 다른 인격에게 넘기기의 순서를 조립한다.
// Electron을 모른다. 창마다 하나를 만들고 한 번에 한 흐름만 돈다.
import { GREETING_REQUEST, handoffRequest, SUMMARY_REQUEST } from "../../app/carryPrompts.js";
import type { CarryOver } from "../../harness/carryOver.js";
import type { CarryChoice, CarryState, MainToRenderer } from "../shared/ipc.js";
import type { ConversationHost } from "./conversationHost.js";

export type CarryHost = Pick<
  ConversationHost,
  | "sessionId"
  | "persona"
  | "displayName"
  | "hasRecord"
  | "replaceSession"
  | "runInjectedTurn"
  | "recordHandoffOut"
  | "interrupt"
>;

export interface CarryFlowDeps {
  host(): CarryHost | undefined;
  displayNameOf(persona: string): Promise<string>;
  reserve(persona: string): { ok: true } | { ok: false; focusHolder(): void };
  release(): void;
  /**
   * 인격을 바꿔 새 호스트를 열고 시작이 끝나길 기다린다. 열지 못하면 undefined.
   * carryOver가 undefined면 이어받지 않은 빈 새 세션(첫 마디 없음)
   */
  switchPersona(persona: string, carryOver: CarryOver | undefined): Promise<CarryHost | undefined>;
  post(message: MainToRenderer): void;
  warn(text: string): void;
}

export interface CarryFlow {
  summarize(): Promise<void>;
  handOff(persona: string): Promise<void>;
  resolveFailure(choice: CarryChoice): Promise<void>;
  retryGreeting(): Promise<void>;
  /** 창을 닫음·앱 종료: 진행 중 턴을 멈추고 예약을 푼다 */
  cancel(): Promise<void>;
  /** 마지막으로 화면에 보낸 진행 상태. 흐름이 없으면 idle(화면을 다시 불러오면 다시 보낸다) */
  state(): CarryState;
  readonly active: boolean;
}

export const SUMMARY_FAILED_WARNING = "요약하지 못했어요";
export const HANDOFF_FAILED_WARNING = "인수인계 글을 받지 못했어요";
export const HANDOFF_RECORD_FAILED_WARNING = "인수인계를 기록하지 못했어요";
export const SWITCH_FAILED_WARNING = "인격을 바꾸지 못했어요";
export const FRESH_FAILED_WARNING = "새 대화를 열지 못했어요";
export const REOPEN_FAILED_WARNING = "원래 대화를 다시 열지 못했어요";

/** 사용자의 선택을 기다리는 실패 */
type Failure =
  /** reopenSessionId: 화면을 비운 뒤 옮기지 못했으면, 그만둘 때 다시 열 원래 세션 */
  | { kind: "summary"; reopenSessionId?: string }
  | { kind: "handoff"; persona: string };

/** 진행 중인 흐름 하나. 그만두면 cancelled가 켜지고, 남은 단계는 아무것도 하지 않는다 */
interface Run {
  cancelled: boolean;
  /** 지금 앱의 턴을 돌리는 호스트. 그만둘 때 멈춘다 */
  turnHost?: CarryHost;
  failure?: Failure;
  /** 마지막으로 화면에 보낸 진행 상태 */
  shown: CarryState;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createCarryFlow(deps: CarryFlowDeps): CarryFlow {
  let current: Run | undefined;
  /** 첫 마디를 받지 못한 새 호스트 */
  let greetingRetryHost: CarryHost | undefined;

  function begin(): Run {
    greetingRetryHost = undefined;
    current = { cancelled: false, shown: { phase: "idle" } };
    return current;
  }

  function end(run: Run): void {
    if (current === run) current = undefined;
  }

  function show(run: Run, state: CarryState): void {
    run.shown = state;
    deps.post({ channel: "carry:state", state });
  }

  function finish(run: Run): void {
    end(run);
    show(run, { phase: "idle" });
  }

  function fail(run: Run, failure: Failure): void {
    run.failure = failure;
    show(run, { phase: "failed", kind: failure.kind });
  }

  async function runTurn(
    run: Run,
    host: CarryHost,
    text: string,
    options: Parameters<CarryHost["runInjectedTurn"]>[1],
  ): Promise<string> {
    run.turnHost = host;
    try {
      return await host.runInjectedTurn(text, options);
    } finally {
      delete run.turnHost;
    }
  }

  async function summarizeAndReplace(run: Run, reopenSessionId: string | undefined): Promise<void> {
    const host = deps.host();
    const fromSessionId = host?.sessionId;
    if (host === undefined || fromSessionId === undefined) {
      finish(run);
      return;
    }
    show(run, { phase: "summarizing" });
    let summary: string;
    try {
      summary = await runTurn(run, host, SUMMARY_REQUEST, { tag: "carrySummary", blockTools: true, hidden: true });
    } catch (error) {
      if (run.cancelled) return;
      deps.warn(`${SUMMARY_FAILED_WARNING}: ${errorText(error)}`);
      fail(run, { kind: "summary", ...(reopenSessionId === undefined ? {} : { reopenSessionId }) });
      return;
    }
    if (run.cancelled) return;
    const carryOver: CarryOver = { kind: "summary", fromSessionId, text: summary.trim() };
    const replaced = await host.replaceSession(undefined, { carryOver });
    if (run.cancelled) return;
    // 옮기지 못했어도 화면은 이미 비워졌다
    if (replaced) finish(run);
    else fail(run, { kind: "summary", reopenSessionId: reopenSessionId ?? fromSessionId });
  }

  async function displayNameOrPersona(persona: string): Promise<string> {
    try {
      return await deps.displayNameOf(persona);
    } catch {
      return persona;
    }
  }

  /** 인격을 바꾼다. 열지 못하면 예약을 푼다(열면 창 관리자가 예약을 잡음으로 바꾼다) */
  async function switchOrRelease(persona: string, carryOver: CarryOver | undefined): Promise<CarryHost | undefined> {
    let opened: CarryHost | undefined;
    try {
      opened = await deps.switchPersona(persona, carryOver);
    } catch (error) {
      deps.warn(`${SWITCH_FAILED_WARNING}: ${errorText(error)}`);
    }
    if (opened === undefined) deps.release();
    return opened;
  }

  /** 새 인격에게 첫 마디를 시킨다. 받지 못하면 화면에 다시 시도를 보인다 */
  async function greet(run: Run, host: CarryHost): Promise<void> {
    try {
      await runTurn(run, host, GREETING_REQUEST, { tag: "greeting", blockTools: false, hidden: false });
    } catch {
      // 실패 이유는 세션의 error 이벤트가 화면에 보인다
      if (run.cancelled) return;
      greetingRetryHost = host;
      deps.post({ channel: "greeting:failed" });
    }
  }

  async function handOffAndSwitch(run: Run, persona: string): Promise<void> {
    const host = deps.host();
    const fromSessionId = host?.sessionId;
    if (host === undefined || fromSessionId === undefined) {
      deps.release();
      finish(run);
      return;
    }
    const toDisplayName = await displayNameOrPersona(persona);
    const fromDisplayName = host.displayName ?? (await displayNameOrPersona(host.persona));
    if (run.cancelled) return;
    show(run, { phase: "handoff", toDisplayName });
    let note: string;
    try {
      note = await runTurn(run, host, handoffRequest(toDisplayName), {
        tag: "handoff",
        blockTools: true,
        hidden: false,
      });
    } catch (error) {
      if (run.cancelled) return;
      deps.warn(`${HANDOFF_FAILED_WARNING}: ${errorText(error)}`);
      fail(run, { kind: "handoff", persona });
      return;
    }
    if (run.cancelled) return;
    try {
      await host.recordHandoffOut({ toPersona: persona, toDisplayName });
    } catch (error) {
      deps.warn(`${HANDOFF_RECORD_FAILED_WARNING}: ${errorText(error)}`);
    }
    if (run.cancelled) return;
    deps.post({ channel: "carry:handoffDone", toDisplayName });
    const opened = await switchOrRelease(persona, {
      kind: "handoff",
      fromSessionId,
      fromPersona: host.persona,
      fromDisplayName,
      text: note.trim(),
    });
    if (run.cancelled) return;
    if (opened !== undefined) await greet(run, opened);
    if (run.cancelled) return;
    finish(run);
  }

  async function resolveSummaryFailure(
    run: Run,
    reopenSessionId: string | undefined,
    choice: CarryChoice,
  ): Promise<void> {
    if (choice === "retry") {
      await summarizeAndReplace(run, reopenSessionId);
      return;
    }
    let replaced: boolean | undefined;
    if (choice === "fresh") replaced = await deps.host()?.replaceSession();
    else if (reopenSessionId !== undefined) replaced = await deps.host()?.replaceSession(reopenSessionId);
    if (run.cancelled) return;
    // 교체가 거절되면 세션이 error로 알리지 않는 경우(턴 중 등)도 있어 한 줄 남긴다
    if (replaced === false) deps.warn(choice === "fresh" ? FRESH_FAILED_WARNING : REOPEN_FAILED_WARNING);
    finish(run);
  }

  async function resolveHandoffFailure(run: Run, persona: string, choice: CarryChoice): Promise<void> {
    if (choice === "retry") {
      await handOffAndSwitch(run, persona);
      return;
    }
    if (choice === "fresh") await switchOrRelease(persona, undefined);
    else deps.release();
    if (run.cancelled) return;
    finish(run);
  }

  return {
    get active() {
      return current !== undefined;
    },

    state() {
      return current?.shown ?? { phase: "idle" };
    },

    async summarize() {
      if (current !== undefined || deps.host()?.hasRecord !== true) return;
      await summarizeAndReplace(begin(), undefined);
    },

    async handOff(persona) {
      if (current !== undefined || deps.host() === undefined) return;
      const reservation = deps.reserve(persona);
      if (!reservation.ok) {
        reservation.focusHolder();
        return;
      }
      await handOffAndSwitch(begin(), persona);
    },

    async resolveFailure(choice) {
      const run = current;
      const failure = run?.failure;
      if (run === undefined || failure === undefined) return;
      // 같은 선택이 두 번 와도 한 번만 처리한다
      delete run.failure;
      if (failure.kind === "summary") await resolveSummaryFailure(run, failure.reopenSessionId, choice);
      else await resolveHandoffFailure(run, failure.persona, choice);
    },

    async retryGreeting() {
      const host = greetingRetryHost;
      // 그사이 창이 다른 대화로 바뀌었으면 옛 호스트에 청하지 않는다
      if (current !== undefined || host === undefined || host !== deps.host()) return;
      const run = begin();
      await greet(run, host);
      end(run);
    },

    async cancel() {
      const run = current;
      current = undefined;
      greetingRetryHost = undefined;
      if (run !== undefined) run.cancelled = true;
      deps.release();
      await run?.turnHost?.interrupt();
    },
  };
}
