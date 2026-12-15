/** 하네스의 도구 권한 판단 (spec 6절). 실행기가 물어 온 호출만 여기로 온다. */
import type { PermissionMode } from "./events.js";
import type { PermissionPrompter } from "./prompts.js";
import type { ToolPermissionDecision, ToolPermissionRequest } from "./runner.js";

export const EDIT_TOOLS: readonly string[] = ["Edit", "Write", "NotebookEdit"];
export const PLAN_BLOCKED_TOOLS: readonly string[] = [...EDIT_TOOLS, "Bash"];

export const PLAN_MODE_DENIED_MESSAGE = "계획 모드에서는 계획만 세웁니다. submit_plan으로 계획을 내 주세요";
export const PLAN_MODE_CONTEXT = "지금은 계획 모드입니다. 파일을 고치지 말고 계획을 세운 뒤 submit_plan으로 내세요";
export const DENIED_MESSAGE = "사용자가 거부했습니다";

const ALLOW: ToolPermissionDecision = { behavior: "allow" };

export interface PermissionGateDeps {
  mode: () => PermissionMode;
  prompter: PermissionPrompter;
}

export function createPermissionGate(deps: PermissionGateDeps) {
  // "항상 허용"은 게이트 수명 동안, 같은 도구·같은 요약에만 적용한다.
  const alwaysAllowed = new Set<string>();

  async function ask(request: ToolPermissionRequest): Promise<ToolPermissionDecision> {
    const key = `${request.toolName}\u0000${request.summary}`;
    if (alwaysAllowed.has(key)) return ALLOW;

    const answer = await deps.prompter({
      toolName: request.toolName,
      summary: request.summary,
      signal: request.signal,
    });
    if (answer === "deny") return { behavior: "deny", message: DENIED_MESSAGE };
    if (answer === "always") alwaysAllowed.add(key);
    return ALLOW;
  }

  return {
    async decide(request: ToolPermissionRequest): Promise<ToolPermissionDecision> {
      const mode = deps.mode();
      if (mode === "plan" && PLAN_BLOCKED_TOOLS.includes(request.toolName)) {
        return { behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE };
      }
      if (mode === "acceptEdits" && EDIT_TOOLS.includes(request.toolName)) return ALLOW;
      return ask(request);
    },
  };
}
