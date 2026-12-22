import { describe, expect, it, vi } from "vitest";
import { userInfo } from "node:os";
import {
  deleteKey,
  InvalidKeyInputError,
  KeychainError,
  MissingApiKeyError,
  normalizeKeyInput,
  readApiKey,
  readKey,
  writeKey,
  type CommandRunner,
} from "../src/auth.js";

describe("readApiKey", () => {
  it("키체인 값을 앞뒤 공백·줄바꿈 제거해 반환", async () => {
    expect(await readApiKey(async () => ({ exitCode: 0, stdout: "sk-ant-x\n" }))).toBe("sk-ant-x");
  });

  it("security에 정확한 인자를 넘긴다", async () => {
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "k" }));
    await readApiKey(run);
    expect(run).toHaveBeenCalledWith("security", ["find-generic-password", "-s", "anthropic-api", "-w"]);
  });

  it("종료 코드가 0이 아니면 MissingApiKeyError", async () => {
    await expect(readApiKey(async () => ({ exitCode: 44, stdout: "" }))).rejects.toBeInstanceOf(MissingApiKeyError);
  });

  it("빈 값이면 MissingApiKeyError", async () => {
    await expect(readApiKey(async () => ({ exitCode: 0, stdout: "  \n" }))).rejects.toBeInstanceOf(MissingApiKeyError);
  });

  it("MissingApiKeyError 메시지에 등록 명령을 포함", () => {
    expect(new MissingApiKeyError().message).toContain('security add-generic-password -a "$USER" -s anthropic-api -w');
  });
});

function fakeRunner(exitCode = 0, stdout = "") {
  return vi.fn<CommandRunner>(async () => ({ exitCode, stdout }));
}

describe("readKey", () => {
  it("admin 키는 admin 서비스에서 읽는다", async () => {
    const run = fakeRunner(0, "sk-ant-admin01-x\n");
    expect(await readKey("admin", run)).toBe("sk-ant-admin01-x");
    expect(run).toHaveBeenCalledWith("security", ["find-generic-password", "-s", "anthropic-admin-api", "-w"]);
  });

  it("없거나 빈 값이면 undefined", async () => {
    expect(await readKey("admin", fakeRunner(44))).toBeUndefined();
    expect(await readKey("api", fakeRunner(0, "  \n"))).toBeUndefined();
  });
});

describe("writeKey", () => {
  it("값을 stdin으로만 넘긴다", async () => {
    const run = fakeRunner();
    await writeKey("admin", 'sk-ant-admin01-a"b\\c', run);
    const [command, args, stdin] = run.mock.calls[0];
    expect(command).toBe("security");
    expect(args).toEqual(["-i"]);
    expect(stdin).toBe(
      `add-generic-password -U -a "${userInfo().username}" -s anthropic-admin-api -w "sk-ant-admin01-a\\"b\\\\c"\n`,
    );
  });

  it("앞뒤 공백은 잘라 저장한다", async () => {
    const run = fakeRunner();
    await writeKey("api", "  sk-ant-x y \n", run);
    expect(run.mock.calls[0][2]).toContain('-s anthropic-api -w "sk-ant-x y"\n');
  });

  it("줄바꿈이 남는 값은 명령을 실행하지 않고 거절한다", async () => {
    const run = fakeRunner();
    await expect(writeKey("api", "sk-ant-a\ndelete-keychain", run)).rejects.toThrow(InvalidKeyInputError);
    expect(run).not.toHaveBeenCalled();
  });

  it("이스케이프로 가장 길어지는 값도 security -i 한 줄 한도(4096바이트) 안이다", async () => {
    const run = fakeRunner();
    await writeKey("admin", '"\\'.repeat(250), run);
    expect(Buffer.byteLength(run.mock.calls[0][2] ?? "")).toBeLessThan(4096);
  });

  it("계정 이름이 길어 한 줄 한도를 넘으면 실행하지 않고 InvalidKeyInputError(키 값 없음)", async () => {
    const run = fakeRunner();
    const error: unknown = await writeKey("api", "sk-ant-secret", run, "a".repeat(4000)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidKeyInputError);
    expect(run).not.toHaveBeenCalled();
    expect(`${(error as Error).message}`).not.toContain("sk-ant");
  });

  it("계정 이름을 받으면 그 이름으로 저장한다", async () => {
    const run = fakeRunner();
    await writeKey("api", "sk-ant-x", run, "tester");
    expect(run.mock.calls[0][2]).toContain('-a "tester" -s anthropic-api');
  });

  it("실패 오류에는 종료 코드만 담고 키 값이 없다", async () => {
    const error: unknown = await writeKey("api", "sk-ant-secret", fakeRunner(1, "sk-ant-secret")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeychainError);
    expect(error).toMatchObject({ exitCode: 1 });
    const { message, stack } = error as KeychainError;
    expect(`${message} ${stack} ${JSON.stringify(error)}`).not.toContain("sk-ant");
  });
});

describe("deleteKey", () => {
  it("서비스 항목을 지운다", async () => {
    const run = fakeRunner();
    await deleteKey("admin", run);
    expect(run).toHaveBeenCalledWith("security", ["delete-generic-password", "-s", "anthropic-admin-api"]);
  });

  it("항목이 없어도(44) 성공", async () => {
    await expect(deleteKey("api", fakeRunner(44))).resolves.toBeUndefined();
  });

  it("그 밖의 실패는 KeychainError", async () => {
    await expect(deleteKey("api", fakeRunner(36))).rejects.toBeInstanceOf(KeychainError);
  });
});

describe("normalizeKeyInput", () => {
  it("앞뒤 공백을 자른다", () => {
    expect(normalizeKeyInput("  sk-ant-x \n")).toBe("sk-ant-x");
  });

  it("빈 글·줄바꿈 포함은 undefined", () => {
    expect(normalizeKeyInput("   ")).toBeUndefined();
    expect(normalizeKeyInput("a\nb")).toBeUndefined();
    expect(normalizeKeyInput("a\rb")).toBeUndefined();
  });

  it("출력 가능한 ASCII가 아닌 글자(한글·NUL·탭·DEL)가 있으면 undefined", () => {
    expect(normalizeKeyInput("sk-ant-한글")).toBeUndefined();
    expect(normalizeKeyInput("sk-ant\0x")).toBeUndefined();
    expect(normalizeKeyInput("sk-ant\tx")).toBeUndefined();
    expect(normalizeKeyInput("sk-ant\x7fx")).toBeUndefined();
  });

  it("500자까지 허용한다", () => {
    expect(normalizeKeyInput("a".repeat(500))).toHaveLength(500);
    expect(normalizeKeyInput("a".repeat(501))).toBeUndefined();
  });
});
