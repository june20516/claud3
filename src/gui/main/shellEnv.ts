import { execFile } from "node:child_process";

// Dock에서 연 앱은 셸 설정(PATH 등)을 물려받지 않으므로 로그인 셸에서 환경을 읽어 온다.
// Electron을 모르는 모듈이라 러너를 주입해 시험한다.

const DEFAULT_TIMEOUT_MS = 5000;
const PROTECTED_PREFIX = "ELECTRON_";
/**
 * 대화형 셸(-i)은 rc 파일이 화면에 글을 찍을 수 있다. 그 글이 `env -0` 출력 앞에 붙어 첫 변수가 깨지지 않게
 * NUL로 감싼 표시를 먼저 찍고 그 뒤만 읽는다
 */
const ENV_MARKER = "\0__SHELL_ENV__\0";
/** 환경 뒤에 종료 스크립트(.zlogout 등)가 찍는 글이 마지막 변수 값에 붙지 않게 끝 표시도 찍는다 */
const ENV_END_MARKER = "\0__SHELL_ENV_END__\0";
const ENV_COMMAND = "printf '\\0__SHELL_ENV__\\0'; env -0 && printf '\\0__SHELL_ENV_END__\\0'";

export type ShellRunner = (
  shell: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ exitCode: number; stdout: string }>;

/** 러너가 시간 제한에 걸려 끝났을 때 던지는 오류. 다른 실패와 구분하는 표시다. */
export class ShellTimeoutError extends Error {
  constructor() {
    super("로그인 셸 실행 시간이 초과되었습니다");
    this.name = "ShellTimeoutError";
  }
}

/** `env -0` 출력("K=V\0K2=V2\0")을 객체로 바꾼다. 값에는 줄바꿈·=가 들어갈 수 있다. */
export function parseEnvNul(output: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of output.split("\0")) {
    const separator = entry.indexOf("=");
    if (separator <= 0) continue;
    env[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return env;
}

/** 기본 러너: execFile의 timeout으로 시간 초과 시 프로세스를 끝낸다. */
export const defaultShellRunner: ShellRunner = (shell, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      shell,
      args,
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, encoding: "utf8" },
      (error, stdout) => {
        if (!error) {
          resolve({ exitCode: 0, stdout });
          return;
        }
        if (typeof error.code === "number") {
          resolve({ exitCode: error.code, stdout });
          return;
        }
        // maxBuffer 초과도 프로세스를 죽이므로 killed만으로는 시간 초과를 가릴 수 없다.
        const overflowed = error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        reject(error.killed && !overflowed ? new ShellTimeoutError() : error);
      },
    );
  });

export async function loadLoginShellEnv(params: {
  shell?: string;
  run?: ShellRunner;
  timeoutMs?: number;
}): Promise<{ env: Record<string, string> } | { error: string }> {
  const shell = params.shell ?? process.env.SHELL ?? "/bin/zsh";
  const run = params.run ?? defaultShellRunner;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const { exitCode, stdout } = await run(shell, ["-ilc", ENV_COMMAND], timeoutMs);
    if (exitCode !== 0) {
      return { error: `로그인 셸이 종료 코드 ${exitCode}로 끝났습니다` };
    }
    const start = stdout.lastIndexOf(ENV_MARKER);
    if (start < 0) return { error: "로그인 셸 환경 출력을 찾지 못했습니다" };
    const bodyStart = start + ENV_MARKER.length;
    const end = stdout.indexOf(ENV_END_MARKER, bodyStart);
    if (end < 0) return { error: "로그인 셸 환경 출력이 끝까지 오지 않았습니다" };
    return { env: parseEnvNul(stdout.slice(bodyStart, end)) };
  } catch (error) {
    // 환경 값이 오류에 섞이지 않도록 원인(코드나 메시지)만 적는다.
    if (error instanceof ShellTimeoutError) {
      return {
        error: `로그인 셸 환경을 ${Math.round(timeoutMs / 1000)}초 안에 읽지 못했습니다`,
      };
    }
    return { error: `로그인 셸을 실행하지 못했습니다: ${describeCause(error)}` };
  }
}

/** 읽은 환경을 적용한다. Electron이 쓰는 `ELECTRON_*` 키는 덮지 않는다. */
export function applyShellEnv(target: NodeJS.ProcessEnv, env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith(PROTECTED_PREFIX)) continue;
    target[key] = value;
  }
}

function describeCause(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return typeof code === "string" ? code : error.message;
  }
  return "알 수 없는 오류";
}
