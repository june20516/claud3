/**
 * 하네스 세션 (spec 11절). 화면은 이것만 본다.
 * 실행기를 열고 이벤트를 받아 기록을 쓰고, 비용을 계산하고, `HarnessEvent`로 내보낸다. SDK·인격을 import하지 않는다.
 */
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { carryOverSection, type CarryOver } from "./carryOver.js";
import { emptyHarnessConfig, type ResolvedHarnessConfig } from "./config/resolve.js";
import { DEFAULT_RULEBOOK_NAMES } from "./config/rulebook.js";
import { skillsSection } from "./config/skills.js";
import { createSubdirRulebookHandler, type SubdirRulebookHandler } from "./config/subdirRulebook.js";
import type { HarnessEvent, PermissionMode, RunnerEvent } from "./events.js";
import {
  createHookDispatcher,
  type HookCommon,
  type HookDispatcher,
  type HookHandlers,
  type HookInput,
  type HookOutcome,
} from "./hooks.js";
import type { AllowScope } from "./permissionRules/alwaysAllow.js";
import { matchedDenyRule, preToolUseDecision, ruleDeniedMessage } from "./permissionRules/decide.js";
import { collectRules, type RuleContext } from "./permissionRules/match.js";
import { createPermissionGate, PLAN_BLOCKED_TOOLS, PLAN_MODE_CONTEXT, PLAN_MODE_DENIED_MESSAGE } from "./permissions.js";
import { estimateCostUsd, estimateModelUsageCostUsd, type PriceTable } from "./pricing.js";
import type { PermissionPrompter, UserQuestionPrompter } from "./prompts.js";
import type { RecordStore, RecordWriter, SessionRecord } from "./record/store.js";
import { TOOL_RESULT_MAX_CHARS, type RecordEntry, type RecordHeader } from "./record/types.js";
import type {
  InjectedTag,
  InputImage,
  ModelOption,
  Runner,
  RunnerConfig,
  RunnerSession,
  RunnerState,
  UserInput,
} from "./runner.js";
import {
  createAskUserTool,
  createSubmitPlanTool,
  createUpdateTodosTool,
  createUseSkillTool,
  type HarnessTool,
} from "./tools.js";
import { createUserHookHandlers, type UserHookHandlers } from "./userHooks/handlers.js";

export interface HarnessSessionDeps {
  runner: Runner;
  cwd: string;
  records: RecordStore;
  prompter: PermissionPrompter;
  /** 없으면 `ask_user`는 답하지 않음으로 돌려준다 */
  askUser?: UserQuestionPrompter;
  /** 등록 순서대로 부른다. 하네스 처리기(계획 모드·권한 규칙·사용자 훅·하위 디렉터리 룰북) 뒤에 둔다 */
  hookHandlers: HookHandlers[];
  /** 연결마다 불러 하네스 도구 뒤에 붙인다(성장 도구 등) */
  extraTools: () => HarnessTool[];
  /** 시스템 append 맨 뒤(룰북·스킬 목록 다음)에 넣는 인격 소개. 없으면 빈 문자열 */
  personaAppend: string;
  /**
   * 연결(시작·교체·실행기 재연결)마다 불러 하네스 구성을 다시 읽는다. 던지면 경고하고 빈 구성으로 연결한다.
   * 구성 경고는 받은 onWarning으로 낸다. 세션이 같은 문구를 세션 동안 한 번만 내도록 거른다
   */
  resolveConfig: (onWarning: (message: string) => void) => Promise<ResolvedHarnessConfig>;
  /** "항상 허용" allow 규칙 저장 */
  saveAllowRules: (rules: string[], scope: AllowScope) => Promise<void>;
  /** 하위 디렉터리 룰북 파일 이름. 없으면 하네스 기본값 */
  rulebookNames?: readonly string[];
  /** 참이면 실행기 구성 `thinkingSummary`로 넘긴다(GUI가 생각 요약을 받음) */
  thinkingSummary?: boolean;
  /** 비용 추정 가격표. 턴이 끝날 때마다 읽는다. 없으면 기본 가격표 */
  priceTable?: () => PriceTable;
  /** 테스트용. 없으면 `os.homedir()` */
  homeDir?: string;
  /** 기록 머리에 남길 인격 이름 */
  persona?: string;
  model?: string;
  initialMode: PermissionMode;
  /** 첫 세션의 누적 비용 시작값. 교체하면 0부터 */
  initialTotalUsd: number;
  newSessionId?: () => string;
  onWarning: (message: string) => void;
  /**
   * 구성 경고를 낼 곳(같은 문구는 한 번만 내는 거르기, `createOnceWarning`). `/permissions`처럼 구성을 따로 읽는 곳과
   * 같은 거르기를 함께 쓸 때 준다. 없으면 onWarning에 세션만의 거르기를 씌운다
   */
  configWarning?: (message: string) => void;
}

/** 같은 문구는 한 번만 onWarning에 넘기는 경고 함수. 세션과 `/permissions`가 구성 경고 거르기를 함께 쓴다 */
export function createOnceWarning(onWarning: (message: string) => void): (message: string) => void {
  const warned = new Set<string>();
  return (message) => {
    if (warned.has(message)) return;
    warned.add(message);
    onWarning(message);
  };
}

export const BUSY_MESSAGE = "턴이 끝난 뒤 다시 입력해 주세요";
export const CLOSED_MESSAGE = "세션이 이미 종료되었습니다";
export const OTHER_RUNNER_MESSAGE = "이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요";
export const RECORD_NOT_FOUND_MESSAGE = "이전 대화를 찾지 못했어요";
export const CARRY_WITH_RESUME_MESSAGE = "이어받은 글과 이전 세션을 함께 열 수 없습니다";
export const PENDING_CANCELLED_MESSAGE = "재연결로 대기 중 입력이 취소되었습니다";
/** 앱이 넣는 턴(`runInjectedTurn`)의 도구를 막는 사유 */
export const INJECTED_TOOLS_BLOCKED_MESSAGE = "이 요청에서는 도구를 쓰지 않습니다. 글로만 답해 주세요";
export const INJECTED_TURN_FAILED_MESSAGE = "요청한 턴을 마치지 못했습니다";
export const INJECTED_TURN_EMPTY_MESSAGE = "응답 글이 비어 있습니다";
export const NOT_CONNECTED_MESSAGE = "아직 연결되지 않았습니다";
/** 교체된 옛 연결이 다시 연결하려 할 때 */
const STALE_CONNECTION_MESSAGE = "교체된 연결이라 다시 열지 않습니다";
export const QUESTION_UNSUPPORTED_MESSAGE = "이 화면에서는 질문에 답할 수 없습니다";
/** `Notification` 훅 message */
export const QUESTION_PROMPT_MESSAGE = "질문에 대한 답을 기다리고 있어요";
export const PLAN_PROMPT_MESSAGE = "계획 승인을 기다리고 있어요";
export const IDLE_PROMPT_MESSAGE = "입력을 기다리고 있어요";
/** StopFailure `error`. 실행기가 오류 종류를 알려 주지 않으므로 Claude Code 값 중 `unknown`을 쓴다 */
const STOP_FAILURE_ERROR = "unknown";

