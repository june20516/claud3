import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters, styleText } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { HELP_TEXT } from "../src/commands.js";
import type { CommandContext } from "../src/commands.js";
import type { HarnessEvent, PermissionMode } from "../src/harness/events.js";
import type { RecordEntry } from "../src/harness/record/types.js";
import type { HarnessSession } from "../src/harness/session.js";
import { historyLines } from "../src/sessionHistory.js";
import type { UsageSnapshot } from "../src/usageStore.js";
import {
  AGENT_FAILED_TEXT,
  HISTORY_HEADER,
  MultilineBuffer,
  agentLabel,
  createPlainUi,
  formatEvent,
  formatStatusLine,
  parseDecision,
  parsePlanDecision,
} from "../src/ui/plain.js";
import type { UiRunOptions } from "../src/ui/runOptions.js";
import { createNoticeChannel } from "../src/ui/notices.js";
import { loadHistory } from "../src/inputHistory.js";

describe("parseDecision", () => {
  it("y/yes는 allow, n/no는 deny, a/always는 always (대소문자 무시)", () => {
    expect(parseDecision("y")).toBe("allow");
    expect(parseDecision("YES")).toBe("allow");
    expect(parseDecision("n")).toBe("deny");
    expect(parseDecision("No")).toBe("deny");
    expect(parseDecision("a")).toBe("always");
    expect(parseDecision(" always ")).toBe("always");
  });

  it("그 밖의 답은 undefined", () => {
    expect(parseDecision("")).toBeUndefined();
    expect(parseDecision("maybe")).toBeUndefined();
  });
});

describe("parsePlanDecision", () => {
  it("y/yes는 allow, e는 allowAcceptEdits, n/no는 deny (대소문자·앞뒤 공백 무시)", () => {
    expect(parsePlanDecision("y")).toBe("allow");
    expect(parsePlanDecision("yes")).toBe("allow");
    expect(parsePlanDecision("E")).toBe("allowAcceptEdits");
    expect(parsePlanDecision(" n ")).toBe("deny");
    expect(parsePlanDecision("no")).toBe("deny");
  });

  it("a와 빈 답을 포함한 그 밖의 답은 undefined", () => {
    expect(parsePlanDecision("a")).toBeUndefined();
    expect(parsePlanDecision("")).toBeUndefined();
  });
});

const ZERO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

