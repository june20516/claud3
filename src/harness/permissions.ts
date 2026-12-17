/** 하네스의 도구 권한 판단 (spec 5절 판단 순서). 실행기가 물어 온 호출만 여기로 온다. */
import path from "node:path";
import type { PermissionMode } from "./events.js";
import { buildAlwaysAllow, type AllowScope } from "./permissionRules/alwaysAllow.js";
import { matchedDenyRule, ruleDeniedMessage } from "./permissionRules/decide.js";
import { firstMatchingRule, type CollectedRules, type RuleContext, type ToolCallView } from "./permissionRules/match.js";
import type { PermissionPrompter, PermissionRequest } from "./prompts.js";
import type { ToolPermissionDecision, ToolPermissionRequest } from "./runner.js";

export const EDIT_TOOLS: readonly string[] = ["Edit", "Write", "NotebookEdit"];
export const PLAN_BLOCKED_TOOLS: readonly string[] = [...EDIT_TOOLS, "Bash"];

export const PLAN_MODE_DENIED_MESSAGE = "계획 모드에서는 계획만 세웁니다. submit_plan으로 계획을 내 주세요";
export const PLAN_MODE_CONTEXT = "지금은 계획 모드입니다. 파일을 고치지 말고 계획을 세운 뒤 submit_plan으로 내세요";
export const DENIED_MESSAGE = "사용자가 거부했습니다";
export const HOOK_DENIED_MESSAGE = "권한 요청 훅이 거절했습니다";

export const HOOK_ASK_REASON = "훅이 확인을 요청해 묻습니다";
export const askRuleReason = (rule: string): string => `묻기 규칙 ${rule} 때문에 묻습니다`;

const ALLOW: ToolPermissionDecision = { behavior: "allow" };

export type PermissionHookDecision =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message?: string };

export interface PermissionGateDeps {
  mode: () => PermissionMode;
  prompter: PermissionPrompter;
  rules: () => CollectedRules;
  ctx: () => RuleContext;
  /** "항상 허용" 규칙을 저장할 곳 */
  scope: () => AllowScope;
  saveAllow: (rules: string[], scope: AllowScope) => Promise<void>;
  /** 7단계 `PermissionRequest` 훅. 결정이 없으면 undefined. deny의 message가 없으면 `HOOK_DENIED_MESSAGE` */
  permissionRequestHook: (call: ToolCallView, toolUseId: string) => Promise<PermissionHookDecision | undefined>;
  /** 2단계 PreToolUse 훅이 이 호출에 ask를 냈는지 */
  hookAsked: (toolUseId: string) => boolean;
  /** 권한 카드를 띄우기 직전에 부른다 */
  notify: (call: ToolCallView) => void;
  onWarning: (message: string) => void;
}

/**
 * 편집 도구의 대상 파일이 프로젝트 안인지. 경로가 없으면 아니라고 본다.
 * 상대 경로는 규칙 맞춰 보기(`match.ts`)와 같이 cwd 기준으로 절대 경로를 만들고, 그 경로가 projectRoot 안인지 본다.
 */
function isEditInsideProject(call: ToolCallView, ctx: RuleContext): boolean {
  const value = call.input.file_path ?? call.input.notebook_path;
  if (typeof value !== "string" || value === "") return false;
  const relative = path.posix.relative(ctx.projectRoot, path.posix.resolve(ctx.cwd, value));
  return relative !== "" && relative !== ".." && !relative.startsWith("../") && !path.posix.isAbsolute(relative);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPermissionGate(deps: PermissionGateDeps) {
  /** 6단계. 모드가 묻지 않고 허용하는지. */
  function modeAllows(mode: PermissionMode, call: ToolCallView, ctx: RuleContext): boolean {
    if (mode === "bypass") return true;
    return mode === "acceptEdits" && EDIT_TOOLS.includes(call.toolName) && isEditInsideProject(call, ctx);
  }

  /** 8단계. 권한 카드로 묻고 "항상 허용"이면 allow 규칙으로 저장한다. */
  async function askCard(
    request: ToolPermissionRequest,
    call: ToolCallView,
    offerAlwaysAllow: boolean,
    askReason?: string,
  ): Promise<ToolPermissionDecision> {
    const scope = deps.scope();
    const alwaysAllow = offerAlwaysAllow
      ? buildAlwaysAllow(call, { ...deps.ctx(), scope, existingAllow: deps.rules().allow })
      : undefined;

    const card: PermissionRequest = { toolName: request.toolName, summary: request.summary, input: request.input, signal: request.signal };
    if (askReason !== undefined) card.askReason = askReason;
    if (alwaysAllow) card.alwaysAllow = { label: alwaysAllow.label };

    deps.notify(call);
    const answer = await deps.prompter(card);
    if (answer === "deny") return { behavior: "deny", message: DENIED_MESSAGE };
    if (answer === "always" && alwaysAllow) {
      try {
        await deps.saveAllow(alwaysAllow.rules, scope);
      } catch (error) {
        // 저장하지 못해도 사용자는 허용을 골랐으므로 이번 호출은 허용한다.
        deps.onWarning(`항상 허용 규칙을 저장하지 못했습니다: ${errorText(error)}`);
      }
    }
    return ALLOW;
  }

  return {
    async decide(request: ToolPermissionRequest): Promise<ToolPermissionDecision> {
      const mode = deps.mode();
      const call: ToolCallView = { toolName: request.toolName, input: request.input };

      // 1단계: 하네스 고정 규칙
      if (mode === "plan" && PLAN_BLOCKED_TOOLS.includes(request.toolName)) {
        return { behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE };
      }

      // 3단계: deny 규칙
      const rules = deps.rules();
      const ctx = deps.ctx();
      const denyRule = matchedDenyRule(call, rules, ctx);
      if (denyRule) return { behavior: "deny", message: ruleDeniedMessage(denyRule.text) };

      // 4단계: ask 규칙이 맞거나 2단계 PreToolUse 훅이 ask였으면 모드·훅과 상관없이 카드로 묻는다.
      // allow 규칙을 저장해도 ask가 먼저라 다시 묻게 되므로 "항상 허용"은 보이지 않는다.
      const askRule = firstMatchingRule(rules.ask, call, "ask", ctx);
      if (askRule || deps.hookAsked(request.toolUseId)) {
        return askCard(request, call, false, askRule ? askRuleReason(askRule.text) : HOOK_ASK_REASON);
      }

      // 6단계: 권한 모드
      if (modeAllows(mode, call, ctx)) return ALLOW;

      // 7단계: PermissionRequest 훅. 결정은 규칙으로 저장하지 않는다.
      const hookDecision = await deps.permissionRequestHook(call, request.toolUseId);
      if (hookDecision?.behavior === "allow") {
        const { updatedInput } = hookDecision;
        if (updatedInput === undefined) return ALLOW;
        // 훅이 바꾼 입력이 deny 규칙을 피하지 못하게 바뀐 입력으로 deny 규칙만 다시 본다(R97)
        const updatedDeny = matchedDenyRule({ toolName: request.toolName, input: updatedInput }, rules, ctx);
        if (updatedDeny) return { behavior: "deny", message: ruleDeniedMessage(updatedDeny.text) };
        return { behavior: "allow", updatedInput };
      }
      if (hookDecision?.behavior === "deny") {
        return { behavior: "deny", message: hookDecision.message ?? HOOK_DENIED_MESSAGE };
      }

      // 8단계: 권한 카드
      return askCard(request, call, true);
    },
  };
}
