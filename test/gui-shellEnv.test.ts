import { describe, expect, it } from "vitest";
import {
  applyShellEnv,
  loadLoginShellEnv,
  parseEnvNul,
  ShellTimeoutError,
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
  it("-ilc로 표시를 찍은 뒤 'env -0'을 실행하고 표시 뒤 환경만 돌려준다(rc 출력이 앞에 붙어도)", async () => {
    const calls: Array<{ shell: string; args: string[]; timeoutMs: number }> = [];
    const run: ShellRunner = async (shell, args, timeoutMs) => {
      calls.push({ shell, args, timeoutMs });
      return { exitCode: 0, stdout: "환영합니다\nX=rc가 찍은 줄\0__SHELL_ENV__\0PATH=/a:/b\0HOME=/h\0\0__SHELL_ENV_END__\0" };
    };
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toEqual({ env: { PATH: "/a:/b", HOME: "/h" } });
    expect(calls).toEqual([
      { shell: "/bin/zsh", args: ["-ilc", "printf '\\0__SHELL_ENV__\\0'; env -0 && printf '\\0__SHELL_ENV_END__\\0'"], timeoutMs: 5000 },
    ]);
  });

  it("환경 뒤에 .zlogout 같은 종료 스크립트 출력이 붙어도 마지막 변수 값이 오염되지 않는다", async () => {
    const run: ShellRunner = async () => ({
      exitCode: 0,
      stdout: "\0__SHELL_ENV__\0PATH=/a\0LAST=값\0\0__SHELL_ENV_END__\0logout 안녕\n",
    });
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toEqual({ env: { PATH: "/a", LAST: "값" } });
  });

  it("끝 표시가 없으면 error", async () => {
    const run: ShellRunner = async () => ({ exitCode: 0, stdout: "\0__SHELL_ENV__\0PATH=/a\0" });
    expect(await loadLoginShellEnv({ shell: "/bin/zsh", run })).toHaveProperty("error");
  });

  it("표시가 출력에 없으면 error", async () => {
    const run: ShellRunner = async () => ({ exitCode: 0, stdout: "PATH=/a\0" });
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toHaveProperty("error");
  });

  it("종료 코드가 0이 아니면 error", async () => {
    const run: ShellRunner = async () => ({ exitCode: 1, stdout: "" });
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect("error" in result).toBe(true);
  });

  it("러너가 시간 초과 표시로 reject하면 5초가 든 error", async () => {
    const run: ShellRunner = async () => {
      throw new ShellTimeoutError();
    };
    const result = await loadLoginShellEnv({ shell: "/bin/zsh", run });
    expect(result).toHaveProperty("error");
    if ("error" in result) expect(result.error).toContain("5초");
  });

  it("표시 없이 reject하면 시간 초과가 아니라 실행 실패 error", async () => {
    const run: ShellRunner = async () => {
      throw Object.assign(new Error("spawn /nope ENOENT"), { code: "ENOENT" });
    };
    const result = await loadLoginShellEnv({ shell: "/nope", run });
    expect(result).toHaveProperty("error");
    if ("error" in result) {
      expect(result.error).toContain("실행하지 못했습니다");
      expect(result.error).toContain("ENOENT");
      expect(result.error).not.toContain("5초");
    }
  });
});

describe("applyShellEnv", () => {
  it("PATH는 덮고 ELECTRON_ 키는 그대로 둔다", () => {
    const target: NodeJS.ProcessEnv = { PATH: "/old", ELECTRON_RUN_AS_NODE: "1" };
    applyShellEnv(target, { PATH: "/new", ELECTRON_RUN_AS_NODE: "0", FOO: "bar" });
    expect(target).toEqual({ PATH: "/new", ELECTRON_RUN_AS_NODE: "1", FOO: "bar" });
  });
});