describe("formatEvent", () => {
  it("session_start는 실행기와 모델을 표시하고, 모델이 비었으면 기본 모델로 보인다", () => {
    const text = formatEvent({ type: "session_start", sessionId: "s1", runner: "claude-sdk", model: "claude-haiku-5-5" });
    expect(text).toContain("claud3 · claude-sdk · claude-haiku-5-5");
    expect(formatEvent({ type: "session_start", sessionId: "s1", runner: "claude-sdk", model: "" })).toContain(
      "claud3 · claude-sdk · 기본 모델",
    );
  });

  it("input·thinking_delta·성공한 agent_end와 서브에이전트 글·성공한 도구 끝은 아무것도 그리지 않는다", () => {
    expect(formatEvent({ type: "input", entryId: "e1", text: "안녕", source: "human" })).toBe("");
    expect(formatEvent({ type: "thinking_delta", text: "생각" })).toBe("");
    expect(formatEvent({ type: "agent_end", agentId: "a1", isError: false })).toBe("");
    expect(formatEvent({ type: "text_delta", text: "서브 글", agentId: "a1" })).toBe("");
    expect(formatEvent({ type: "tool_end", toolUseId: "t1", isError: false, summary: "x", agentId: "a1" })).toBe("");
  });

  it("서브에이전트 도구 오류와 서브에이전트 실패는 묶음 아래 들여쓴 오류 줄", () => {
    const place = { depth: 1, label: "코드 찾기" };
    const toolError = formatEvent({ type: "tool_end", toolUseId: "t1", isError: true, summary: "권한 없음", agentId: "a1" }, place);
    expect(stripVTControlCharacters(toolError)).toBe("  ⎿ [코드 찾기] 권한 없음\n");
    const failed = formatEvent({ type: "agent_end", agentId: "a1", isError: true }, place);
    expect(stripVTControlCharacters(failed)).toBe(`  ⎿ [코드 찾기] ${AGENT_FAILED_TEXT}\n`);
  });

  it("agentLabel은 설명 앞 20자, 길면 …", () => {
    expect(agentLabel("코드 찾기")).toBe("코드 찾기");
    expect(agentLabel("가".repeat(21))).toBe(`${"가".repeat(20)}…`);
  });

  it("agent_start는 묶음 줄, agentId 있는 tool_start는 depth만큼 들여쓴 한 줄(diff 없음)", () => {
    const agent = formatEvent({ type: "agent_start", agentId: "a1", description: "코드 찾기", agentType: "Explore" });
    expect(stripVTControlCharacters(agent)).toBe("\n⏺ Explore(코드 찾기)\n");
    const nested = formatEvent(
      { type: "agent_start", agentId: "a2", description: "더", agentType: "Explore", parentAgentId: "a1" },
      { depth: 1 },
    );
    expect(stripVTControlCharacters(nested)).toBe("  ⏺ Explore(더)\n");
    const tool = formatEvent(
      {
        type: "tool_start",
        toolUseId: "t1",
        name: "Edit",
        summary: "a.ts",
        input: { file_path: "a.ts", old_string: "old", new_string: "new" },
        agentId: "a1",
      },
      { depth: 1, label: "코드 찾기" },
    );
    expect(stripVTControlCharacters(tool)).toBe("  ⎿ [코드 찾기] Edit(a.ts)\n");
  });

  it("todo_update는 한 줄 요약", () => {
    const text = formatEvent({
      type: "todo_update",
      items: [
        { text: "a", status: "done" },
        { text: "b", status: "pending" },
        { text: "c", status: "pending" },
      ],
    });
    expect(stripVTControlCharacters(text)).toBe("\n할 일 3개 중 1개 완료\n");
  });

  it("text_delta는 그대로", () => {
    expect(formatEvent({ type: "text_delta", text: "안녕" })).toBe("안녕");
  });

  it("tool_start는 '⏺ Bash(npm test)' 포함", () => {
    expect(formatEvent({ type: "tool_start", toolUseId: "t1", name: "Bash", summary: "npm test", input: {} })).toContain("⏺ Bash(npm test)");
  });

  it("Edit tool_start는 한 줄 뒤에 diff를 이어서 표시", () => {
    const text = formatEvent({
      type: "tool_start",
      toolUseId: "t1",
      name: "Edit",
      summary: "a.ts",
      input: { file_path: "a.ts", old_string: "old", new_string: "new" },
    });
    expect(text).toContain("⏺ Edit(a.ts)");
    expect(text).toContain("- old");
    expect(text).toContain("+ new");
    expect(text.indexOf("⏺ Edit(a.ts)")).toBeLessThan(text.indexOf("- old"));
  });

  it("Edit diff 아래에 파일 경로와 삭제·추가 요약을 붙이고, 도구 줄은 흐리게 한다", () => {
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("NO_COLOR", "");
    const text = formatEvent(
      {
        type: "tool_start",
        toolUseId: "t1",
        name: "Edit",
        summary: "a.ts",
        input: { file_path: "a.ts", old_string: "old", new_string: "new" },
      },
      { width: 30 },
    );
    vi.unstubAllEnvs();
    const plainText = stripVTControlCharacters(text);

    expect(text).toContain("\u001b[2m⏺ Edit(a.ts)");
    expect(plainText).toContain(`    + new${" ".repeat(21)}`);
    expect(plainText.indexOf("+ new")).toBeLessThan(plainText.indexOf("⎿ a.ts · 1줄 삭제, 1줄 추가"));
  });

  it("token_usage는 아무것도 그리지 않는다", () => {
    expect(formatEvent({ type: "token_usage", input: 1, cacheRead: 0, cacheWrite: 0, output: 1 })).toBe("");
  });

  it("notice(훅 안내)는 한 줄", () => {
    expect(stripVTControlCharacters(formatEvent({ type: "notice", text: "훅 안내" }))).toBe("\n훅 안내\n");
  });

  it("carry_over는 이어받은 글의 앞 80자 한 줄", () => {
    const text = `첫 줄\n${"가".repeat(100)}`;
    const event = { type: "carry_over", carryOver: { kind: "summary", fromSessionId: "s0", text } } as const;

    expect(stripVTControlCharacters(formatEvent(event))).toBe(`\n이어받은 대화: 첫 줄 ${"가".repeat(76)}\n`);
  });

  it("permission_mode는 '권한 모드: <설명>' 한 줄", () => {
    expect(stripVTControlCharacters(formatEvent({ type: "permission_mode", mode: "plan" }))).toBe(
      "\n권한 모드: plan — 계획만 세우고 도구 실행 안 함\n",
    );
  });

  it("성공한 tool_end는 빈 문자열", () => {
    expect(formatEvent({ type: "tool_end", toolUseId: "t1", isError: false, summary: "ok" })).toBe("");
  });

  it("실패한 tool_end는 '⎿ <summary>' 포함", () => {
    expect(formatEvent({ type: "tool_end", toolUseId: "t1", isError: true, summary: "not found" })).toContain("⎿ not found");
  });

  it("turn_result는 '$0.0012 · 누적 $0.0100' 포함", () => {
    expect(formatEvent({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.0012, totalCostUsd: 0.01, isError: false })).toContain("$0.0012 · 누적 $0.0100");
  });

  it("credit balance 오류면 오류 메시지와 크레딧 소진 안내 포함", () => {
    const text = formatEvent({
      type: "turn_result",
      usage: ZERO_USAGE,
      model: "opus",
      costUsd: 0,
      totalCostUsd: 0,
      isError: true,
      errorMessage: "API Error: Your Credit Balance is too low",
    });
    expect(text).toContain("API Error: Your Credit Balance is too low");
    expect(text).toContain("프로모션 크레딧이 소진되었거나 만료되었을 수 있습니다 (Console › Billing 확인)");
  });

  it("다른 오류에는 크레딧 안내가 없다", () => {
    const text = formatEvent({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0, totalCostUsd: 0, isError: true, errorMessage: "boom" });
    expect(text).toContain("boom");
    expect(text).not.toContain("프로모션 크레딧");
  });

  it("history는 기록 항목을 지금 화면 줄로 바꿔 머리말 아래에 그린다", () => {
    const at = "2026-12-15T00:00:00.000Z";
    const entries: RecordEntry[] = [
      { type: "user", id: "u1", at, text: "이전 입력", source: "human" },
      { type: "assistant", id: "a1", at, text: "이전 응답" },
      { type: "tool_call", id: "c1", at, toolUseId: "t1", name: "Bash", input: { command: "ls" } },
    ];
    const text = formatEvent({ type: "history", entries });
    expect(text).toContain(historyLines(entries).join("\n"));
    expect(stripVTControlCharacters(text)).toBe(`\n${HISTORY_HEADER}\n> 이전 입력\n\n이전 응답\n\n⏺ Bash(ls)\n`);
  });

  it("보일 항목이 없는 history는 아무것도 그리지 않는다", () => {
    expect(formatEvent({ type: "history", entries: [] })).toBe("");
  });

  it("session_closed는 'claud3 --resume <id>'와 누적 비용 포함", () => {
    const text = formatEvent({ type: "session_closed", sessionId: "abc", totalCostUsd: 0.5, resumable: true });
    expect(text).toContain("claud3 --resume abc");
    expect(text).toContain("누적 비용 $0.5000");
  });

  it("기록이 없는 세션(resumable false)은 이어서 안내 없이 누적 비용만", () => {
    const text = formatEvent({ type: "session_closed", sessionId: "abc", totalCostUsd: 0.5, resumable: false });
    expect(text).not.toContain("--resume");
    expect(text).not.toContain("abc");
    expect(text).toContain("누적 비용 $0.5000");
  });
});

function createTestUi() {
  const input = new PassThrough();
  const output = new PassThrough();
  const state = { written: "" };
  output.on("data", (chunk: Buffer) => {
    state.written += chunk.toString();
  });
  const ui = createPlainUi({ input, output });
  const questionCount = (): number => state.written.split("허용할까요?").length - 1;
  return { input, state, ui, questionCount };
}

