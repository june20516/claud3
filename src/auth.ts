import { execFile } from "node:child_process";
import { userInfo } from "node:os";

export type KeyKind = "api" | "admin";

const KEYCHAIN_SERVICES: Record<KeyKind, string> = {
  api: "anthropic-api",
  admin: "anthropic-admin-api",
};

/** security 명령이 "항목 없음"을 알리는 종료 코드 */
const ITEM_NOT_FOUND_EXIT_CODE = 44;
const MAX_KEY_LENGTH = 500;
/** `security -i`는 한 줄이 약 4096바이트를 넘으면 나머지를 별도 명령으로 실행한다 */
const MAX_STDIN_LINE_BYTES = 4000;

export type CommandRunner = (
  command: string,
  args: string[],
  stdin?: string,
) => Promise<{ exitCode: number; stdout: string }>;

export class MissingApiKeyError extends Error {
  constructor() {
    super(
      [
        `macOS 키체인에서 API 키(서비스 이름 '${KEYCHAIN_SERVICES.api}')를 찾을 수 없습니다.`,
        "다음 명령으로 등록한 뒤 다시 실행해 주세요:",
        `  security add-generic-password -a "$USER" -s ${KEYCHAIN_SERVICES.api} -w`,
      ].join("\n"),
    );
    this.name = "MissingApiKeyError";
  }
}

/** 키체인에 저장할 수 없는 키 입력(형식이 틀리거나 명령이 너무 김). 키 값은 담지 않는다 */
export class InvalidKeyInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidKeyInputError";
  }
}

/** 키 값이 새지 않도록 종료 코드만 담는다 */
export class KeychainError extends Error {
  constructor(readonly exitCode: number) {
    super(`macOS 키체인 명령이 실패했습니다 (종료 코드 ${exitCode})`);
    this.name = "KeychainError";
  }
}

const runCommand: CommandRunner = (command, args, stdin) =>
  new Promise((resolve) => {
    const child = execFile(command, args, { encoding: "utf8" }, (error, stdout) => {
      const exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ exitCode, stdout });
    });
    if (stdin !== undefined) {
      // 명령이 입력을 읽기 전에 끝나면 EPIPE가 난다. 실패는 종료 코드로 알 수 있다.
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin);
    }
  });

export async function readKey(kind: KeyKind, run: CommandRunner = runCommand): Promise<string | undefined> {
  const { exitCode, stdout } = await run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICES[kind], "-w"]);
  const key = stdout.trim();
  return exitCode === 0 && key !== "" ? key : undefined;
}

export async function readApiKey(run: CommandRunner = runCommand): Promise<string> {
  const apiKey = await readKey("api", run);
  if (apiKey === undefined) {
    throw new MissingApiKeyError();
  }
  return apiKey;
}

/** 붙여 넣은 키를 다듬는다. 저장할 수 없는 값이면 undefined */
export function normalizeKeyInput(raw: string): string | undefined {
  const value = raw.trim();
  // 출력 가능한 ASCII만 받는다. 줄바꿈은 별도 명령이 되고, NUL 뒤는 잘린 채 저장된다.
  const isPrintableAscii = /^[\x20-\x7e]+$/.test(value);
  return isPrintableAscii && value.length <= MAX_KEY_LENGTH ? value : undefined;
}

/** `security -i` 문법의 큰따옴표 인자 */
function quoteArgument(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/** 값이 프로세스 인자에 보이지 않도록 `security -i`의 stdin으로 넘긴다. 계정 이름은 기본으로 지금 사용자 */
export async function writeKey(
  kind: KeyKind,
  value: string,
  run: CommandRunner = runCommand,
  account: string = userInfo().username,
): Promise<void> {
  const key = normalizeKeyInput(value);
  // 부르는 쪽이 다듬지 않았어도 저장할 수 없는 값은 실행하지 않는다.
  if (key === undefined) {
    throw new InvalidKeyInputError("저장할 수 없는 키 형식입니다");
  }
  const command = [
    "add-generic-password -U",
    `-a ${quoteArgument(account)}`,
    `-s ${KEYCHAIN_SERVICES[kind]}`,
    `-w ${quoteArgument(key)}`,
  ].join(" ");
  const line = `${command}\n`;
  if (Buffer.byteLength(line) > MAX_STDIN_LINE_BYTES) {
    throw new InvalidKeyInputError("키체인 명령이 너무 깁니다");
  }
  const { exitCode } = await run("security", ["-i"], line);
  if (exitCode !== 0) {
    throw new KeychainError(exitCode);
  }
}

export async function deleteKey(kind: KeyKind, run: CommandRunner = runCommand): Promise<void> {
  const { exitCode } = await run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICES[kind]]);
  if (exitCode !== 0 && exitCode !== ITEM_NOT_FOUND_EXIT_CODE) {
    throw new KeychainError(exitCode);
  }
}