export function permissionPromptMessage(toolName: string): string {
  return `${toolName} 사용 권한을 기다리고 있어요`;
}

/** 하네스 도구가 대신하는 실행기 내장 도구. Skill은 `use_skill`이 대신한다 */
const REPLACED_BUILTIN_TOOLS: readonly string[] = ["AskUserQuestion", "ExitPlanMode", "TodoWrite", "Skill"];
const TITLE_MAX_CHARS = 50;
/** 소속 없는(본 대화) 글을 모으는 열쇠 */
const MAIN_AGENT = "";

function sliceChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function titleOf(text: string): string {
  return sliceChars(text.trim().replace(/\s+/g, " "), TITLE_MAX_CHARS);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 해석하지 못한 권한 규칙 경고. collectRules는 이유를 따로 주지 않아 형식 문제로 알린다 */
export function invalidRuleWarning(rule: string): string {
  return `권한 규칙 ${rule}을 읽지 못해 무시했습니다: 형식이 맞지 않습니다`;
}

/** 새 세션을 여는 `start`·`replace` 옵션 */
export interface NewSessionOptions {
  carryOver?: CarryOver;
}

function assertNotResumingWithCarryOver(resume: string | undefined, options: NewSessionOptions): void {
  if (resume !== undefined && options.carryOver !== undefined) throw new Error(CARRY_WITH_RESUME_MESSAGE);
}

function withAgent<T extends object>(entry: T, agentId: string | undefined): T & { agentId?: string } {
  return agentId === undefined ? entry : { ...entry, agentId };
}

/** PreToolUse 훅에서 본 호출 정보. 게이트(R32)와 PermissionRequest 입력(R33)이 쓴다 */
interface PreToolUseSeen {
  /** 합친 결과가 ask였는지 */
  asked: boolean;
  agentId?: string;
  agentType?: string;
}

/** 지금 연결 하나의 상태. 교체하면 통째로 새로 만든다 */
interface Connection {
  runnerSession: RunnerSession;
  /** 이 연결의 훅 처리기에 넘기는 signal. 교체·닫기 때 abort한다 */
  hooksAbort: AbortController;
}

/** 아직 만들지 않은 기록. 첫 항목을 쓸 때 만든다(입력 없이 끝난 세션은 파일을 남기지 않는다) */
interface RecordTarget {
  header: RecordHeader;
  /** 이어가기면 이미 있는 파일 뒤에 붙인다 */
  reopen: boolean;
}

/** 앱이 넣어 지금 돌고 있는 턴 */
interface InjectedTurn {
  blockTools: boolean;
  /** 본 대화 응답 글 */
  text: string;
  interrupted: boolean;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

export class HarnessSession {
  private readonly listeners: ((event: HarnessEvent) => void)[] = [];
  private readonly hooks: HookDispatcher;
  private readonly permissionGate: ReturnType<typeof createPermissionGate>;
  private readonly newSessionId: () => string;
  private readonly homeDir: string;
  private readonly userHooks: UserHookHandlers;

  /** 지금 연결의 하네스 구성. 연결마다 다시 읽고, "항상 허용"으로 저장한 규칙은 바로 더한다 */
  private config: ResolvedHarnessConfig;
  /** 지금 연결의 하위 디렉터리 룰북 처리기. 구성을 새로 넣을 때 새로 만들고 압축 뒤 비운다 */
  private subdirRulebook: SubdirRulebookHandler;
  /** 지금 연결의 하네스 도구 이름. 권한 규칙 PreToolUse 처리기가 묻지 않고 허용한다 */
  private harnessToolNames: string[] = [];
  /** 구성 경고(잘못된 권한 규칙 포함). 연결마다 다시 읽어도 같은 문구는 한 번만 낸다 */
  private readonly warnConfigOnce: (message: string) => void;
  /**
   * "항상 허용"을 골랐지만 저장에 실패한 규칙. 구성을 다시 읽을 때마다 합쳐 세션 동안 허용한다.
   * 저장에 성공한 규칙은 저장소에서만 읽으므로 `/permissions rm` 등으로 지우면 다음 연결부터 빠진다(R93)
   */
  private readonly sessionAllowRules: string[] = [];

  private currentSessionId: string;
  private mode: PermissionMode;
  /** 사용자가 요청한 모델. 실행기를 열 때 넘긴다 */
  private model: string | undefined;
  /** 실행기가 실제로 쓴다고 보고한 모델. 화면에 보이기만 한다 */
  private reportedModel: string | undefined;
  private accumulatedCostUsd: number;
  private connection: Connection | undefined;
  private recordTarget: RecordTarget;
  private writer: RecordWriter | undefined;
  /** 지금 세션의 기록 파일이 있는지(첫 항목을 썼거나 이어가기로 열었음) */
  private recordExists = false;
  /** 지금 세션이 이어받은 글. 새 세션이면 받은 값, 다시 연 세션이면 기록 머리 값 */
  private carryOver: CarryOver | undefined;
  /** start·replace마다 늘린다. 기다리는 동안 더 나중의 교체가 시작되면 앞의 것은 연결을 열지 않는다 */
  private generation = 0;
  private recordWarned = false;
  private listenerWarned = false;
  /** 기록 파일을 만들기 전에 온 마지막 실행기 상태. 파일을 만들 때 머리 다음에 쓴다 */
  private unwrittenRunnerState: RecordEntry | undefined;
  private hasTitle = false;
  private busy = false;
  private closed = false;
  /** replace가 옮겨 갈 기록을 읽기 시작해 새 연결을 열기까지. 그동안의 입력은 옛 연결에 보내지 않고 보관한다(D12) */
  private replacing = false;
  private readonly pendingInputs: UserInput[] = [];
  private injectedTurn: InjectedTurn | undefined;
  /** 소속(agentId, 본 대화는 "")별로 모으는 중인 글 */
  private readonly textBuffers = new Map<string, string>();
  /** 이번 턴에 마지막으로 기록한 본 대화 글. Stop 훅 입력에 실행기 값이 없을 때 쓴다 */
  private lastMainText: string | undefined;
  /** toolUseId → 그 호출의 PreToolUse에서 본 것. 도구가 끝나거나 턴이 끝나면 지운다 */
  private readonly preToolUses = new Map<string, PreToolUseSeen>();

  constructor(private readonly deps: HarnessSessionDeps) {
    this.newSessionId = deps.newSessionId ?? randomUUID;
    this.currentSessionId = this.newSessionId();
    this.mode = deps.initialMode;
    this.model = deps.model;
    this.accumulatedCostUsd = deps.initialTotalUsd;
    this.recordTarget = { header: this.newHeader(this.currentSessionId), reopen: false };
    this.homeDir = deps.homeDir ?? homedir();
    this.warnConfigOnce = deps.configWarning ?? createOnceWarning(deps.onWarning);
    this.config = emptyHarnessConfig(deps.cwd);
    this.subdirRulebook = this.newSubdirRulebook();
    this.userHooks = createUserHookHandlers(() => this.config.hooks, { onWarning: deps.onWarning });

    // 실행기는 open 때 시간 제한을 한 번 읽으므로 처리기 등록은 여기서 끝낸다.
    // 처리기는 연결마다 바뀌는 구성(this.config 등)을 부를 때마다 읽는다.
    this.hooks = createHookDispatcher(deps.onWarning);
    // 맨 앞이어야 다른 처리기의 막는 사유보다 이 사유가 남는다.
    this.hooks.add(this.injectedTurnHooks());
    this.hooks.add(this.planModeHooks());
    this.hooks.add(this.permissionRuleHooks());
    this.hooks.add(this.userHooks.handlers);
    this.hooks.add(this.subdirRulebookHooks());
    for (const handlers of deps.hookHandlers) this.hooks.add(handlers);

    this.permissionGate = createPermissionGate({
      mode: () => this.mode,
      prompter: deps.prompter,
      rules: () => this.config.rules.collected,
      ctx: () => this.ruleContext(),
      scope: () => this.config.scope,
      saveAllow: (rules, scope) => this.saveAllowRules(rules, scope),
      permissionRequestHook: async (call, toolUseId) => {
        const seen = this.preToolUses.get(toolUseId);
        const outcome = await this.runHook(
          {
            ...this.hookCommon(),
            ...(seen?.agentId === undefined ? {} : { agentId: seen.agentId }),
            ...(seen?.agentType === undefined ? {} : { agentType: seen.agentType }),
            point: "PermissionRequest",
            toolName: call.toolName,
            toolInput: call.input,
          },
          this.hookSignal(),
        );
        const decision = outcome.permissionRequest;
        if (decision === undefined) return undefined;
        if (decision.behavior === "allow") {
          return decision.updatedInput === undefined ? { behavior: "allow" } : { behavior: "allow", updatedInput: decision.updatedInput };
        }
        return { behavior: "deny", ...(decision.message === undefined ? {} : { message: decision.message }) };
      },
      hookAsked: (toolUseId) => this.preToolUses.get(toolUseId)?.asked === true,
      notify: (call) => this.notifyPermissionPrompt(permissionPromptMessage(call.toolName)),
      onWarning: deps.onWarning,
    });
  }

  get sessionId(): string {
    return this.currentSessionId;
  }

  get currentPermissionMode(): PermissionMode {
    return this.mode;
  }

  /** 실행기가 보고한 모델, 없으면 요청한 모델 */
  get currentModel(): string | undefined {
    return this.reportedModel ?? this.model;
  }

  /** 사용자가 요청한 모델(`--model`·`/model`). 없으면 실행기 기본값 */
  get requestedModel(): string | undefined {
    return this.model;
  }

  get totalCostUsd(): number {
    return this.accumulatedCostUsd;
  }

  /** 기록 파일이 만들어진 세션인지. 입력 없이 끝난 세션은 이어갈 수 없다 */
  get hasRecord(): boolean {
    return this.recordExists;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** 지금 세션이 이어받은 글(새 세션이면 받은 값, 다시 연 세션이면 기록 머리 값) */
  get currentCarryOver(): CarryOver | undefined {
    return this.carryOver;
  }

  onEvent(listener: (event: HarnessEvent) => void): void {
    this.listeners.push(listener);
  }

  /**
   * resume이 있으면 그 기록으로 열고, 이어갈 수 없으면 error를 내고 새 대화로 연다.
   * carryOver는 새 대화에만 줄 수 있고, resume과 함께 주면 던진다
   */
  async start(resume?: string, options: NewSessionOptions = {}): Promise<void> {
    assertNotResumingWithCarryOver(resume, options);
    if (this.closed || this.connection !== undefined) return;
    const generation = ++this.generation;
    const superseded = (): boolean => this.closed || generation !== this.generation;
    let record: SessionRecord | undefined;
    if (resume !== undefined) {
      record = await this.openResumable(resume);
      if (superseded()) return;
    }
    const config = await this.loadConfig();
    if (superseded()) return;
    if (record !== undefined) this.connectResumed(record, config);
    else this.connectNew(this.currentSessionId, options.carryOver, config);
  }

  /** 턴 중이거나 연결이 아직 없으면(시작 전·교체 중) 보관했다가 보낸다. 글이 비어도 그림이 있으면 보낸다 */
  send(text: string, images: InputImage[] = []): void {
    if (this.closed || (text.trim() === "" && images.length === 0)) return;
    const input: UserInput = { text, source: "human", ...(images.length === 0 ? {} : { images }) };
    if (this.busy || this.replacing || this.connection === undefined) {
      this.pendingInputs.push(input);
      return;
    }
    this.deliver(input);
  }

  /**
   * 앱이 넣는 입력으로 턴 하나를 돌리고 본 대화의 응답 글을 돌려준다. blockTools면 그 턴의 도구를 모두 막는다.
   * 턴이 실패·중단·끊김으로 끝나거나 세션이 닫히거나 글이 비면 reject한다. 연결이 없으면 보관하지 않고 바로 reject한다
   */
  async runInjectedTurn(text: string, options: { tag: InjectedTag; blockTools: boolean }): Promise<string> {
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    if (this.replacing || this.connection === undefined) throw new Error(NOT_CONNECTED_MESSAGE);
    if (this.busy) throw new Error(BUSY_MESSAGE);
    return new Promise((resolve, reject) => {
      this.injectedTurn = { blockTools: options.blockTools, text: "", interrupted: false, resolve, reject };
      this.deliver({ text, source: "injected", tag: options.tag });
    });
  }

  /**
   * 이 세션을 다른 인격에게 넘긴 것을 기록하고 쓰기를 기다린다. 기록 파일이 없는 세션은 남기지 않는다.
   * 교체 중이거나 연결이 없으면 쓰지 않는다(옛 기록 파일을 다시 열어 새 세션 항목이 섞이지 않게)
   */
  async recordHandoffOut(entry: { toPersona: string; toDisplayName?: string; toSessionId?: string }): Promise<void> {
    if (this.closed || this.replacing || this.connection === undefined || !this.recordExists) return;
    this.record({ type: "handoff_out", id: randomUUID(), at: now(), ...entry });
    await this.writer?.flush();
  }

  async interrupt(): Promise<void> {
    const runnerSession = this.connection?.runnerSession;
    if (!this.busy || runnerSession === undefined) return;
    this.pendingInputs.length = 0;
    // 중단한 턴의 turn_end가 오류가 아닐 수 있어 따로 표시한다.
    if (this.injectedTurn !== undefined) this.injectedTurn.interrupted = true;
    try {
      await runnerSession.interrupt();
    } catch (error) {
      this.emit({ type: "error", message: `중단 요청 실패: ${errorText(error)}` });
    }
  }

  async setModel(model: string): Promise<void> {
    const runnerSession = this.requireIdleConnection();
    await runnerSession.setModel(model);
    this.model = model;
    // 다음 보고(실행기의 init 등)까지는 요청한 모델을 보인다.
    this.reportedModel = undefined;
  }

  async listModels(): Promise<ModelOption[]> {
    return this.requireConnection().listModels();
  }

  /** 상태를 바꾸고 알린 뒤 실행기가 다시 읽게 한다. 같은 모드면 아무것도 하지 않는다 */
  async setPermissionMode(mode: PermissionMode): Promise<void> {
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    if (this.mode === mode) return;
    this.mode = mode;
    this.emit({ type: "permission_mode", mode });
    this.connection?.runnerSession.permissionModeChanged();
  }

  /** 압축도 한 턴이다. turn_end까지 입력을 보관한다 */
  async compact(instruction?: string): Promise<void> {
    const runnerSession = this.requireIdleConnection();
    this.busy = true;
    try {
      await runnerSession.compact(instruction);
    } catch (error) {
      this.busy = false;
      throw error;
    }
  }

  /**
   * resume이 없으면 새 대화, 있으면 그 기록으로 옮긴다. 옮겼으면 true.
   * 이어갈 수 없으면 error를 내고 지금 세션을 두며 false. 기다리는 동안 더 나중의 교체가 시작되었어도 false.
   * carryOver는 새 대화에만 줄 수 있고, resume과 함께 주면 던진다.
   */
  async replace(resume?: string, options: NewSessionOptions = {}): Promise<boolean> {
    assertNotResumingWithCarryOver(resume, options);
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    if (this.busy) throw new Error(BUSY_MESSAGE);
    const generation = ++this.generation;
    const superseded = (): boolean => this.closed || generation !== this.generation;
    let record: SessionRecord | undefined;
    if (resume !== undefined) {
      this.replacing = true;
      record = await this.openResumable(resume);
      // 더 나중의 교체가 시작되었으면 replacing은 그쪽이 끈다.
      if (superseded()) return false;
      if (record === undefined) {
        this.replacing = false;
        this.deliverNextPending();
        return false;
      }
    }
    await this.disconnect();
    // 옛 연결을 닫는 동안 close되었거나 다른 교체가 시작되었으면 새 연결을 열지 않는다(실행기 하위 프로세스가 남지 않게).
    if (superseded()) return false;
    // 연결이 없는 동안 읽으므로, 그사이 보낸 입력은 보관했다가 새 연결로 보낸다.
    const config = await this.loadConfig();
    if (superseded()) return false;
    this.accumulatedCostUsd = 0;
    if (record === undefined) {
      this.recordExists = false;
      this.hasTitle = false;
      this.lastMainText = undefined;
      this.connectNew(this.newSessionId(), options.carryOver, config);
    } else {
      this.connectResumed(record, config);
    }
    return true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pendingInputs.length = 0;
    this.preToolUses.clear();
    this.busy = false;
    this.takeInjectedTurn()?.reject(new Error(INJECTED_TURN_FAILED_MESSAGE));
    await this.disconnect();
    // 실행기를 닫으며 SessionEnd 훅까지 처리한 뒤, 남은 사용자 훅 프로세스(async 포함)를 끝낸다.
    await this.userHooks.close();
    this.emit({
      type: "session_closed",
      sessionId: this.currentSessionId,
      totalCostUsd: this.accumulatedCostUsd,
      resumable: this.recordExists,
    });
  }

  private newHeader(sessionId: string): RecordHeader {
    const header: RecordHeader = {
      type: "header",
      version: 1,
      sessionId,
      cwd: this.deps.cwd,
      createdAt: new Date().toISOString(),
      runner: { id: this.deps.runner.id },
    };
    if (this.deps.persona !== undefined) header.persona = this.deps.persona;
    if (this.carryOver !== undefined) header.carryOver = this.carryOver;
    return header;
  }

  private requireConnection(): RunnerSession {
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    if (this.connection === undefined) throw new Error("세션이 시작되지 않았습니다");
    return this.connection.runnerSession;
  }

  /** 턴 중이거나 교체가 옮길 기록을 읽는 중이면 바쁨 */
  private requireIdleConnection(): RunnerSession {
    const runnerSession = this.requireConnection();
    if (this.busy || this.replacing) throw new Error(BUSY_MESSAGE);
    return runnerSession;
  }

  /** 이어갈 수 있는 기록이면 돌려주고, 아니면 error를 내고 undefined */
  private async openResumable(sessionId: string): Promise<SessionRecord | undefined> {
    let record: SessionRecord | undefined;
    try {
      record = await this.deps.records.open(sessionId, this.deps.cwd);
    } catch (error) {
      this.emit({ type: "error", message: `이전 대화를 불러오지 못했어요: ${errorText(error)}` });
      return undefined;
    }
    if (record === undefined) {
      this.emit({ type: "error", message: RECORD_NOT_FOUND_MESSAGE });
      return undefined;
    }
    if (record.header.runner.id !== this.deps.runner.id || record.runnerState === undefined) {
      this.emit({ type: "error", message: OTHER_RUNNER_MESSAGE });
      return undefined;
    }
    return record;
  }

  /** 새 대화로 연다. 기록 머리는 첫 항목 때 쓴다 */
  private connectNew(sessionId: string, carryOver: CarryOver | undefined, config: ResolvedHarnessConfig): void {
    if (this.closed) return;
    this.currentSessionId = sessionId;
    this.carryOver = carryOver;
    this.recordTarget = { header: this.newHeader(sessionId), reopen: false };
    this.connect(undefined, config);
  }

  private emitCarryOver(): void {
    // 리스너가 앞 이벤트를 받고 동기로 close했을 수 있다.
    if (this.closed || this.carryOver === undefined) return;
    this.emit({ type: "carry_over", carryOver: this.carryOver });
  }

  private connectResumed(record: SessionRecord, config: ResolvedHarnessConfig): void {
    if (this.closed) return;
    this.currentSessionId = record.header.sessionId;
    this.recordTarget = { header: record.header, reopen: true };
    this.recordExists = true;
    this.hasTitle =
      record.title !== undefined ||
      record.entries.some((entry) => entry.type === "user" && entry.source === "human" && entry.text.trim() !== "");
    this.carryOver = record.header.carryOver;
    this.emit({ type: "history", entries: record.entries });
    this.emitCarryOver();
    this.connect({ runnerId: this.deps.runner.id, value: record.runnerState }, config);
  }

  /** 하네스 구성을 읽는다. 실패하면 경고하고 빈 구성 */
  private async loadConfig(): Promise<ResolvedHarnessConfig> {
    try {
      return await this.deps.resolveConfig((message) => this.warnConfigOnce(message));
    } catch (error) {
      this.warnConfigOnce(`하네스 구성을 읽지 못해 빈 구성으로 연결합니다: ${errorText(error)}`);
      return emptyHarnessConfig(this.deps.cwd);
    }
  }

  /** 새 구성을 넣는다. 세션에서 더한 allow 규칙을 합치고, 하위 디렉터리 룰북 기억을 비우고, 잘못된 권한 규칙을 경고한다 */
  private applyConfig(config: ResolvedHarnessConfig): void {
    this.config = this.withSessionAllowRules(config);
    this.subdirRulebook = this.newSubdirRulebook();
    for (const rule of config.rules.collected.invalid) this.warnConfigOnce(invalidRuleWarning(rule));
  }

  /** 세션에서 더한 allow 규칙을 구성 규칙 뒤에 붙인다 */
  private withSessionAllowRules(config: ResolvedHarnessConfig): ResolvedHarnessConfig {
    if (this.sessionAllowRules.length === 0) return config;
    const lists = [...config.rules.lists, { allow: [...this.sessionAllowRules], ask: [], deny: [] }];
    return { ...config, rules: { ...config.rules, lists, collected: collectRules(lists) } };
  }

  private newSubdirRulebook(): SubdirRulebookHandler {
    return createSubdirRulebookHandler({
      projectRoot: this.config.projectRoot,
      cwd: this.deps.cwd,
      names: this.deps.rulebookNames ?? DEFAULT_RULEBOOK_NAMES,
      homeDir: this.homeDir,
      onWarning: this.deps.onWarning,
    });
  }

  /** 권한 규칙 맞춰 보기의 기준. 규칙 패턴은 projectRoot, 도구 입력 경로는 cwd 기준이다 */
  private ruleContext(): RuleContext {
    return { projectRoot: this.config.projectRoot, cwd: this.deps.cwd, homeDir: this.homeDir };
  }

  /**
   * 저장할 규칙을 지금 구성에 더해 이 연결에서는 다음 호출부터 묻지 않는다.
   * 저장에 성공하면 다음 연결부터는 저장소에서 읽고, 실패한 규칙만 세션 목록에 남겨 /clear·재연결 뒤에도 세션 동안 허용한다
   */
  private async saveAllowRules(rules: string[], scope: AllowScope): Promise<void> {
    const lists = [...this.config.rules.lists, { allow: [...rules], ask: [], deny: [] }];
    this.config = { ...this.config, rules: { ...this.config.rules, lists, collected: collectRules(lists) } };
    try {
      await this.deps.saveAllowRules(rules, scope);
    } catch (error) {
      this.sessionAllowRules.push(...rules.filter((rule) => !this.sessionAllowRules.includes(rule)));
      throw error;
    }
  }

  /** 닫힌 세션에는 실행기 연결을 열지 않는다 */
  private connect(resume: RunnerState | undefined, config: ResolvedHarnessConfig): void {
    if (this.closed) return;
    this.applyConfig(config);
    // 옛 연결의 호출 기억이 같은 toolUseId로 새 연결에 새지 않게 한다(turn_end 없이 교체된 경우).
    this.preToolUses.clear();
    // 교체 세대가 막지 못한 경우에도 옛 연결이 남지 않게 닫는다.
    const previous = this.connection;
    if (previous !== undefined) {
      this.connection = undefined;
      previous.hooksAbort.abort();
      void previous.runnerSession.close().catch((error: unknown) => {
        this.deps.onWarning(`실행기를 닫지 못했어요: ${errorText(error)}`);
      });
    }
    this.emit({
      type: "session_start",
      sessionId: this.currentSessionId,
      runner: this.deps.runner.id,
      model: this.model ?? "",
    });
    // 리스너가 session_start를 받고 동기로 close했을 수 있다.
    if (this.closed) return;
    const hooksAbort = new AbortController();
    const runnerSession = this.deps.runner.open({
      sessionId: this.currentSessionId,
      cwd: this.deps.cwd,
      ...(this.model === undefined ? {} : { model: this.model }),
      config: this.buildConfig(),
      permissionMode: () => this.mode,
      ...(resume === undefined ? {} : { resume }),
      callbacks: {
        canUseTool: (request) => this.permissionGate.decide(request),
        hook: async (point, input) => {
          const isCurrent = this.connection?.hooksAbort === hooksAbort;
          // 교체된 옛 연결의 Stop이면 지금 세션의 글을 건드리지 않는다.
          if (point === "Stop" && isCurrent) await this.recordMainTextBeforeStop();
          const ran = await this.runHook(this.withSessionFields(input, isCurrent), hooksAbort.signal);
          const outcome = input.point === "PreToolUse" ? this.denyUpdatedInputByRules(input.toolName, ran) : ran;
          if (input.point === "PreToolUse" && isCurrent) this.rememberPreToolUse(input, outcome);
          return outcome;
        },
        hookTimeoutMs: (point) => this.hooks.timeoutMs(point),
        reconnectConfig: async () => {
          // 교체된 옛 연결의 재연결이면 지금 세션의 구성·도구 이름을 건드리지 않고 거절한다(옛 실행기는 이미 닫혔다).
          const isCurrent = (): boolean => !this.closed && this.connection?.hooksAbort === hooksAbort;
          if (!isCurrent()) throw new Error(STALE_CONNECTION_MESSAGE);
          const next = await this.loadConfig();
          if (!isCurrent()) throw new Error(STALE_CONNECTION_MESSAGE);
          this.applyConfig(next);
          return this.buildConfig();
        },
      },
    });
    const connection: Connection = { runnerSession, hooksAbort };
    this.connection = connection;
    this.replacing = false;
    void this.consume(connection);
    // 새 대화의 carry_over는 보관한 입력보다 먼저 낸다. 다시 연 대화는 history 뒤에 이미 냈다.
    if (resume === undefined) this.emitCarryOver();
    this.deliverNextPending();
  }

  /**
   * 모아 둔 글을 기록하고 지금 연결을 닫은 뒤 기록 쓰기를 마친다. 이 연결의 늦은 이벤트는 consume이 버린다.
   * 보관한 입력은 두어서, 교체를 기다리는 동안 보낸 입력이 새 연결로 간다.
   */
  private async disconnect(): Promise<void> {
    this.flushAllText();
    const connection = this.connection;
    this.connection = undefined;
    const writer = this.writer;
    this.writer = undefined;
    this.unwrittenRunnerState = undefined;
    if (connection !== undefined) {
      connection.hooksAbort.abort();
      try {
        await connection.runnerSession.close();
      } catch (error) {
        this.deps.onWarning(`실행기를 닫지 못했어요: ${errorText(error)}`);
      }
    }
    await writer?.flush();
  }

  /** 지금 구성으로 실행기 구성을 만든다. 시스템 append는 룰북 → 스킬 목록 → 인격 소개 → 이어받은 대화(빈 것은 뺌) */
  private buildConfig(): RunnerConfig {
    const carried = this.carryOver === undefined ? "" : carryOverSection(this.carryOver);
    const systemAppend = [this.config.rulebook.text, skillsSection(this.config.skills), this.deps.personaAppend, carried]
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    const tools = [
      this.askUserTool(),
      createSubmitPlanTool({
        prompter: (request) => {
          this.notifyPermissionPrompt(PLAN_PROMPT_MESSAGE);
          return this.deps.prompter(request);
        },
        setMode: (mode) => this.setPermissionMode(mode),
        currentMode: () => this.mode,
      }),
      createUpdateTodosTool((items) => this.emit({ type: "todo_update", items })),
      createUseSkillTool(() => this.config.skills),
      ...this.deps.extraTools(),
    ];
    this.harnessToolNames = tools.map((tool) => tool.name);
    return {
      systemAppend,
      tools,
      mcpServers: this.config.mcpServers,
      disabledBuiltinTools: [...REPLACED_BUILTIN_TOOLS],
      ...(this.deps.thinkingSummary === true ? { thinkingSummary: true } : {}),
    };
  }

  /** askUser가 없으면(질문 창이 없는 화면) 같은 정의로 두고 답할 수 없다고 돌려준다 */
  private askUserTool(): HarnessTool {
    const { askUser } = this.deps;
    if (askUser !== undefined) {
      return createAskUserTool((request) => {
        this.notifyPermissionPrompt(QUESTION_PROMPT_MESSAGE);
        return askUser(request);
      });
    }
    return {
      ...createAskUserTool(async () => undefined),
      handler: async () => ({ text: QUESTION_UNSUPPORTED_MESSAGE, isError: true }),
    };
  }

  /** 도구를 막기로 한 앱의 턴 동안만 모든 도구를 막는다 */
  private injectedTurnHooks(): HookHandlers {
    return {
      PreToolUse: {
        run: async () => (this.injectedTurn?.blockTools === true ? { block: { reason: INJECTED_TOOLS_BLOCKED_MESSAGE } } : {}),
      },
    };
  }

  /**
   * 계획 모드 처리기. 사용자 설정의 allow 규칙으로 자동 허용되는 호출은 canUseTool을 거치지 않지만
   * PreToolUse는 거치므로 여기서도 막는다.
   */
  private planModeHooks(): HookHandlers {
    return {
      UserPromptSubmit: {
        run: async () => (this.mode === "plan" ? { additionalContext: PLAN_MODE_CONTEXT } : {}),
      },
      PreToolUse: {
        run: async (input) => {
          if (this.mode !== "plan" || input.point !== "PreToolUse") return {};
          return PLAN_BLOCKED_TOOLS.includes(input.toolName) ? { block: { reason: PLAN_MODE_DENIED_MESSAGE } } : {};
        },
      },
    };
  }

  /** 권한 규칙 처리기(spec 2 5절 1·3~5단계, bypass의 6단계). 결과는 같은 분배기에서 다른 PreToolUse 처리기와 합쳐진다 */
  private permissionRuleHooks(): HookHandlers {
    return {
      PreToolUse: {
        run: async (input) => {
          if (input.point !== "PreToolUse") return {};
          return preToolUseDecision(
            { toolName: input.toolName, input: input.toolInput },
            {
              mode: this.mode,
              rules: this.config.rules.collected,
              ctx: this.ruleContext(),
              harnessToolNames: this.harnessToolNames,
            },
          );
        },
      },
    };
  }

  /** 지금 연결의 하위 디렉터리 룰북 처리기로 넘긴다(처리기는 연결마다 바뀐다) */
  private subdirRulebookHooks(): HookHandlers {
    return {
      PostToolUse: {
        run: async (input, signal) => (await this.subdirRulebook.handlers.PostToolUse?.run(input, signal)) ?? {},
      },
    };
  }

  private deliver(input: UserInput): void {
    const runnerSession = this.connection?.runnerSession;
    if (runnerSession === undefined) return;
    this.busy = true;
    // Stop 보충 글이 앞 턴의 글이 되지 않게 턴마다 비운다.
    this.lastMainText = undefined;
    const entryId = randomUUID();
    const { text, source } = input;
    const images = input.images === undefined ? {} : { images: input.images.map((image) => image.path) };
    const tag = input.tag === undefined ? {} : { tag: input.tag };
    this.record({ type: "user", id: entryId, at: now(), text, source, ...images, ...tag });
    // 앱이 넣은 글은 제목이 아니고, 그림만 보낸 입력은 제목이 될 글이 없다.
    if (!this.hasTitle && source === "human" && text.trim() !== "") {
      this.hasTitle = true;
      this.record({ type: "title", title: titleOf(text) });
    }
    this.emit({ type: "input", entryId, text, source, ...images });
    runnerSession.send(input);
  }

  private async consume(connection: Connection): Promise<void> {
    try {
      for await (const event of connection.runnerSession.events) {
        if (this.connection !== connection) return;
        this.handleRunnerEvent(event);
      }
    } catch (error) {
      if (this.connection === connection) this.emit({ type: "error", message: errorText(error) });
    }
    // 실행기가 스스로 끝냈으면(다시 연결하지 못함) 세션을 닫는다.
    if (this.connection === connection && !this.closed) await this.close();
  }

  private handleRunnerEvent(event: RunnerEvent): void {
    switch (event.type) {
      case "text_delta":
        this.appendText(event.agentId, event.text);
        if (event.agentId === undefined && this.injectedTurn !== undefined) this.injectedTurn.text += event.text;
        this.emit(event);
        return;
      case "tool_start":
        this.flushText(event.agentId);
        this.record(
          withAgent(
            { type: "tool_call", id: randomUUID(), at: now(), toolUseId: event.toolUseId, name: event.name, input: event.input },
            event.agentId,
          ),
        );
        this.emit(event);
        return;
      case "tool_end":
        this.preToolUses.delete(event.toolUseId);
        this.record(
          withAgent(
            {
              type: "tool_result",
              id: randomUUID(),
              at: now(),
              toolUseId: event.toolUseId,
              isError: event.isError,
              text: sliceChars(event.resultText ?? event.summary, TOOL_RESULT_MAX_CHARS),
            },
            event.agentId,
          ),
        );
        this.emit(event);
        return;
      case "agent_start":
        // 부른 쪽이 그때까지 쓴 글이 서브에이전트 글보다 앞선다.
        this.flushText(event.parentAgentId);
        this.emit(event);
        return;
      case "agent_end":
        this.preToolUses.delete(event.agentId);
        this.flushText(event.agentId);
        this.emit(event);
        return;
      case "compact_done":
        // 압축으로 앞서 넣은 하위 디렉터리 지침이 맥락에서 빠졌을 수 있다.
        this.subdirRulebook.reset();
        this.record({
          type: "compact",
          id: randomUUID(),
          at: now(),
          trigger: event.trigger,
          preTokens: event.preTokens,
          ...(event.postTokens === undefined ? {} : { postTokens: event.postTokens }),
        });
        this.emit(event);
        return;
      case "turn_end":
        this.finishTurn(event);
        return;
      case "model_reported":
        this.reportedModel = event.model;
        return;
      case "runner_state": {
        const state = this.connection?.runnerSession.state();
        if (state === undefined) return;
        const entry: RecordEntry = { type: "runner_state", state: state.value };
        // 입력 없는 세션 파일을 만들지 않되, 재옮기기 방지를 위해 버리지도 않는다.
        if (this.writer === undefined) this.unwrittenRunnerState = entry;
        else this.record(entry);
        return;
      }
      default:
        this.emit(event);
    }
  }

  /**
   * 끊김 때 실행기가 내는 isError turn_end도 여기로 온다(usage 0이라 비용도 0).
   * 끊김(disconnected)이면 보관한 입력을 버리고 알린다. 일반 실패면 다음 입력을 보낸다.
   */
  private finishTurn(event: Extract<RunnerEvent, { type: "turn_end" }>): void {
    this.flushAllText();
    this.preToolUses.clear();
    // 모델별 사용량이 없으면(이어가기의 첫 턴 등) 본 대화 토큰으로 추정한다.
    const table = this.deps.priceTable?.();
    const costUsd =
      event.usageByModel === undefined
        ? estimateCostUsd(event.model, event.usage, table)
        : estimateModelUsageCostUsd(event.usageByModel, table);
    this.accumulatedCostUsd += costUsd;
    this.record({
      type: "turn_end",
      id: randomUUID(),
      at: now(),
      model: event.model,
      usage: event.usage,
      costUsd,
      isError: event.isError,
    });
    this.busy = false;
    // 다음 입력을 보내기 전에 끝내야 그 턴의 도구를 막거나 글을 섞지 않는다.
    this.settleInjectedTurn(event.isError, event.errorMessage);
    this.emit({
      type: "turn_result",
      usage: event.usage,
      model: event.model,
      costUsd,
      totalCostUsd: this.accumulatedCostUsd,
      isError: event.isError,
      ...(event.errorMessage === undefined ? {} : { errorMessage: event.errorMessage }),
      ...(event.usageByModel === undefined ? {} : { usageByModel: event.usageByModel }),
    });
    if (event.isError) {
      this.fireHook({
        ...this.hookCommon(),
        point: "StopFailure",
        error: STOP_FAILURE_ERROR,
        ...(event.errorMessage === undefined ? {} : { errorDetails: event.errorMessage }),
      });
    }
    if (event.disconnected === true && this.pendingInputs.length > 0) {
      this.pendingInputs.length = 0;
      this.emit({ type: "error", message: PENDING_CANCELLED_MESSAGE });
    } else {
      this.deliverNextPending();
    }
    if (!this.busy && !this.closed) {
      this.fireHook({ ...this.hookCommon(), point: "Notification", message: IDLE_PROMPT_MESSAGE, notificationType: "idle_prompt" });
    }
  }

  private takeInjectedTurn(): InjectedTurn | undefined {
    const turn = this.injectedTurn;
    this.injectedTurn = undefined;
    return turn;
  }

  /** 오류 턴의 원인 문구가 있으면 실패 사유에 붙인다 */
  private settleInjectedTurn(isError: boolean, errorMessage: string | undefined): void {
    const turn = this.takeInjectedTurn();
    if (turn === undefined) return;
    if (isError && errorMessage !== undefined) turn.reject(new Error(`${INJECTED_TURN_FAILED_MESSAGE}: ${errorMessage}`));
    else if (isError || turn.interrupted) turn.reject(new Error(INJECTED_TURN_FAILED_MESSAGE));
    else if (turn.text.trim() === "") turn.reject(new Error(INJECTED_TURN_EMPTY_MESSAGE));
    else turn.resolve(turn.text);
  }

  /** PreToolUse 합친 결과의 ask(R32)와 서브에이전트 소속(R33)을 그 호출이 끝날 때까지 기억한다 */
  /**
   * 훅이 updatedInput으로 입력을 바꿨으면 바뀐 입력으로 deny 규칙만 다시 본다(R97). 맞으면 deny로 끝낸다.
   * 권한 규칙 처리기는 바꾸기 전 입력으로 판단했고, 합친 결과가 allow면 canUseTool도 불리지 않기 때문이다
   */
  private denyUpdatedInputByRules(toolName: string, outcome: HookOutcome): HookOutcome {
    if (outcome.updatedInput === undefined || outcome.permissionDecision === "deny") return outcome;
    const rule = matchedDenyRule({ toolName, input: outcome.updatedInput }, this.config.rules.collected, this.ruleContext());
    if (rule === undefined) return outcome;
    return { ...outcome, permissionDecision: "deny", block: { reason: ruleDeniedMessage(rule.text) } };
  }

  private rememberPreToolUse(input: Extract<HookInput, { point: "PreToolUse" }>, outcome: HookOutcome): void {
    this.preToolUses.set(input.toolUseId, {
      asked: outcome.permissionDecision === "ask",
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.agentType === undefined ? {} : { agentType: input.agentType }),
    });
  }

  /**
   * 분배기를 부르고 systemMessage를 화면 안내 줄로 낸다.
   * 같은 systemMessage가 SDK 출력에도 가지만, SDK가 그 줄을 메시지로 돌려줘도 이벤트 매퍼가 버려 두 번 보이지 않는다.
   */
  private async runHook(input: HookInput, signal: AbortSignal): Promise<HookOutcome> {
    const outcome = await this.hooks.run(input, signal);
    if (outcome.systemMessage !== undefined) this.emit({ type: "notice", text: outcome.systemMessage });
    return outcome;
  }

  /** 결과를 쓰지 않고 기다리지도 않는 지점(Notification·StopFailure). 처리기 예외는 분배기가 격리한다 */
  private fireHook(input: HookInput): void {
    void this.runHook(input, this.hookSignal());
  }

  private notifyPermissionPrompt(message: string): void {
    this.fireHook({ ...this.hookCommon(), point: "Notification", message, notificationType: "permission_prompt" });
  }

  /** 하네스가 직접 부르는 지점의 공통 입력 */
  private hookCommon(): HookCommon {
    const transcriptPath = this.connection?.runnerSession.transcriptPath();
    return {
      sessionId: this.currentSessionId,
      cwd: this.deps.cwd,
      permissionMode: this.mode,
      ...(transcriptPath === undefined ? {} : { transcriptPath }),
      harnessTranscriptPath: this.deps.records.pathOf(this.currentSessionId, this.deps.cwd),
    };
  }

  /** 지금 연결의 훅 signal. 연결이 없으면 abort되지 않는 signal */
  private hookSignal(): AbortSignal {
    return this.connection?.hooksAbort.signal ?? new AbortController().signal;
  }

  /**
   * 실행기가 만든 훅 입력에 하네스 기록 경로를 더한다. 지금 연결의 Stop에 마지막 응답 글이 없으면
   * 하네스가 기록한 마지막 본 대화 글을 넣는다.
   */
  private withSessionFields(input: HookInput, isCurrent: boolean): HookInput {
    const withPath: HookInput = {
      ...input,
      harnessTranscriptPath: this.deps.records.pathOf(input.sessionId, this.deps.cwd),
    };
    if (withPath.point !== "Stop" || withPath.lastAssistantMessage !== undefined) return withPath;
    if (!isCurrent || this.lastMainText === undefined) return withPath;
    return { ...withPath, lastAssistantMessage: this.lastMainText };
  }

  /**
   * Stop 훅은 turn_end보다 먼저 온다. 훅 처리기(기억 기록 등)가 이번 응답을 읽도록
   * 본 대화의 모은 글을 먼저 기록하고 쓰기가 끝나길 기다린다.
   */
  private async recordMainTextBeforeStop(): Promise<void> {
    this.flushText(undefined);
    await this.writer?.flush();
  }

  /** 보낼 연결이 없으면 꺼내지 않고 둔다 */
  private deliverNextPending(): void {
    if (this.replacing || this.connection === undefined) return;
    const next = this.pendingInputs.shift();
    if (next !== undefined) this.deliver(next);
  }

  private appendText(agentId: string | undefined, text: string): void {
    const key = agentId ?? MAIN_AGENT;
    this.textBuffers.set(key, (this.textBuffers.get(key) ?? "") + text);
  }

  /** 그 소속의 모은 글을 assistant 항목 하나로 쓴다 */
  private flushText(agentId: string | undefined): void {
    const key = agentId ?? MAIN_AGENT;
    const text = this.textBuffers.get(key);
    this.textBuffers.delete(key);
    if (text === undefined || text === "") return;
    if (agentId === undefined) this.lastMainText = text;
    this.record(withAgent({ type: "assistant", id: randomUUID(), at: now(), text }, agentId));
  }

  private flushAllText(): void {
    for (const key of [...this.textBuffers.keys()]) {
      this.flushText(key === MAIN_AGENT ? undefined : key);
    }
  }

  /** 기록 쓰기 실패는 턴을 멈추지 않는다. 경고는 세션 동안 한 번 */
  private record(entry: RecordEntry): void {
    try {
      if (this.writer === undefined) {
        this.writer = this.recordTarget.reopen
          ? this.deps.records.reopen(this.recordTarget.header)
          : this.deps.records.create(this.recordTarget.header);
        this.recordExists = true;
        const state = this.unwrittenRunnerState;
        this.unwrittenRunnerState = undefined;
        if (state !== undefined) this.writer.append(state);
      }
      this.writer.append(entry);
    } catch (error) {
      if (this.recordWarned) return;
      this.recordWarned = true;
      this.deps.onWarning(`세션 기록을 쓰지 못했어요: ${errorText(error)}`);
    }
  }

  /** 리스너(화면) 예외가 세션을 멈추지 않게 한다. 경고는 세션 동안 한 번 */
  private emit(event: HarnessEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        if (this.listenerWarned) continue;
        this.listenerWarned = true;
        this.deps.onWarning(`화면에 이벤트를 전하지 못했어요: ${errorText(error)}`);
      }
    }
  }
}

function now(): string {
  return new Date().toISOString();
}