describe("createPlainUi prompter", () => {
  it("동시에 온 권한 요청 두 개를 차례로 묻고 각각의 답을 돌려준다", async () => {
    const { input, ui, questionCount } = createTestUi();

    const first = ui.prompter({ toolName: "WebFetch", summary: "a" });
    const second = ui.prompter({ toolName: "WebFetch", summary: "b" });
    await vi.waitFor(() => expect(questionCount()).toBe(1));
    input.write("y\n");
    await expect(first).resolves.toBe("allow");

    await vi.waitFor(() => expect(questionCount()).toBe(2));
    input.write("n\n");
    await expect(second).resolves.toBe("deny");
  });

  it("SDK가 signal로 요청을 취소하면 질문을 닫고 deny를 돌려준다", async () => {
    const { ui, questionCount } = createTestUi();
    const controller = new AbortController();

    const decision = ui.prompter({ toolName: "Bash", summary: "ls", signal: controller.signal });
    await vi.waitFor(() => expect(questionCount()).toBe(1));
    controller.abort();

    await expect(decision).resolves.toBe("deny");
  });

  it("이미 취소된 요청은 묻지 않고 deny를 돌려준다", async () => {
    const { ui, questionCount } = createTestUi();
    const controller = new AbortController();
    controller.abort();

    await expect(ui.prompter({ toolName: "Bash", summary: "ls", signal: controller.signal })).resolves.toBe("deny");
    expect(questionCount()).toBe(0);
  });

  it("묻는 이유가 있으면 질문 앞에 그 줄을 보인다", async () => {
    const { input, state, ui } = createTestUi();

    const decision = ui.prompter({ toolName: "Bash", summary: "ls", askReason: "훅이 확인을 요청해 묻습니다" });
    await vi.waitFor(() => expect(state.written).toContain("훅이 확인을 요청해 묻습니다"));
    input.write("y\n");

    await expect(decision).resolves.toBe("allow");
  });

  it("요청에 항상 허용 문구가 있으면 [a]로 보이고 a는 always", async () => {
    const { input, state, ui } = createTestUi();

    const decision = ui.prompter({ toolName: "Bash", summary: "ls", alwaysAllow: { label: "이 프로젝트에서 `ls`로 시작하는 명령" } });
    await vi.waitFor(() =>
      expect(state.written).toContain("Bash(ls) 허용할까요? [y]이번만 [n]거부 [a]이 프로젝트에서 `ls`로 시작하는 명령 › "),
    );
    input.write("a\n");

    await expect(decision).resolves.toBe("always");
  });

  it("항상 허용 문구가 없으면 [a]를 보이지 않고 a는 다시 묻는다", async () => {
    const { input, state, ui, questionCount } = createTestUi();

    const decision = ui.prompter({ toolName: "Bash", summary: "ls" });
    await vi.waitFor(() => expect(state.written).toContain("Bash(ls) 허용할까요? [y]이번만 [n]거부 › "));
    input.write("a\n");
    await vi.waitFor(() => expect(questionCount()).toBe(2));
    input.write("y\n");

    await expect(decision).resolves.toBe("allow");
  });

  it("잘못된 답 'x' 후 'y' → 다시 묻고 allow", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString();
    });
    const ui = createPlainUi({ input, output });

    const decision = ui.prompter({ toolName: "Bash", summary: "ls" });
    await vi.waitFor(() => expect(written).toContain("Bash(ls) 허용할까요? [y]이번만 [n]거부 › "));
    input.write("x\n");
    await vi.waitFor(() => expect(written.split("허용할까요?").length - 1).toBe(2));
    input.write("y\n");

    await expect(decision).resolves.toBe("allow");
  });
});

describe("createPlainUi asker", () => {
  const questions = [
    {
      question: "어떤 방식으로 할까요?",
      header: "방식",
      multiSelect: false,
      options: [
        { label: "A안", description: "빠름" },
        { label: "B안", description: "안전함" },
      ],
    },
    {
      question: "어떤 기능을 켤까요?",
      header: "기능",
      multiSelect: true,
      options: [
        { label: "로그", description: "기록" },
        { label: "알림", description: "통지" },
      ],
    },
  ];
  const answerPromptCount = (written: string): number => written.split("답 › ").length - 1;

  it("질문을 차례로 보이고 번호·직접 입력 답을 질문 문장별로 돌려준다", async () => {
    const { input, state, ui } = createTestUi();

    const answers = ui.asker({ questions });
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(1));
    expect(state.written).toContain("[1/2 방식] 어떤 방식으로 할까요?\n  1. A안 — 빠름\n  2. B안 — 안전함");
    input.write("2\n");
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(2));
    expect(state.written).toContain("[2/2 기능] 어떤 기능을 켤까요?");
    input.write("1,2\n");

    await expect(answers).resolves.toEqual({ "어떤 방식으로 할까요?": "B안", "어떤 기능을 켤까요?": "로그, 알림" });
  });

  it("빈 답이면 다시 묻는다", async () => {
    const { input, state, ui } = createTestUi();

    const answers = ui.asker({ questions: [questions[0]!] });
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(1));
    input.write("\n");
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(2));
    input.write("직접 쓴 답\n");

    await expect(answers).resolves.toEqual({ "어떤 방식으로 할까요?": "직접 쓴 답" });
  });

  it("SDK가 취소하면 undefined", async () => {
    const { state, ui } = createTestUi();
    const controller = new AbortController();

    const answers = ui.asker({ questions, signal: controller.signal });
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(1));
    controller.abort();

    await expect(answers).resolves.toBeUndefined();
  });

  it("권한 질문과 겹치면 권한 질문이 끝난 뒤 묻는다", async () => {
    const { input, state, ui, questionCount } = createTestUi();

    const decision = ui.prompter({ toolName: "Bash", summary: "ls" });
    const answers = ui.asker({ questions: [questions[0]!] });
    await vi.waitFor(() => expect(questionCount()).toBe(1));
    expect(answerPromptCount(state.written)).toBe(0);
    input.write("y\n");
    await expect(decision).resolves.toBe("allow");
    await vi.waitFor(() => expect(answerPromptCount(state.written)).toBe(1));
    input.write("1\n");

    await expect(answers).resolves.toEqual({ "어떤 방식으로 할까요?": "A안" });
  });
});

describe("MultilineBuffer", () => {
  it("줄 끝이 \\이면 모으고, 다음 줄에서 \\n으로 이어 돌려준다", () => {
    const buffer = new MultilineBuffer();
    expect(buffer.push("a\\")).toBeUndefined();
    expect(buffer.isCollecting).toBe(true);
    expect(buffer.push("b")).toBe("a\nb");
    expect(buffer.isCollecting).toBe(false);
  });

  it("\\ 없는 줄은 그대로 돌려준다", () => {
    expect(new MultilineBuffer().push("x")).toBe("x");
  });

  it("reset 후에는 모으는 중이 아니고 이전 줄을 버린다", () => {
    const buffer = new MultilineBuffer();
    buffer.push("a\\");
    buffer.reset();
    expect(buffer.isCollecting).toBe(false);
    expect(buffer.push("c")).toBe("c");
  });
});

