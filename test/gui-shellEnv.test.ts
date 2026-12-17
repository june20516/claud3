import { describe, expect, it } from "vitest";
import {
  applyShellEnv,
  loadLoginShellEnv,
  parseEnvNul,
  type ShellRunner,
} from "../src/gui/main/shellEnv.js";

describe("parseEnvNul", () => {
  it("NUL로 나뉜 항목을 읽고 값의 =·줄바꿈을 보존한다", () => {
    expect(parseEnvNul("A=1\0B=x=y\0C=line1\nline2\0")).toEqual({
      A: "1",
      B: "x=y",
      C: "line1\nline2",
    });
  });
});

describe("loadLoginShellEnv", () => {
  it("-ilc 'env -0'으로 셸을 실행하고 환경을 돌려준다", async () => {
    const calls: Array<{ shell: string; args: string[]; timeoutMs: number }> = [];
    const run: ShellRunner = async (shell, args, timeoutMs) => {
      calls.push({ shell, args, timeoutMs });
      return { exitCode: 0, stdout: "PATH=/a:/b\0" };
    };
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toEqual({ env: { PATH: "/a:/b" } });
    expect(calls).toEqual([{ shell: "/bin/zsh", args: ["-ilc", "env -0"], timeoutMs: 5000 }]);
  });

  it("종료 코드가 0이 아니면 error", async () => {
    const run: ShellRunner = async () => ({ exitCode: 1, stdout: "" });
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect("error" in result).toBe(true);
  });

  it("러너가 시간 초과로 reject하면 5초가 든 error", async () => {
    const run: ShellRunner = async () => {
      throw new Error("timeout");
    };
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toHaveProperty("error");
    if ("error" in result) expect(result.error).toContain("5초");
  });
});

describe("applyShellEnv", () => {
  it("PATH는 덮고 ELECTRON_ 키는 그대로 둔다", () => {
    const target: NodeJS.ProcessEnv = { PATH: "/old", ELECTRON_RUN_AS_NODE: "1" };
    applyShellEnv(target, { PATH: "/new", ELECTRON_RUN_AS_NODE: "0", FOO: "bar" });
    expect(target).toEqual({ PATH: "/new", ELECTRON_RUN_AS_NODE: "1", FOO: "bar" });
  });
});
