import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookInput, HookPoint } from "../src/harness/hooks.js";
import type { HookCommandSpec } from "../src/harness/store/types.js";
import {
  buildHookEnv,
  createUserHookHandlers,
  type ResolvedHookGroup,
  type UserHookHandlers,
  type UserHookSet,
} from "../src/harness/userHooks/handlers.js";
import { runHookCommand } from "../src/harness/userHooks/spawn.js";

let dir: string;
/** 테스트가 만든 처리기. afterEach에서 close로 남은 훅 프로세스를 정리한다 */
let created: UserHookHandlers[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "user-hooks-"));
  created = [];
});

afterEach(async () => {
  await Promise.all(created.map((handlers) => handlers.close()));
  rmSync(dir, { recursive: true, force: true });
});

/** 조건이 참이 될 때까지 짧은 간격으로 확인한다 */
async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("기다리는 조건이 시간 안에 참이 되지 않았습니다");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** 파일에 적힌 pid의 프로세스가 살아 있는지 */
function alive(pidFile: string): boolean {
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 임시 폴더에 실행 가능한 셸 스크립트를 쓰고 경로를 돌려준다 */
function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function command(path: string, extra: Partial<HookCommandSpec> = {}): HookCommandSpec {
  return { type: "command", command: path, ...extra };
}

const signal = new AbortController().signal;
const runOpts = () => ({ cwd: dir, env: { ...process.env }, timeoutMs: 5000, signal });

const common = { sessionId: "s1", cwd: "", permissionMode: "default" as const };

function promptInput(): HookInput {
  return { ...common, cwd: dir, point: "UserPromptSubmit", prompt: "안녕", source: "human" };
}

function toolInput(toolName: string): HookInput {
  return { ...common, cwd: dir, point: "PreToolUse", toolName, toolInput: {}, toolUseId: "t1" };
}

function hookSet(groups: UserHookSet["groups"], env: UserHookSet["env"] = () => ({ ...process.env })): UserHookSet {
  return { groups, env };
}

function group(hooks: HookCommandSpec[], extra: Partial<ResolvedHookGroup> = {}): ResolvedHookGroup {
  return { hooks, origin: "app", ...extra };
}

function track(handlers: UserHookHandlers): UserHookHandlers {
  created.push(handlers);
  return handlers;
}

function handlersFor(set: UserHookSet, warnings: string[] = []): UserHookHandlers {
  return track(createUserHookHandlers(() => set, { onWarning: (message) => warnings.push(message) }));
}

async function runPoint(set: UserHookSet, input: HookInput, warnings: string[] = []) {
  const handler = handlersFor(set, warnings).handlers[input.point];
  if (!handler) throw new Error(`${input.point} 처리기 없음`);
  return handler.run(input, signal);
}

describe("runHookCommand", () => {
  it("stdin으로 받은 글을 스크립트가 읽고 cwd에서 실행합니다", async () => {
    const path = script("echo.sh", `cat > "${dir}/stdin.json"; pwd`);
    const result = await runHookCommand(command(path), '{"a":1}', runOpts());
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    // macOS의 tmpdir은 /var → /private/var 링크라 pwd는 실제 경로를 낸다
    expect(result.stdout.trim()).toBe(realpathSync(dir));
    expect(readFileSync(join(dir, "stdin.json"), "utf8")).toBe('{"a":1}');
  });

  it("종료 코드 2와 stderr를 돌려줍니다", async () => {
    const path = script("deny.sh", "echo 이유 >&2; exit 2");
    const result = await runHookCommand(command(path), "{}", runOpts());
    expect(result).toEqual({ exitCode: 2, stdout: "", stderr: "이유\n", timedOut: false });
  });

  it("시간을 넘기면 끝내고 timedOut을 돌려줍니다", async () => {
    const path = script("slow.sh", "sleep 5; echo 늦음");
    const started = Date.now();
    const result = await runHookCommand(command(path), "{}", { ...runOpts(), timeoutMs: 1000 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(3500);
  });

  it("abort되면 끝냅니다", async () => {
    const path = script("slow.sh", "sleep 5");
    const controller = new AbortController();
    const pending = runHookCommand(command(path), "{}", { ...runOpts(), signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    const result = await pending;
    expect(result.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("stdin을 읽지 않고 끝나는 스크립트에 큰 입력을 줘도 죽지 않습니다", async () => {
    const path = script("quick.sh", "exit 0");
    const result = await runHookCommand(command(path), "x".repeat(2_000_000), runOpts());
    expect(result.exitCode).toBe(0);
  });

  it("args가 있으면 셸 없이 인자를 그대로 넘깁니다", async () => {
    const path = script("args.sh", 'printf "%s|%s" "$1" "$2"');
    const result = await runHookCommand(command(path, { args: ["a b", "$HOME"] }), "{}", runOpts());
    expect(result.stdout).toBe("a b|$HOME");
  });

  it("SIGTERM을 무시하는 손자 프로세스도 1초 뒤 SIGKILL로 끝냅니다", async () => {
    const path = script("stubborn.sh", `(trap '' TERM; exec sleep 30) & echo $! > "${dir}/pid"; wait`);
    const result = await runHookCommand(command(path), "{}", { ...runOpts(), timeoutMs: 1000 });
    expect(result.timedOut).toBe(true);
    expect(existsSync(join(dir, "pid"))).toBe(true);
    await waitFor(() => !alive(join(dir, "pid")), 3000);
  });

  it("리더가 끝난 뒤 손자가 출력 파이프를 쥐고 있어도 1초 뒤 모은 출력으로 끝내고 그룹을 정리합니다", async () => {
    const path = script("background.sh", `sleep 30 & echo $! > "${dir}/pid"; echo 끝`);
    const started = Date.now();
    const result = await runHookCommand(command(path), "{}", runOpts());
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result).toEqual({ exitCode: 0, stdout: "끝\n", stderr: "", timedOut: false });
    await waitFor(() => !alive(join(dir, "pid")), 3000);
  });

  it("리더가 끝난 뒤 파이프 유예 중에 시간 제한이 지나도 시간 초과로 보지 않습니다 (R96)", async () => {
    const path = script("background.sh", `sleep 30 & echo $! > "${dir}/pid"; echo 끝`);
    // 셸 시작에 수백 ms가 걸리므로 리더가 끝난 뒤, 파이프 유예(1초)가 끝나기 전에 시간 제한이 오도록 900ms로 둔다
    const result = await runHookCommand(command(path), "{}", { ...runOpts(), timeoutMs: 900 });
    expect(result).toEqual({ exitCode: 0, stdout: "끝\n", stderr: "", timedOut: false });
    await waitFor(() => !alive(join(dir, "pid")), 3000);
  });

  it("실행 파일이 없으면 종료 코드 없이 오류를 stderr로 돌려줍니다", async () => {
    const result = await runHookCommand(command(join(dir, "없음"), { args: [] }), "{}", runOpts());
    expect(result.exitCode).toBeNull();
    expect(result.timedOut).toBe(false);
    expect(result.stderr).not.toBe("");
  });
});

describe("createUserHookHandlers", () => {
  it("12개 지점 모두에 처리기를 등록합니다", () => {
    const points: HookPoint[] = [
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
    expect(Object.keys(handlersFor(hookSet({})).handlers).sort()).toEqual([...points].sort());
  });

  it("훅에 stdin JSON을 넘깁니다", async () => {
    const path = script("stdin.sh", `cat > "${dir}/in.json"`);
    await runPoint(hookSet({ UserPromptSubmit: [group([command(path)])] }), promptInput());
    expect(JSON.parse(readFileSync(join(dir, "in.json"), "utf8"))).toMatchObject({
      session_id: "s1",
      hook_event_name: "UserPromptSubmit",
      prompt: "안녕",
      permission_mode: "default",
    });
  });

  it("종료 코드 2의 stderr로 PreToolUse를 막습니다", async () => {
    const path = script("deny.sh", "echo 금지 >&2; exit 2");
    const outcome = await runPoint(hookSet({ PreToolUse: [group([command(path)])] }), toolInput("Bash"));
    expect(outcome.block).toEqual({ reason: "금지" });
    expect(outcome.permissionDecision).toBe("deny");
  });

  it("시간을 넘긴 훅은 경고하고 결과를 버립니다", async () => {
    const path = script("slow.sh", "sleep 5; echo 늦음");
    const warnings: string[] = [];
    const outcome = await runPoint(
      hookSet({ UserPromptSubmit: [group([command(path, { timeout: 1 })])] }),
      promptInput(),
      warnings,
    );
    expect(outcome).toEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("시간 제한");
  });

  it("20만 자 출력은 10,000자로 잘립니다", async () => {
    const path = script("big.sh", "head -c 200000 /dev/zero | tr '\\0' a");
    const outcome = await runPoint(hookSet({ UserPromptSubmit: [group([command(path)])] }), promptInput());
    expect(outcome.additionalContext).toHaveLength(10_000);
  });

  it("matcher Bash|Edit는 도구 이름 전체와 맞춥니다", async () => {
    const path = script("ctx.sh", `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"맞음"}}'`);
    const set = hookSet({ PreToolUse: [group([command(path)], { matcher: "Bash|Edit" })] });
    expect((await runPoint(set, toolInput("Bash"))).additionalContext).toBe("맞음");
    expect((await runPoint(set, toolInput("Edit"))).additionalContext).toBe("맞음");
    expect(await runPoint(set, toolInput("Read"))).toEqual({});
    expect(await runPoint(set, toolInput("BashOutput"))).toEqual({});
  });

  it("matcher가 비었거나 *이면 모든 도구에 맞습니다", async () => {
    const path = script("ctx.sh", `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"맞음"}}'`);
    for (const matcher of [undefined, "", "*"]) {
      const set = hookSet({ PreToolUse: [group([command(path)], matcher === undefined ? {} : { matcher })] });
      expect((await runPoint(set, toolInput("Read"))).additionalContext).toBe("맞음");
    }
  });

  it("SessionStart는 source에 맞추고, Stop은 matcher를 보지 않습니다", async () => {
    const path = script("ctx.sh", "echo 맥락");
    const start = hookSet({ SessionStart: [group([command(path)], { matcher: "resume" })] });
    const startInput = (source: "startup" | "resume"): HookInput => ({ ...common, cwd: dir, point: "SessionStart", source });
    expect((await runPoint(start, startInput("resume"))).additionalContext).toBe("맥락");
    expect(await runPoint(start, startInput("startup"))).toEqual({});

    const marker = script("mark.sh", `touch "${dir}/stopped"`);
    const stop = hookSet({ Stop: [group([command(marker)], { matcher: "아무거나" })] });
    await runPoint(stop, { ...common, cwd: dir, point: "Stop", stopHookActive: false });
    expect(existsSync(join(dir, "stopped"))).toBe(true);
  });

  it("맞는 훅을 병렬로 실행하고 맥락을 등록 순서대로 이어 붙입니다", async () => {
    // A는 B가 만든 파일을 기다린다. 직렬이면 A가 시간 제한에 걸린다
    const a = script("a.sh", `while [ ! -f "${dir}/b" ]; do sleep 0.05; done; echo A`);
    const b = script("b.sh", `touch "${dir}/b"; echo B`);
    const warnings: string[] = [];
    const outcome = await runPoint(
      hookSet({ UserPromptSubmit: [group([command(a, { timeout: 2 })]), group([command(b)])] }),
      promptInput(),
      warnings,
    );
    expect(warnings).toEqual([]);
    expect(outcome.additionalContext).toBe("A\n\nB");
  });

  it("buildHookEnv는 CLAUDE_PROJECT_DIR와 플러그인 변수 두 개를 넣습니다", async () => {
    const path = script("env.sh", 'echo "$CLAUDE_PROJECT_DIR|$CLAUDE_PLUGIN_ROOT|$CLAUDE_PLUGIN_DATA|$KEEP"');
    const plugin = group([command(path)], { origin: "plugin", pluginRoot: "/p/root", pluginData: "/p/data" });
    const set = hookSet({ SessionStart: [plugin] }, (g) => buildHookEnv("/proj", g, { KEEP: "유지" }));
    const outcome = await runPoint(set, { ...common, cwd: dir, point: "SessionStart", source: "startup" });
    expect(outcome.additionalContext).toBe("/proj|/p/root|/p/data|유지");
    expect(buildHookEnv("/proj", group([]), {})).toEqual({ CLAUDE_PROJECT_DIR: "/proj" });
  });

  it("args 항목은 셸 없이 실행합니다", async () => {
    const path = script("args.sh", 'echo "$1"');
    const outcome = await runPoint(
      hookSet({ UserPromptSubmit: [group([command(path, { args: ["한 인자 공백"] })])] }),
      promptInput(),
    );
    expect(outcome.additionalContext).toBe("한 인자 공백");
  });

  it("async 훅은 기다리지 않고 결과를 버립니다", async () => {
    // 테스트가 gate 파일을 만들어야 끝나는 훅. 기다렸다면 run이 돌아오지 않는다
    const path = script("bg.sh", `while [ ! -f "${dir}/gate" ]; do sleep 0.02; done; touch "${dir}/done"; echo 버림`);
    const outcome = await runPoint(
      hookSet({ UserPromptSubmit: [group([command(path, { async: true })])] }),
      promptInput(),
    );
    expect(outcome).toEqual({});
    expect(existsSync(join(dir, "done"))).toBe(false);
    writeFileSync(join(dir, "gate"), "");
    await waitFor(() => existsSync(join(dir, "done")));
  });

  it("close는 실행 중인 async 훅의 프로세스 그룹을 끝냅니다", async () => {
    const path = script("long.sh", `sleep 30 & echo $! > "${dir}/pid"; wait`);
    const userHooks = handlersFor(hookSet({ UserPromptSubmit: [group([command(path, { async: true })])] }));
    await userHooks.handlers.UserPromptSubmit?.run(promptInput(), signal);
    await waitFor(() => existsSync(join(dir, "pid")) && readFileSync(join(dir, "pid"), "utf8").trim() !== "");
    expect(alive(join(dir, "pid"))).toBe(true);
    await userHooks.close();
    await waitFor(() => !alive(join(dir, "pid")), 3000);
  });

  it("close는 기다리는 중인 훅도 끝내고, SIGTERM을 무시하면 1초 뒤 SIGKILL을 보냅니다", async () => {
    const path = script("stubborn.sh", `(trap '' TERM; exec sleep 30) & echo $! > "${dir}/pid"; trap '' TERM; wait`);
    const userHooks = handlersFor(hookSet({ Stop: [group([command(path)])] }));
    const pending = userHooks.handlers.Stop?.run({ ...common, cwd: dir, point: "Stop", stopHookActive: false }, signal);
    await waitFor(() => existsSync(join(dir, "pid")) && readFileSync(join(dir, "pid"), "utf8").trim() !== "");
    const started = Date.now();
    await userHooks.close();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(await pending).toEqual({});
    await waitFor(() => !alive(join(dir, "pid")), 1000);
  });

  it("같은 명령(command·args)이 여러 그룹에 있으면 처음 그룹의 환경으로 한 번만 실행합니다", async () => {
    const path = script("count.sh", `echo x >> "${dir}/count"; echo "$CLAUDE_PLUGIN_ROOT"`);
    const other = script("other.sh", `echo y >> "${dir}/count"`);
    const first = group([command(path)], { origin: "plugin", pluginRoot: "/first" });
    const second = group([command(path), command(path, { args: ["다름"] }), command(other)], {
      origin: "plugin",
      pluginRoot: "/second",
    });
    const set = hookSet({ SessionStart: [first, second] }, (g) => buildHookEnv("/proj", g, {}));
    const outcome = await runPoint(set, { ...common, cwd: dir, point: "SessionStart", source: "startup" });
    // 병렬 실행이라 줄 순서는 정해지지 않는다
    expect(readFileSync(join(dir, "count"), "utf8").trim().split("\n").sort()).toEqual(["x", "x", "y"]);
    // 같은 명령은 첫 그룹(/first)의 환경으로 한 번, args가 다른 것은 두 번째 그룹의 환경으로 실행된다
    expect(outcome.additionalContext).toBe("/first\n\n/second");
  });

  it("모르는 출력 필드 경고는 필드마다 한 번만 냅니다", async () => {
    const path = script("unknown.sh", `echo '{"sessionTitle":"t"}'`);
    const warnings: string[] = [];
    const userHooks = handlersFor(hookSet({ UserPromptSubmit: [group([command(path)])] }), warnings);
    await userHooks.handlers.UserPromptSubmit?.run(promptInput(), signal);
    await userHooks.handlers.UserPromptSubmit?.run(promptInput(), signal);
    expect(warnings).toEqual(["훅 출력의 sessionTitle는 아직 지원하지 않아 무시했습니다"]);
  });

  it("timeoutMs는 실행 때마다 source()를 읽어 지점 최대값에 1초를 더합니다", () => {
    let set = hookSet({});
    const userHooks = track(createUserHookHandlers(() => set, { onWarning: () => {} }));
    expect(userHooks.handlers.PreToolUse?.timeoutMs).toBeUndefined();
    set = hookSet({
      PreToolUse: [group([command("a")]), group([command("b", { timeout: 5 })])],
      UserPromptSubmit: [group([command("a")])],
      SessionEnd: [group([command("a")])],
      Stop: [group([command("a", { timeout: 2 }), command("b", { timeout: 99, async: true })])],
    });
    expect(userHooks.handlers.PreToolUse?.timeoutMs).toBe(601_000);
    expect(userHooks.handlers.UserPromptSubmit?.timeoutMs).toBe(31_000);
    expect(userHooks.handlers.SessionEnd?.timeoutMs).toBe(2_500);
    expect(userHooks.handlers.Stop?.timeoutMs).toBe(3_000);
    set = hookSet({ SessionEnd: [group([command("a", { timeout: 100 })])] });
    expect(userHooks.handlers.SessionEnd?.timeoutMs).toBe(61_000);
  });

  it("잘못된 matcher 정규식은 경고하고 맞지 않는 것으로 봅니다", async () => {
    const path = script("ctx.sh", "echo 맥락");
    const warnings: string[] = [];
    const outcome = await runPoint(
      hookSet({ PreToolUse: [group([command(path)], { matcher: "(" })] }),
      toolInput("Bash"),
      warnings,
    );
    expect(outcome).toEqual({});
    expect(warnings[0]).toContain("(");
  });
});