describe("formatStatusLine", () => {
  it("잔액을 모르면 잔액 부분만 뺀다", () => {
    const text = stripVTControlCharacters(formatStatusLine({ model: "m", sessionCostUsd: 0.0123 }));
    expect(text).toBe("m · 세션 $0.0123");
  });

  it("모델 · 세션 비용 · 크레딧 잔여 추정", () => {
    const text = formatStatusLine({ model: "m", sessionCostUsd: 0.0123, remainingCreditUsd: 99.5 });
    expect(text).toContain("m · 세션 $0.0123 · 크레딧 잔여 추정 $99.50");
  });

  it("bypass 모드만 빨강으로 칠한다", () => {
    const original = process.env.FORCE_COLOR;
    process.env.FORCE_COLOR = "1";
    try {
      const red = formatStatusLine({ model: "m", permissionMode: "bypass", sessionCostUsd: 0 });
      const plan = formatStatusLine({ model: "m", permissionMode: "plan", sessionCostUsd: 0 });

      expect(red).toContain(styleText("red", "bypass"));
      expect(red).not.toBe(stripVTControlCharacters(red));
      expect(plan).not.toContain(styleText("red", "plan"));
      expect(stripVTControlCharacters(red)).toBe("m · bypass · 세션 $0.0000");
    } finally {
      if (original === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = original;
    }
  });

  it("권한 모드가 있으면 모델 다음에 표시한다", () => {
    const text = formatStatusLine({ model: "m", permissionMode: "plan", sessionCostUsd: 0.0123, remainingCreditUsd: 99.5 });
    expect(stripVTControlCharacters(text)).toBe("m · plan · 세션 $0.0123 · 크레딧 잔여 추정 $99.50");
  });

  it("권한 모드가 없으면 그 자리를 생략한다", () => {
    const text = formatStatusLine({ model: "m", sessionCostUsd: 0.0123, remainingCreditUsd: 99.5 });
    expect(stripVTControlCharacters(text)).toBe("m · 세션 $0.0123 · 크레딧 잔여 추정 $99.50");
  });

  it("모델이 없으면 '기본 모델'", () => {
    expect(formatStatusLine({ sessionCostUsd: 0, remainingCreditUsd: 0 })).toContain("기본 모델 · 세션 $0.0000");
  });
});

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), "claud3-ui-"));
}

/** 기록 파일의 입력들(JSON 줄을 풀어서). */
function readLines(path: string): string[] {
  try {
    return loadHistory(path);
  } catch {
    return [];
  }
}

describe("createPlainUi 입력 기록", () => {
  it("기록 파일을 읽어 시작하고, 새 입력을 첫 줄에 저장한다", async () => {
    const historyFile = join(createTempDir(), "history");
    writeFileSync(historyFile, "old2\nold1\n");
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    createPlainUi({ input, output, terminal: true, historyFile });

    input.write("new\r");

    await vi.waitFor(() => expect(readLines(historyFile)).toEqual(["new", "old2", "old1"]));
  });

  it("권한 질문의 답은 기록에 남기지 않는다", async () => {
    const historyFile = join(createTempDir(), "history");
    writeFileSync(historyFile, "old\n");
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString();
    });
    const ui = createPlainUi({ input, output, terminal: true, historyFile });

    const decision = ui.prompter({ toolName: "Bash", summary: "ls" });
    await vi.waitFor(() => expect(written).toContain("허용할까요?"));
    input.write("y\r");
    await expect(decision).resolves.toBe("allow");
    input.write("real\r");

    await vi.waitFor(() => expect(readLines(historyFile)).toEqual(["real", "old"]));
  });

  it.skipIf(process.platform === "win32")("기록 파일 권한을 0600으로 저장한다", async () => {
    const dir = createTempDir();
    const newFile = join(dir, "new-history");
    const existingFile = join(dir, "existing-history");
    writeFileSync(existingFile, "old\n");
    chmodSync(existingFile, 0o644);

    for (const historyFile of [newFile, existingFile]) {
      const input = new PassThrough();
      createPlainUi({ input, output: new PassThrough(), terminal: true, historyFile });
      input.write("hello\r");
      await vi.waitFor(() => expect(readLines(historyFile)[0]).toBe("hello"));
      await vi.waitFor(() => expect(statSync(historyFile).mode & 0o777).toBe(0o600));
    }
  });

  it("기록 파일 디렉터리가 없으면 만든다", async () => {
    const historyFile = join(createTempDir(), "nested", "dir", "history");
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    createPlainUi({ input, output, terminal: true, historyFile });

    input.write("hello\r");

    await vi.waitFor(() => expect(readLines(historyFile)).toEqual(["hello"]));
  });

  it("쓰기에 실패하면 처음 한 번만 경고한다", async () => {
    const dir = createTempDir();
    const blocker = join(dir, "file");
    writeFileSync(blocker, "");
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString();
    });
    createPlainUi({ input, output, terminal: true, historyFile: join(blocker, "history") });

    input.write("a\r");
    await vi.waitFor(() => expect(written).toContain("입력 기록을 저장하지 못했습니다"));
    input.write("b\r");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(written.split("입력 기록을 저장하지 못했습니다").length - 1).toBe(1);
  });
});

class FakeSession {
  readonly sent: string[] = [];
  readonly listeners: ((event: HarnessEvent) => void)[] = [];
  isBusy = false;
  totalCostUsd = 0;
  currentModel: string | undefined = "claude-test";
  currentPermissionMode: PermissionMode = "default";
  readonly setPermissionMode = vi.fn(async (_mode: PermissionMode) => undefined);
  sessionId = "s1";
  readonly interrupt = vi.fn(async () => undefined);
  readonly close = vi.fn(async () => {
    this.emit({ type: "session_closed", sessionId: this.sessionId, totalCostUsd: this.totalCostUsd, resumable: true });
  });
  readonly setModel = vi.fn(async () => undefined);
  readonly listModels = vi.fn(async () => []);
  readonly replace = vi.fn(async (_resume?: string) => true);
  hasRecord = true;
  requestedModel: string | undefined = undefined;

  onEvent(listener: (event: HarnessEvent) => void): void {
    this.listeners.push(listener);
  }

  readonly start = vi.fn(async (_resume?: string) => undefined);
  readonly compact = vi.fn(async (_instruction?: string) => undefined);

  send(text: string): void {
    this.sent.push(text);
  }

