import { join } from "node:path";
import type { CommandContext } from "../commands.js";
import { projectSettingFiles, type ResolvedHarnessConfig } from "../harness/config/resolve.js";
import { findProjectRoot } from "../harness/config/rulebook.js";
import type { PermissionMode } from "../harness/events.js";
import { DEFAULT_PRICE_TABLE, estimateModelUsageCostByModel, type PriceTable } from "../harness/pricing.js";
import type { AllowScope } from "../harness/permissionRules/alwaysAllow.js";
import { saveAllowRules } from "../harness/permissionRules/save.js";
import type { PermissionPrompter, UserQuestionPrompter } from "../harness/prompts.js";
import type { RecordStore } from "../harness/record/store.js";
import type { Runner } from "../harness/runner.js";
import { HarnessSession } from "../harness/session.js";
import { openPersona } from "../persona/bootstrap.js";
import { createConditionSheet } from "../persona/condition/create.js";
import { globalGrowthRulesPath } from "../persona/growth/store.js";
import type { GrowthTools } from "../persona/growth/tools.js";
import { globalRelationshipRulesPath } from "../persona/relationship/store.js";
import type { PersonaRuntime } from "../persona/runtime.js";
import { loadSessionList } from "../sessionList.js";
import { countGlobalRules, runStartupFlow } from "../startupFlow.js";
import type { StartupIo } from "../ui/runOptions.js";
import type { UsageCall } from "../usageLog.js";
import { readUsage, type UsageSnapshot } from "../usageStore.js";
import { personaCreator, researchUsageCall } from "./personaCreator.js";
import type { AppServices } from "./services.js";

export interface ChatSessionParams {
  runner: Runner;
  records: RecordStore;
  cwd: string;
  prompter: PermissionPrompter;
  askUser: UserQuestionPrompter;
  /** --persona로 켠 인격. 시스템 append·훅 처리기·기록 머리의 인격 이름을 준다. */
  persona?: Pick<PersonaRuntime, "systemAppend" | "hookHandlers" | "snapshot">;
  /** 성장이 켜졌을 때만. 같은 처리기를 하네스 도구로 연결마다 실행기에 넣는다. */
  growthTools?: Pick<GrowthTools, "harnessTools">;
  /** 연결마다 하네스 구성(룰북·스킬·MCP·사용자 훅·권한 규칙)을 다시 읽는다. 경고는 받은 onWarning으로(세션이 한 번만 냄). */
  resolveConfig: (onWarning: (message: string) => void) => Promise<ResolvedHarnessConfig>;
  /** "항상 허용" 규칙 저장 */
  saveAllowRules: (rules: string[], scope: AllowScope) => Promise<void>;
  /** 하위 디렉터리 룰북 파일 이름(앱 설정 rulebookNames) */
  rulebookNames?: readonly string[];
  model?: string;
  initialMode: PermissionMode;
  onWarning: (message: string) => void;
  /** 구성 경고 거르기(`createOnceWarning`). `/permissions`와 함께 써서 같은 경고를 한 번만 낸다 */
  configWarning?: (message: string) => void;
  /** 참이면 실행기가 생각 요약을 받는다(GUI). 터미널은 넘기지 않는다 */
  thinkingSummary?: boolean;
  /** 비용 추정 가격표 */
  priceTable?: () => PriceTable;
}

/** 본 대화 하네스 세션. 화면은 이것만 본다. */
export function createChatSession(params: ChatSessionParams): HarnessSession {
  const { persona, growthTools } = params;
  return new HarnessSession({
    runner: params.runner,
    cwd: params.cwd,
    records: params.records,
    prompter: params.prompter,
    askUser: params.askUser,
    hookHandlers: persona === undefined ? [] : [persona.hookHandlers],
    extraTools: () => growthTools?.harnessTools() ?? [],
    personaAppend: persona?.systemAppend ?? "",
    resolveConfig: params.resolveConfig,
    saveAllowRules: params.saveAllowRules,
    ...(params.rulebookNames === undefined ? {} : { rulebookNames: params.rulebookNames }),
    ...(persona === undefined ? {} : { persona: persona.snapshot().profile.name }),
    ...(params.model === undefined ? {} : { model: params.model }),
    initialMode: params.initialMode,
    initialTotalUsd: 0,
    onWarning: params.onWarning,
    ...(params.configWarning === undefined ? {} : { configWarning: params.configWarning }),
    ...(params.thinkingSummary === undefined ? {} : { thinkingSummary: params.thinkingSummary }),
    ...(params.priceTable === undefined ? {} : { priceTable: params.priceTable }),
  });
}

