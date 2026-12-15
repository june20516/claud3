import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chooseStartupCommand, growthAskerFor, growthConnectOptions, parseArgs, readVersion, shouldUsePlainUi } from "../src/main.js";
import type { UserQuestionPrompter } from "../src/types.js";

const packageVersion = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

describe("shouldUsePlainUi", () => {
  it("--plain이 없고 입출력이 모두 터미널이면 Ink 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: true, stdoutIsTty: true })).toBe(false);
  });

  it("--plain이면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: true, stdinIsTty: true, stdoutIsTty: true })).toBe(true);
  });

  it("입력이 터미널이 아니면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: false, stdoutIsTty: true })).toBe(true);
  });

  it("출력이 터미널이 아니면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: true, stdoutIsTty: false })).toBe(true);
  });
});

describe("parseArgs", () => {
  it("--persona 이름을 읽고 --resume과 함께 쓸 수 있다", () => {
    const sessionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(parseArgs(["--persona", "rapi"]).persona).toBe("rapi");
    expect(parseArgs(["--persona", "rapi", "--resume", sessionId])).toMatchObject({ persona: "rapi", resume: sessionId });
  });

  it("--persona가 없으면 persona 키가 없다", () => {
    expect("persona" in parseArgs([])).toBe(false);
  });

  it("--resume와 --model 값을 읽는다", () => {
    expect(parseArgs(["--resume", "abc", "--model", "claude-sonnet-5-5"])).toEqual({
      resume: "abc",
      model: "claude-sonnet-5-5",
      help: false,
      version: false,
      plain: false,
    });
  });

  it("인자가 없으면 help=false, version=false, plain=false만", () => {
    expect(parseArgs([])).toEqual({ help: false, version: false, plain: false });
  });

  it("--plain은 plain=true", () => {
    expect(parseArgs(["--plain"]).plain).toBe(true);
  });

  it("--help와 -h", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("값 없는 --resume는 세션 목록에서 고르기다", () => {
    expect(parseArgs(["--resume"])).toEqual({ pickResume: true, help: false, version: false, plain: false });
    expect(parseArgs(["--resume", "--plain"])).toEqual({ pickResume: true, help: false, version: false, plain: true });
    expect(parseArgs(["--resume", "abc"]).pickResume).toBeUndefined();
  });

  it("알 수 없는 옵션은 오류를 던진다", () => {
    expect(() => parseArgs(["--unknown"])).toThrow();
  });

  it("--version", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
  });

  it("--permission-mode 값을 읽는다", () => {
    expect(parseArgs(["--permission-mode", "plan"]).permissionMode).toBe("plan");
  });

  it("잘못된 --permission-mode는 잘못된 이름 문구로 던진다", () => {
    expect(() => parseArgs(["--permission-mode", "Plan"])).toThrow(
      "알 수 없는 권한 모드: Plan (default, acceptEdits, plan, auto)",
    );
  });
});

describe("readVersion", () => {
  it("package.json의 version을 돌려준다", () => {
    expect(readVersion()).toBe(packageVersion);
  });
});

describe("claud3 --version", () => {
  it("version을 출력하고 종료 코드 0으로 끝난다", () => {
    const result = spawnSync("node_modules/.bin/tsx", ["src/main.ts", "--version"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(packageVersion);
  });
});

describe("claud3 --permission-mode", () => {
  it("잘못된 값이면 종료 코드 1과 잘못된 이름 문구를 stderr에 출력한다", () => {
    const result = spawnSync("node_modules/.bin/tsx", ["src/main.ts", "--permission-mode", "bogus"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("알 수 없는 권한 모드: bogus (default, acceptEdits, plan, auto)");
  });
});

describe("chooseStartupCommand", () => {
  it("고르기와 대기 제안 조합별 시작 명령", () => {
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: false, interactive: true })).toBeUndefined();
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: true, interactive: true })).toBe("/relationship review");
    expect(chooseStartupCommand({ pickResume: true, pendingProposal: true, interactive: true })).toBe("/resume");
    expect(chooseStartupCommand({ pickResume: true, pendingProposal: false, interactive: true })).toBe("/resume");
  });

  it("stdin이 TTY가 아니면 대기 제안이 있어도 관계 검토를 띄우지 않는다", () => {
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: true, interactive: false })).toBeUndefined();
  });

  it("--resume <id>는 고르기가 아니라서 대기 제안이 있으면 관계 검토가 뜬다", () => {
    const args = parseArgs(["--resume", "0f8fad5b-d9cb-469f-a165-70867728950e"]);
    expect(args.pickResume).toBeUndefined();
    expect(chooseStartupCommand({ pickResume: args.pickResume === true, pendingProposal: true, interactive: true })).toBe(
      "/relationship review",
    );
  });
});

describe("growthAskerFor", () => {
  const asker: UserQuestionPrompter = async () => ({});

  it("stdin이 TTY면 화면의 질문 창을 성장 도구에 묶는다", () => {
    expect(growthAskerFor(true, asker)).toBe(asker);
  });

  it("stdin이 TTY가 아니면 묶지 않는다", () => {
    expect(growthAskerFor(false, asker)).toBeUndefined();
  });
});

describe("growthConnectOptions", () => {
  it("부를 때마다 createServer로 새 서버를 persona 이름에 넣는다", () => {
    const servers = [{ type: "sdk", name: "persona" }, { type: "sdk", name: "persona" }] as unknown as McpSdkServerConfigWithInstance[];
    let index = 0;
    const connect = growthConnectOptions({ createServer: () => servers[index++]! });
    expect(connect().mcpServers?.persona).toBe(servers[0]);
    expect(connect().mcpServers?.persona).toBe(servers[1]);
  });
});