  emit(event: HarnessEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  asSession(): HarnessSession {
    return this as unknown as HarnessSession;
  }
}

const SNAPSHOT: UsageSnapshot = { startingCreditUsd: 100, spentUsd: 0.5 };

interface RunUiOverrides {
  resume?: string;
  migration?: CommandContext["migration"];
  notices?: UiRunOptions["notices"];
  usageAfterTurn?: UiRunOptions["usageAfterTurn"];
  readUsage?: CommandContext["readUsage"];
  listSessions?: CommandContext["listSessions"];
  startupCommand?: string;
  readWorkspace?: UiRunOptions["readWorkspace"];
  beforeStart?: UiRunOptions["beforeStart"];
}

function createRunUi(overrides: RunUiOverrides = {}, terminal = false) {
  const input = new PassThrough();
  const output = new PassThrough();
  const state = { written: "" };
  output.on("data", (chunk: Buffer) => {
    state.written += chunk.toString();
  });
  const session = new FakeSession();
  const commandContext: UiRunOptions["commandContext"] = {
    session: session.asSession(),
    readUsage: overrides.readUsage ?? (async () => SNAPSHOT),
    ...(overrides.listSessions === undefined ? {} : { listSessions: overrides.listSessions }),
    ...(overrides.migration === undefined ? {} : { migration: overrides.migration }),
  };
  const usageAfterTurn = overrides.usageAfterTurn ?? vi.fn(async () => SNAPSHOT);
  const ui = createPlainUi({ input, output, terminal });
  const running = ui.run(session.asSession(), {
    commandContext,
    usageAfterTurn,
    ...(overrides.startupCommand === undefined ? {} : { startupCommand: overrides.startupCommand }),
    ...(overrides.readWorkspace === undefined ? {} : { readWorkspace: overrides.readWorkspace }),
    ...(overrides.resume === undefined ? {} : { resume: overrides.resume }),
    ...(overrides.notices === undefined ? {} : { notices: overrides.notices }),
    ...(overrides.beforeStart === undefined ? {} : { beforeStart: overrides.beforeStart }),
  });
  const plain = (): string => stripVTControlCharacters(state.written);
  return { input, output, state, plain, session, usageAfterTurn, running, ui };
}

describe("createPlainUi 세션 고르기", () => {
  const RECENT_ID = "123e4567-e89b-12d3-a456-426614174000";
  const now = Date.now();
  const listSessions = async () => [
    { sessionId: RECENT_ID, title: "최근 작업", lastModified: now - 3 * 60_000 },
    { sessionId: "223e4567-e89b-12d3-a456-426614174000", title: "예전 작업", lastModified: now - 2 * 86_400_000 },
  ];
  const pickPromptCount = (text: string): number => text.split("번호 › ").length - 1;

  it("/resume은 최신순 목록을 제목·시간과 함께 보이고, 고른 번호의 세션으로 이동한다", async () => {
    const { input, plain, session } = createRunUi({ listSessions });

    input.write("/resume\n");
    await vi.waitFor(() => expect(pickPromptCount(plain())).toBe(1));
    expect(plain()).toMatch(/1\. 최근 작업 · \d+\/\d{2} \d{2}:\d{2} · 3분 전/);
    expect(plain()).toMatch(/2\. 예전 작업 · .* · 2일 전/);
    input.write("1\n");

    await vi.waitFor(() => expect(session.replace).toHaveBeenCalledWith(RECENT_ID));
  });

  it("빈 답이면 취소하고, 범위 밖 번호는 다시 묻는다", async () => {
    const { input, plain, session } = createRunUi({ listSessions });

    input.write("/resume\n");
    await vi.waitFor(() => expect(pickPromptCount(plain())).toBe(1));
    input.write("9\n");
    await vi.waitFor(() => expect(pickPromptCount(plain())).toBe(2));
    input.write("\n");

    await vi.waitFor(() => expect(plain()).toContain("세션 선택을 취소했습니다"));
    expect(session.replace).not.toHaveBeenCalled();
  });

  it("startupCommand가 있으면 시작하자마자 실행한다", async () => {
    const { input, plain, session } = createRunUi({ listSessions, startupCommand: "/resume" });

    await vi.waitFor(() => expect(pickPromptCount(plain())).toBe(1));
    input.write("2\n");

    await vi.waitFor(() => expect(session.replace).toHaveBeenCalledWith("223e4567-e89b-12d3-a456-426614174000"));
  });
});

describe("createPlainUi 시작 질문(beforeStart)", () => {
  it("beforeStart가 묻는 동안 프롬프트를 띄우지 않고, 끝난 뒤 세션을 시작하고 시작 명령을 낸다", async () => {
    const listSessions = async () => [{ sessionId: "123e4567-e89b-12d3-a456-426614174000", title: "작업", lastModified: Date.now() }];
    const answers: (string | undefined)[] = [];
    const { input, plain, session } = createRunUi({
      listSessions,
      startupCommand: "/resume",
      beforeStart: async ({ ask, print }) => {
        print("시작 안내");
        const result = await ask({
          questions: [{ question: "신뢰할까요?", header: "프로젝트", options: [{ label: "신뢰", description: "" }, { label: "신뢰하지 않음", description: "" }], multiSelect: false }],
        });
        answers.push(result?.["신뢰할까요?"]);
      },
    });

    await vi.waitFor(() => expect(plain()).toContain("신뢰할까요?"));
    expect(plain()).toContain("시작 안내");
    expect(session.start).not.toHaveBeenCalled();
    expect(plain()).not.toContain("이어서 열 세션");
    expect(plain()).not.toMatch(/^> /m);
    input.write("1\n");

    await vi.waitFor(() => expect(session.start).toHaveBeenCalled());
    expect(answers).toEqual(["신뢰"]);
    await vi.waitFor(() => expect(plain()).toContain("이어서 열 세션"));
  });

  it("시작 질문 중 SIGINT는 시작 흐름을 취소하고 프롬프트를 띄우지 않는다", async () => {
    let seenSignal: AbortSignal | undefined;
    const { input, plain, session } = createRunUi(
      {
        beforeStart: ({ signal }) =>
          new Promise<void>((resolve) => {
            seenSignal = signal;
            signal.addEventListener("abort", () => resolve(), { once: true });
          }),
      },
      true,
    );
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    input.write("\u0003");
    await vi.waitFor(() => expect(seenSignal?.aborted).toBe(true));
    await vi.waitFor(() => expect(session.start).toHaveBeenCalled());
    expect(session.close).not.toHaveBeenCalled();
  });

  it("시작 중 SIGINT 뒤에도 끝나지 않으면 프롬프트 없이 두 번 규칙으로 종료한다", async () => {
    const { input, plain, session } = createRunUi({ beforeStart: () => new Promise<void>(() => undefined) }, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write("\u0003");
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.write("\u0003");
    await vi.waitFor(() => expect(plain()).toContain("한 번 더 누르면 종료합니다"));
    expect(plain()).not.toMatch(/> $/);
    input.write("\u0003");
    await vi.waitFor(() => expect(session.close).toHaveBeenCalled());
  });

  it("시작 중 모아 둔 줄은 시작 명령의 질문(/resume 고르기)이 먼저 받고, 남은 줄만 대화로 보낸다", async () => {
    const SECOND = "223e4567-e89b-12d3-a456-426614174000";
    const listSessions = async () => [
      { sessionId: "123e4567-e89b-12d3-a456-426614174000", title: "최근", lastModified: Date.now() },
      { sessionId: SECOND, title: "예전", lastModified: Date.now() - 60_000 },
    ];
    let finish: () => void = () => undefined;
    const { input, session } = createRunUi({
      listSessions,
      startupCommand: "/resume",
      beforeStart: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    input.write("2\n안녕\n");
    await new Promise((resolve) => setTimeout(resolve, 30));
    finish();
    await vi.waitFor(() => expect(session.replace).toHaveBeenCalledWith(SECOND));
    await vi.waitFor(() => expect(session.sent).toEqual(["안녕"]));
  });

  it("모아 둔 줄은 이미 abort된 질문의 답으로 쓰지 않고 남겨 둔다", async () => {
    let finish: () => void = () => undefined;
    const answers: unknown[] = [];
    const controller = new AbortController();
    const { input, output, session } = createRunUi({
      beforeStart: async ({ ask }) => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        answers.push(
          await ask({
            questions: [{ question: "고를까요?", header: "시작", options: [{ label: "예", description: "" }], multiSelect: false }],
            signal: controller.signal,
          }),
        );
      },
    });
    // 첫 모아 둔 줄(빈 줄)은 답이 아니라 다시 묻는데, 그 빈 답이 출력되는 순간 질문이 abort된다
    output.on("data", (chunk: Buffer) => {
      if (/› \n$/.test(stripVTControlCharacters(chunk.toString()))) controller.abort();
    });
    input.write("\n안녕\n");
    await new Promise((resolve) => setTimeout(resolve, 30));
    finish();
    await vi.waitFor(() => expect(answers).toEqual([undefined]));
    await vi.waitFor(() => expect(session.sent).toEqual(["안녕"]));
  });

  it("beforeStart 동안 들어온 줄은 모았다가 끝난 뒤 보낸다", async () => {
    let finish: () => void = () => undefined;
    const { input, plain, session } = createRunUi({
      beforeStart: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });

    input.write("안녕\n");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(session.sent).toEqual([]);
    expect(plain()).not.toContain("> ");
    finish();
    await vi.waitFor(() => expect(session.sent).toEqual(["안녕"]));
    expect(session.start).toHaveBeenCalled();
  });
});

describe("createPlainUi 상태 줄 위치", () => {
  it("턴이 끝날 때 상태 줄 앞에 디렉터리와 브랜치를 보인다", async () => {
    const { plain, session } = createRunUi({ readWorkspace: async () => ({ directory: "~/repo", branch: "main" }) });

    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.01, totalCostUsd: 0.01, isError: false });

    await vi.waitFor(() => expect(plain()).toMatch(/~\/repo \(main\) · claude-test/));
  });

  it("위치를 읽지 못하면 기존 상태 줄만 보인다", async () => {
    const { plain, session } = createRunUi({
      readWorkspace: async () => {
        throw new Error("git 없음");
      },
    });

    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.01, totalCostUsd: 0.01, isError: false });

    await vi.waitFor(() => expect(plain()).toContain("claude-test · default · 세션"));
    expect(plain()).not.toContain("git 없음");
  });
});