export interface OpenConversationParams {
  cwd: string;
  persona?: string;
  prompter: PermissionPrompter;
  asker: UserQuestionPrompter;
  model?: string;
  initialMode: PermissionMode;
  /** 답할 사람이 있는지. 시작 질문·관계 검토가 이 기준을 쓴다 */
  interactive: boolean;
  /** 참이면 실행기가 생각 요약을 받는다(GUI 혼잣말). 터미널은 넘기지 않는다 */
  thinkingSummary?: boolean;
  /** 비용 추정 가격표. 계산할 때마다 읽는다. 없으면 기본 가격표 */
  priceTable?: () => PriceTable;
}

export interface Conversation {
  session: HarnessSession;
  /** --persona로 켠 인격(있을 때만). 화면이 구독해 캐릭터 패널을 그린다. */
  persona?: Pick<PersonaRuntime, "snapshot" | "subscribe">;
  /** print·pickSession·askQuestions·commandSignal은 화면이 직접 제공한다. */
  commandContext: Omit<CommandContext, "print" | "pickSession" | "askQuestions" | "commandSignal">;
  /** 연결 전에 묻는 시작 질문(첫 실행 가져오기·처음 여는 프로젝트) */
  beforeStart: (io: StartupIo) => Promise<void>;
  /** 마지막으로 시작된 턴 기록(`usage.json` 더하기 포함)이 끝난 뒤의 사용량. 기록 실패는 던지지 않고 읽은 값을 돌려준다 */
  usageAfterTurn(): Promise<UsageSnapshot>;
  /** 대기 중인 관계 단계 제안이 있는지(열 때 한 번 읽음) */
  pendingProposal: boolean;
  /** 성장 도구의 승인 질문 창을 묶는다. undefined면 승인을 받을 수 없다고 답한다. 성장이 꺼졌으면 아무것도 하지 않는다 */
  bindGrowthAsker(asker: UserQuestionPrompter | undefined): void;
  close(): Promise<void>;
}

export type OpenConversationResult = { ok: true; conversation: Conversation } | { ok: false; message: string };

/**
 * 대화 하나(터미널 실행 한 번, GUI 창 하나)를 연다: 인격 → 하네스 세션 → 명령 맥락·시작 흐름.
 * 세션은 시작하지 않는다(화면이 시작 질문 뒤에 연다).
 */
