import { describe, expect, it, vi } from "vitest";
import type { PermissionMode } from "../src/harness/events.js";
import {
  createPermissionGate,
  PLAN_MODE_DENIED_MESSAGE,
  DENIED_MESSAGE,
} from "../src/harness/permissions.js";
import type { PermissionDecision } from "../src/harness/prompts.js";
import type { ToolPermissionRequest } from "../src/harness/runner.js";

function request(toolName: string, summary = "요약"): ToolPermissionRequest {
  return { toolName, toolUseId: "t1", input: {}, summary };
}

function setup(mode: PermissionMode, answer: PermissionDecision = "allow") {
  const prompter = vi.fn(async () => answer);
  const gate = createPermissionGate({ mode: () => mode, prompter });
  return { gate, prompter };
}

describe("권한 판단", () => {
  it("plan에서 Edit은 묻지 않고 거절한다", async () => {
    const { gate, prompter } = setup("plan");
    expect(await gate.decide(request("Edit"))).toEqual({ behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE });
    expect(prompter).not.toHaveBeenCalled();
  });

  it("plan에서 Bash도 거절한다", async () => {
    const { gate } = setup("plan");
    expect((await gate.decide(request("Bash"))).behavior).toBe("deny");
  });

  it("plan에서 편집·Bash가 아닌 도구는 default처럼 묻는다", async () => {
    const { gate, prompter } = setup("plan");
    expect(await gate.decide(request("WebFetch"))).toEqual({ behavior: "allow" });
    expect(prompter).toHaveBeenCalledTimes(1);
  });

  it("acceptEdits에서 Write는 묻지 않고 허용한다", async () => {
    const { gate, prompter } = setup("acceptEdits");
    expect(await gate.decide(request("Write"))).toEqual({ behavior: "allow" });
    expect(prompter).not.toHaveBeenCalled();
  });

  it("acceptEdits에서 Bash는 묻는다", async () => {
    const { gate, prompter } = setup("acceptEdits");
    await gate.decide(request("Bash"));
    expect(prompter).toHaveBeenCalledTimes(1);
  });

  it("always는 같은 도구·같은 요약만 다시 묻지 않는다", async () => {
    const { gate, prompter } = setup("default", "always");
    expect(await gate.decide(request("Bash", "ls"))).toEqual({ behavior: "allow" });
    await gate.decide(request("Bash", "ls"));
    expect(prompter).toHaveBeenCalledTimes(1);
    await gate.decide(request("Bash", "rm x"));
    expect(prompter).toHaveBeenCalledTimes(2);
  });

  it("거부하면 deny와 거부 문구를 돌려준다", async () => {
    const { gate } = setup("default", "deny");
    expect(await gate.decide(request("Bash"))).toEqual({ behavior: "deny", message: DENIED_MESSAGE });
    expect(DENIED_MESSAGE).toBe("사용자가 거부했습니다");
  });

  it("auto에서도 실행기가 물어 온 요청은 묻는다", async () => {
    const { gate, prompter } = setup("auto");
    await gate.decide(request("Bash"));
    expect(prompter).toHaveBeenCalledTimes(1);
  });

  it("allowAcceptEdits는 허용으로 다룬다", async () => {
    const { gate } = setup("default", "allowAcceptEdits");
    expect(await gate.decide(request("Bash"))).toEqual({ behavior: "allow" });
  });

  it("prompter에는 도구 이름·요약·signal만 넘긴다", async () => {
    const { gate, prompter } = setup("default");
    const signal = new AbortController().signal;
    await gate.decide({ ...request("Bash", "ls"), signal });
    expect(prompter).toHaveBeenCalledWith({ toolName: "Bash", summary: "ls", signal });
  });

  it("NotebookEdit은 acceptEdits에서 자동 허용하고 plan에서 거절한다", async () => {
    const accept = setup("acceptEdits");
    expect(await accept.gate.decide(request("NotebookEdit"))).toEqual({ behavior: "allow" });
    expect(accept.prompter).not.toHaveBeenCalled();

    const plan = setup("plan");
    expect(await plan.gate.decide(request("NotebookEdit"))).toEqual({
      behavior: "deny",
      message: PLAN_MODE_DENIED_MESSAGE,
    });
    expect(plan.prompter).not.toHaveBeenCalled();
  });

  it("거부한 요청은 기억하지 않아 다시 묻는다", async () => {
    const { gate, prompter } = setup("default", "deny");
    await gate.decide(request("Bash", "ls"));
    await gate.decide(request("Bash", "ls"));
    expect(prompter).toHaveBeenCalledTimes(2);
  });
});