describe("createPlainUi token_usage", () => {
  it("응답 조각 사이의 token_usage는 마크다운 줄을 끊지 않는다", async () => {
    const { plain, session } = createRunUi();

    session.emit({ type: "text_delta", text: "**굵" });
    session.emit({ type: "token_usage", input: 10, cacheRead: 0, cacheWrite: 0, output: 1 });
    session.emit({ type: "text_delta", text: "게**\n" });

    await vi.waitFor(() => expect(plain()).toContain("굵게\n"));
    expect(plain()).not.toContain("**");
  });
});

describe("createPlainUi run", () => {
  it("\\로 끝나는 줄은 '… ' 프롬프트로 이어 받고, 합친 입력을 보낸다", async () => {
    const { input, plain, session } = createRunUi();

    input.write("a\\\n");
    await vi.waitFor(() => expect(plain()).toContain("… "));
    expect(session.sent).toEqual([]);
    input.write("b\n");

    await vi.waitFor(() => expect(session.sent).toEqual(["a\nb"]));
  });

  it("내장 명령은 Claude에게 보내지 않고 실행한다", async () => {
    const { input, plain, session } = createRunUi();

    input.write("/help\n");

    await vi.waitFor(() => expect(plain()).toContain(HELP_TEXT));
    expect(session.sent).toEqual([]);
  });

  it("명령이 실패하면 '오류: <message>'를 출력한다", async () => {
    const { input, plain } = createRunUi({
      readUsage: async () => {
        throw new Error("읽기 실패");
      },
    });

    input.write("/cost\n");

    await vi.waitFor(() => expect(plain()).toContain("오류: 읽기 실패"));
  });

  it("turn_result 뒤에 usageAfterTurn 스냅숏으로 상태 줄을 출력한다", async () => {
    const usageAfterTurn = vi.fn(async () => SNAPSHOT);
    const { plain, session } = createRunUi({ usageAfterTurn });
    session.totalCostUsd = 0.0123;

    session.emit({ type: "text_delta", text: "**굵게** 끝" });
    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.0123, totalCostUsd: 0.0123, isError: false });

    const statusLine = "claude-test · default · 세션 $0.0123 · 크레딧 잔여 추정 $99.50";
    await vi.waitFor(() => expect(plain()).toContain(statusLine));
    expect(usageAfterTurn).toHaveBeenCalledTimes(1);
    const text = plain();
    expect(text).toContain("굵게 끝");
    expect(text).not.toContain("**");
    expect(text.indexOf("굵게 끝")).toBeLessThan(text.indexOf("누적 $0.0123"));
    expect(text.indexOf("누적 $0.0123")).toBeLessThan(text.indexOf(statusLine));
  });

  it("turn_result 뒤의 이벤트는 상태 줄 다음에 출력한다", async () => {
    let finishRecord: (snapshot: UsageSnapshot) => void = () => undefined;
    const usageAfterTurn = vi.fn(
      () =>
        new Promise<UsageSnapshot>((resolve) => {
          finishRecord = resolve;
        }),
    );
    const { plain, session } = createRunUi({ usageAfterTurn });

    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.01, totalCostUsd: 0.01, isError: false });
    session.emit({ type: "error", message: "다음 오류" });
    await vi.waitFor(() => expect(usageAfterTurn).toHaveBeenCalled());
    expect(plain()).not.toContain("다음 오류");
    finishRecord(SNAPSHOT);

    await vi.waitFor(() => expect(plain()).toContain("다음 오류"));
    expect(plain().indexOf("크레딧 잔여 추정")).toBeLessThan(plain().indexOf("다음 오류"));
  });

  it("사용량 기록이 실패하면 오류 한 줄을 출력하고 상태 줄은 생략한다", async () => {
    const usageAfterTurn = vi.fn(async (): Promise<UsageSnapshot> => {
      throw new Error("디스크 가득");
    });
    const { plain, session } = createRunUi({ usageAfterTurn });

    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0.01, totalCostUsd: 0.01, isError: false });

    await vi.waitFor(() => expect(plain()).toContain("디스크 가득"));
    expect(plain()).not.toContain("크레딧 잔여 추정");
  });

  it("run은 실행 옵션의 resume으로 세션을 시작한다", async () => {
    const { session } = createRunUi({ resume: "abc" });
    expect(session.start).toHaveBeenCalledWith("abc");
  });

  it("--resume id는 옮기기가 진행 중이면 옮기는 중 줄을 보이고 끝난 뒤 시작한다", async () => {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { plain, session } = createRunUi({ resume: "abc", migration: { inProgress: () => true, done } });
    await vi.waitFor(() => expect(plain()).toContain("이전 대화를 옮기는 중이에요"));
    expect(session.start).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(session.start).toHaveBeenCalledWith("abc"));
  });

  it("알림 채널로 온 줄을 출력한다", async () => {
    const channel = createNoticeChannel();
    const { plain } = createRunUi({ notices: channel });
    channel.publish("이전 대화 2개를 옮기지 못했어요");
    await vi.waitFor(() => expect(plain()).toContain("이전 대화 2개를 옮기지 못했어요"));
  });

  it("parentAgentId가 있는 서브에이전트와 그 도구는 부모 묶음 아래로 한 단계씩 더 들여쓴다", async () => {
    const { plain, session } = createRunUi();
    session.emit({ type: "agent_start", agentId: "a1", description: "찾기", agentType: "Explore" });
    session.emit({ type: "tool_start", toolUseId: "t1", name: "Read", summary: "a.ts", input: {}, agentId: "a1" });
    session.emit({ type: "agent_start", agentId: "a2", description: "더 찾기", agentType: "Explore", parentAgentId: "a1" });
    session.emit({ type: "tool_start", toolUseId: "t2", name: "Grep", summary: "foo", input: {}, agentId: "a2" });

    await vi.waitFor(() => expect(plain()).toContain("Grep(foo)"));
    expect(plain()).toContain("⏺ Explore(찾기)\n  ⎿ [찾기] Read(a.ts)\n  ⏺ Explore(더 찾기)\n    ⎿ [더 찾기] Grep(foo)\n");
  });

  it("병렬 서브에이전트의 도구 줄과 오류 줄은 묶음 설명으로 구분하고 묶음 깊이를 따른다", async () => {
    const { plain, session } = createRunUi();
    session.emit({ type: "agent_start", agentId: "a1", description: "찾기", agentType: "Explore" });
    session.emit({ type: "agent_start", agentId: "a2", description: "고치기", agentType: "general" });
    session.emit({ type: "tool_start", toolUseId: "t1", name: "Read", summary: "a.ts", input: {}, agentId: "a1" });
    session.emit({ type: "tool_end", toolUseId: "t2", isError: true, summary: "실패함", agentId: "a2" });
    session.emit({ type: "agent_end", agentId: "a2", isError: true });

    await vi.waitFor(() => expect(plain()).toContain(AGENT_FAILED_TEXT));
    expect(plain()).toContain(`  ⎿ [찾기] Read(a.ts)\n  ⎿ [고치기] 실패함\n  ⎿ [고치기] ${AGENT_FAILED_TEXT}\n`);
  });

  it("이벤트 렌더링이 던져도 오류 한 줄을 출력하고 다음 이벤트를 계속 처리한다", async () => {
    const { plain, session } = createRunUi();
    const broken = {
      type: "error",
      get message(): string {
        throw new Error("렌더 실패");
      },
    } as HarnessEvent;

    session.emit(broken);
    session.emit({ type: "error", message: "다음 오류" });

    await vi.waitFor(() => expect(plain()).toContain("다음 오류"));
    expect(plain()).toContain("오류: 렌더 실패");
  });

  it("여러 줄 입력 중 Ctrl+C는 모은 줄을 버리고 종료 확인을 하지 않는다", async () => {
    const { input, plain, session } = createRunUi({}, true);

    input.write("a\\\r");
    await vi.waitFor(() => expect(plain()).toContain("… "));
    input.write("\x03");
    input.write("b\r");

    await vi.waitFor(() => expect(session.sent).toEqual(["b"]));
    expect(plain()).not.toContain("한 번 더 누르면 종료합니다");
    expect(session.close).not.toHaveBeenCalled();
  });

  it("session_closed가 오면 run이 끝난다", async () => {
    const { session, running } = createRunUi();

    await session.close();

    await expect(running).resolves.toBeUndefined();
  });
});