export async function openConversation(
  services: AppServices,
  params: OpenConversationParams,
): Promise<OpenConversationResult> {
  const { cwd } = params;
  const { harnessStore, records, notices, migration, configDir, homeDir, userConfig } = services;
  const warn = services.onWarning;
  const priceTable = params.priceTable ?? (() => DEFAULT_PRICE_TABLE);
  const personasDir = join(configDir, "personas");
  // 인격을 세션보다 먼저 열므로 세션 id는 호출 때 늦게 읽는다.
  let chatSession: HarnessSession | undefined;
  const modelClient = services.modelClientFor(() => chatSession?.sessionId);

  let opened: Extract<Awaited<ReturnType<typeof openPersona>>, { ok: true }> | undefined;
  if (params.persona !== undefined) {
    const result = await openPersona(params.persona, {
      modelClient,
      onWarning: warn,
      dir: personasDir,
      globalRulesPath: globalRelationshipRulesPath(configDir),
      globalGrowthRulesPath: globalGrowthRulesPath(configDir),
      extraHolidays: userConfig.holidays ?? [],
      // 기억 기록기는 본 대화와 같은 하네스 기록 저장소를 읽는다.
      readEntries: async (sessionId, entriesCwd) => (await records.open(sessionId, entriesCwd))?.entries ?? [],
      // 옮기는 중인 기록을 읽어 경험이 겹치지 않게, 기억 따라잡기는 옮기기가 끝난 뒤에 한다.
      catchUpAfter: migration.done,
    });
    if (!result.ok) {
      return { ok: false, message: result.message };
    }
    opened = result;
  }
  const persona = opened?.runtime;
  const relationship = opened?.relationship;
  const growth = opened?.growth;
  const growthTools = opened?.growthTools;

  const session = createChatSession({
    runner: services.chatRunner(),
    records,
    cwd,
    prompter: params.prompter,
    askUser: params.asker,
    ...(persona === undefined ? {} : { persona }),
    ...(growthTools === undefined ? {} : { growthTools }),
    ...(params.model === undefined ? {} : { model: params.model }),
    resolveConfig: services.resolveConfig(cwd),
    saveAllowRules: async (rules, scope) => saveAllowRules(harnessStore, await findProjectRoot(cwd), rules, scope),
    ...(userConfig.rulebookNames === undefined ? {} : { rulebookNames: userConfig.rulebookNames }),
    initialMode: params.initialMode,
    onWarning: warn,
    configWarning: services.configWarning,
    ...(params.thinkingSummary === undefined ? {} : { thinkingSummary: params.thinkingSummary }),
    priceTable,
  });
  chatSession = session;
  // /import와 첫 실행 가져오기가 같은 의존성을 쓴다.
  const importDeps = services.importDeps(cwd);
  const researchRunner = services.researchRunner();

  // 턴마다 호출 기록 한 줄을 남긴다. 화면이 session을 구독하기 전에 구독해야 화면 리스너가 turn_result 직후 부른 usageAfterTurn도 이 기록을 기다린다.
  // 기록은 앞 턴이 끝난 뒤 차례로 해서 usageAfterTurn이 앞 턴까지 반영된 값을 읽게 한다.
  let lastTurnRecord: Promise<void> = Promise.resolve();
  session.onEvent((event) => {
    if (event.type !== "turn_result") return;
    const models = event.usageByModel ?? { [event.model]: { ...event.usage, webSearchRequests: 0 } };
    const { usd, approx, byModel } = estimateModelUsageCostByModel(models, priceTable());
    const call: UsageCall = {
      at: new Date().toISOString(),
      sessionId: session.sessionId,
      kind: "turn",
      models,
      usd,
      modelUsd: byModel,
      ...(approx === undefined ? {} : { approx }),
    };
    lastTurnRecord = lastTurnRecord.catch(() => undefined).then(() => services.recordCall(call));
  });
  const usageAfterTurn = async (): Promise<UsageSnapshot> => {
    await lastTurnRecord.catch(() => undefined);
    return readUsage(configDir);
  };

  const commandContext: Conversation["commandContext"] = {
    session,
    readUsage: () => readUsage(configDir),
    listSessions: () => loadSessionList({ cwd, records }),
    migration,
    ...(persona === undefined
      ? {}
      : { showCondition: () => persona.conditionReport(), currentPersonaName: persona.snapshot().profile.name }),
    ...(relationship === undefined ? {} : { relationship }),
    ...(growth === undefined ? {} : { growth }),
    importFlow: importDeps,
    harnessSettings: { store: harnessStore, cwd, homeDir, onWarning: services.configWarning },
    createConditionSheet: (name, io) =>
      createConditionSheet(name, io, {
        modelClient,
        clock: () => new Date(),
        dir: personasDir,
        onSaved: async (sheet) => {
          if (persona !== undefined && sheet.persona === persona.snapshot().profile.name) {
            await persona.setConditionSheet(sheet);
          }
        },
      }),
    createPersona: personaCreator({
      runner: researchRunner,
      modelClient,
      recordResearch: (models, usd) =>
        services.recordCall({ ...researchUsageCall(models, usd), sessionId: session.sessionId }),
      personasDir,
      priceTable,
    }),
  };

  return {
    ok: true,
    conversation: {
      session,
      ...(persona === undefined ? {} : { persona }),
      commandContext,
      // 연결 전에 묻는다. 끝난 뒤 화면이 세션을 열고 시작 명령(/resume·/relationship review)을 낸다.
      beforeStart: (io) =>
        runStartupFlow(io, {
          store: harnessStore,
          cwd,
          interactive: params.interactive,
          importDeps,
          listProjectSettingFiles: projectSettingFiles,
          globalRuleCount: () => countGlobalRules(harnessStore),
          // 바뀐 설정 안내는 경고가 아니라 일반 안내다
          notify: (line) => notices.publish(line, "info"),
        }),
      usageAfterTurn,
      pendingProposal: relationship?.hasPendingProposal() ?? false,
      bindGrowthAsker: (asker) => growthTools?.bindAsker(asker),
      // 인격 런타임은 따로 닫을 자원이 없다. 기억 기록(SessionEnd)은 세션을 닫을 때 훅으로 처리된다.
      close: () => session.close(),
    },
  };
}