describe("createPlainUi 권한 모드", () => {
  it("Shift+Tab은 다음 권한 모드로 바꾸고 입력 줄에 문자를 남기지 않는다", async () => {
    const { input, session } = createRunUi({}, true);
    session.currentPermissionMode = "acceptEdits";

    input.write("\x1b[Z");
    await vi.waitFor(() => expect(session.setPermissionMode).toHaveBeenCalledTimes(1));
    expect(session.setPermissionMode).toHaveBeenCalledWith("plan");
    input.write("abc\r");

    await vi.waitFor(() => expect(session.sent).toEqual(["abc"]));
  });

  it("권한 질문이 열린 동안 Shift+Tab은 모드를 바꾸지 않는다", async () => {
    const { input, plain, session, ui } = createRunUi({}, true);

    const decision = ui.prompter({ toolName: "Bash", summary: "ls" });
    await vi.waitFor(() => expect(plain()).toContain("허용할까요?"));
    input.write("\x1b[Z");
    input.write("y\r");

    await expect(decision).resolves.toBe("allow");
    expect(session.setPermissionMode).not.toHaveBeenCalled();
  });

  it("모드 변경이 reject되면 오류 한 줄을 출력하고 계속한다", async () => {
    const { input, plain, session } = createRunUi({}, true);
    session.setPermissionMode.mockRejectedValueOnce(new Error("세션이 종료되었습니다"));

    input.write("\x1b[Z");
    await vi.waitFor(() => expect(plain()).toContain("오류: 세션이 종료되었습니다"));
    input.write("abc\r");

    await vi.waitFor(() => expect(session.sent).toEqual(["abc"]));
  });

  it("대기 중 Shift+Tab 뒤에 프롬프트와 입력 중이던 글자를 다시 그린다", async () => {
    const { input, plain, session } = createRunUi({}, true);
    session.setPermissionMode.mockImplementation(async (mode: PermissionMode) => {
      session.currentPermissionMode = mode;
      session.emit({ type: "permission_mode", mode });
    });

    input.write("ab");
    input.write("\x1b[Z");

    await vi.waitFor(() => expect(plain()).toContain("권한 모드:"));
    await vi.waitFor(() => expect(plain().slice(plain().indexOf("권한 모드:"))).toContain("> ab"));
  });

  it("여러 줄 입력 중 Shift+Tab 뒤에는 '… ' 프롬프트를 다시 그린다", async () => {
    const { input, plain, session } = createRunUi({}, true);
    session.setPermissionMode.mockImplementation(async (mode: PermissionMode) => {
      session.emit({ type: "permission_mode", mode });
    });

    input.write("a\\\r");
    await vi.waitFor(() => expect(plain()).toContain("… "));
    input.write("cd");
    input.write("\x1b[Z");

    await vi.waitFor(() => expect(plain().slice(plain().indexOf("권한 모드:"))).toContain("… cd"));
  });

  it("턴 실행 중 Shift+Tab은 프롬프트를 다시 그리지 않는다", async () => {
    const { input, plain, session } = createRunUi({}, true);
    session.isBusy = true;
    session.setPermissionMode.mockImplementation(async (mode: PermissionMode) => {
      session.emit({ type: "permission_mode", mode });
    });

    input.write("\x1b[Z");

    await vi.waitFor(() => expect(plain()).toContain("권한 모드:"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(plain().slice(plain().indexOf("권한 모드:"))).not.toContain("> ");
  });

  it("대기 중 모드 변경이 reject되면 오류 줄 뒤에 프롬프트와 입력을 다시 그린다", async () => {
    const { input, plain, session } = createRunUi({}, true);
    session.setPermissionMode.mockRejectedValueOnce(new Error("세션이 종료되었습니다"));

    input.write("ab");
    input.write("\x1b[Z");

    await vi.waitFor(() => expect(plain()).toContain("오류: 세션이 종료되었습니다"));
    await vi.waitFor(() => expect(plain().slice(plain().indexOf("오류: 세션이"))).toContain("> ab"));
    expect(plain()).toContain("\n오류: 세션이 종료되었습니다\n");
  });

  it("turn_result 뒤 상태 줄에 현재 권한 모드를 표시한다", async () => {
    const { plain, session } = createRunUi();
    session.currentPermissionMode = "plan";

    session.emit({ type: "turn_result", usage: ZERO_USAGE, model: "opus", costUsd: 0, totalCostUsd: 0, isError: false });

    await vi.waitFor(() => expect(plain()).toContain("claude-test · plan · 세션 $0.0000"));
  });
});

const PLAN_QUESTION = "계획을 승인할까요? [y]승인 [e]승인+편집 자동 허용 [n]계속 계획 › ";

describe("createPlainUi 계획 질문", () => {
  it("계획 본문을 질문보다 먼저 보이고, 잘못된 답은 다시 묻고 e는 allowAcceptEdits", async () => {
    const { input, state, ui } = createTestUi();
    const plain = (): string => stripVTControlCharacters(state.written);

    const decision = ui.prompter({ toolName: "ExitPlanMode", summary: "…", plan: { text: "# 계획\n- 하나" } });
    await vi.waitFor(() => expect(plain()).toContain(PLAN_QUESTION));
    const text = plain();
    expect(text).toContain("계획");
    expect(text).toContain("• 하나");
    expect(text.indexOf("• 하나")).toBeLessThan(text.indexOf(PLAN_QUESTION));
    expect(text).not.toContain("허용할까요?");

    input.write("a\n");
    await vi.waitFor(() => expect(plain().split("계획을 승인할까요?").length - 1).toBe(2));
    input.write("e\n");

    await expect(decision).resolves.toBe("allowAcceptEdits");
    expect(plain().split("• 하나").length - 1).toBe(1);
  });

  it("본문 없이 경로만 있으면 '계획 파일: <경로>'를 보인다", async () => {
    const { input, state, ui } = createTestUi();
    const plain = (): string => stripVTControlCharacters(state.written);

    const decision = ui.prompter({ toolName: "ExitPlanMode", summary: "요약", plan: { filePath: "/p/plan.md" } });
    await vi.waitFor(() => expect(plain()).toContain(PLAN_QUESTION));
    expect(plain()).toContain("계획 파일: /p/plan.md");
    expect(plain()).not.toContain("ExitPlanMode(요약)");
    input.write("y\n");

    await expect(decision).resolves.toBe("allow");
  });

  it("공백만 있는 본문은 없는 것으로 보고 경로를 보인다", async () => {
    const { input, state, ui } = createTestUi();
    const plain = (): string => stripVTControlCharacters(state.written);

    const decision = ui.prompter({
      toolName: "ExitPlanMode",
      summary: "요약",
      plan: { text: "  \n ", filePath: "/p/plan.md" },
    });
    await vi.waitFor(() => expect(plain()).toContain(PLAN_QUESTION));
    expect(plain()).toContain("계획 파일: /p/plan.md");
    input.write("y\n");

    await expect(decision).resolves.toBe("allow");
  });

  it("본문과 경로가 모두 없으면 기존 요약 줄만 보인다", async () => {
    const { input, state, ui } = createTestUi();
    const plain = (): string => stripVTControlCharacters(state.written);

    const decision = ui.prompter({ toolName: "ExitPlanMode", summary: "요약", plan: {} });
    await vi.waitFor(() => expect(plain()).toContain(PLAN_QUESTION));
    expect(plain()).toContain("ExitPlanMode(요약)");
    expect(plain()).not.toContain("계획 파일:");
    input.write("n\n");

    await expect(decision).resolves.toBe("deny");
  });

  it("닫히지 않은 코드 블록과 긴 계획도 모두 보이고 질문 줄에 색이 새지 않는다", async () => {
    vi.stubEnv("FORCE_COLOR", "1");
    try {
      const { input, state, ui } = createTestUi();
      const planLines = Array.from({ length: 300 }, (_, index) => `줄 ${index + 1}`);
      const text = ["```", "code", ...planLines].join("\n");

      const decision = ui.prompter({ toolName: "ExitPlanMode", summary: "…", plan: { text } });
      await vi.waitFor(() => expect(state.written).toContain(PLAN_QUESTION));
      const written = state.written;
      expect(written).toContain("\u001b[36m");
      const questionLine = written.slice(written.lastIndexOf("\n") + 1);
      expect(questionLine).toContain(PLAN_QUESTION);
      expect(questionLine).not.toContain("\u001b[36m");
      const shown = stripVTControlCharacters(written);
      for (const line of planLines) {
        expect(shown).toContain(`${line}\n`);
      }
      input.write("y\n");

      await expect(decision).resolves.toBe("allow");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("formatEvent compact", () => {
  it("compact_start는 압축 중 한 줄", () => {
    expect(stripVTControlCharacters(formatEvent({ type: "compact_start" }))).toBe("\n대화 압축 중…\n");
  });

  it("자동 압축은 '자동', 압축 후 토큰이 없으면 압축 전만 보인다", () => {
    expect(stripVTControlCharacters(formatEvent({ type: "compact_done", trigger: "auto", preTokens: 190_000 }))).toBe(
      "대화를 압축했습니다 (자동 · 압축 전 190k 토큰)\n",
    );
  });

  it("수동 압축은 전·후 토큰을 보인다", () => {
    expect(
      stripVTControlCharacters(formatEvent({ type: "compact_done", trigger: "manual", preTokens: 900, postTokens: 120 })),
    ).toBe("대화를 압축했습니다 (수동 · 900 → 120 토큰)\n");
  });

  it("compact_failed는 오류 줄", () => {
    const text = formatEvent({ type: "compact_failed", message: "too few messages" });
    expect(stripVTControlCharacters(text)).toBe("대화 압축 실패: too few messages\n");
  });
});
