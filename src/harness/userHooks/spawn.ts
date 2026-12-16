/** 사용자 훅 명령 하나를 실행한다(spec 2 6절). */

import { spawn } from "node:child_process";
import type { HookCommandSpec } from "../store/types.js";
import type { HookRunResult } from "./output.js";

export interface RunHookOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  signal: AbortSignal;
  /** 띄운 프로세스 그룹 id(리더 pid). 처리기가 닫을 때 끝낼 그룹을 추적한다 */
  onSpawn?: (pgid: number) => void;
}

/** SIGTERM 뒤 SIGKILL까지 기다리는 시간 */
export const KILL_GRACE_MS = 1000;

/**
 * 리더가 끝난 뒤 출력 파이프가 닫히기를 기다리는 시간. 백그라운드 손자(`cmd &`)가 파이프를 쥐고 있으면
 * 이 시간 뒤 모은 출력으로 결과를 정하고 그룹을 정리한다
 */
const PIPE_CLOSE_GRACE_MS = 1000;

/** 프로세스 그룹에 신호를 보낸다. 이미 끝난 그룹이면 아무 일도 하지 않는다 */
export function signalProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // 이미 끝난 그룹
  }
}

/** 그룹에 SIGTERM을 보내고 KILL_GRACE_MS 뒤 SIGKILL을 보낸다. 타이머는 앱 종료를 붙잡지 않는다 */
export function terminateProcessGroup(pgid: number): void {
  signalProcessGroup(pgid, "SIGTERM");
  setTimeout(() => signalProcessGroup(pgid, "SIGKILL"), KILL_GRACE_MS).unref();
}

/**
 * 출력은 이만큼만 모으고 나머지는 읽어서 버린다. 해석은 10,000자에서 자르지만
 * 큰 JSON 출력이 잘려 깨지지 않도록 넉넉히 둔다.
 */
const OUTPUT_MAX_CHARS = 1_000_000;

function appendCapped(current: string, chunk: string): string {
  if (current.length >= OUTPUT_MAX_CHARS) return current;
  const next = current + chunk;
  return next.length > OUTPUT_MAX_CHARS ? next.slice(0, OUTPUT_MAX_CHARS) : next;
}

/**
 * `args`가 있으면 셸 없이 `command`를 실행 파일로, 없으면 `sh -c <command>`로 실행한다.
 * 프로세스 그룹을 따로 만들어 시간 초과·abort 때 셸이 띄운 하위 프로세스까지 함께 끝낸다.
 */
export function runHookCommand(spec: HookCommandSpec, stdin: string, opts: RunHookOptions): Promise<HookRunResult> {
  return new Promise((resolve) => {
    const [file, args] = spec.args ? [spec.command, spec.args] : ["sh", ["-c", spec.command]];
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, stdio: "pipe", detached: true });
    if (child.pid !== undefined) opts.onSpawn?.(child.pid);

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let terminated = false;
    let pipeTimer: NodeJS.Timeout | undefined;

    function finish(exitCode: number | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(pipeTimer);
      opts.signal.removeEventListener("abort", onAbort);
      resolve({ exitCode, stdout, stderr, timedOut });
    }

    /** 그룹 전체를 끝낸다. 리더가 먼저 끝나도 SIGKILL은 그대로 보내 SIGTERM을 무시한 손자까지 정리한다 */
    function terminate(): void {
      if (terminated || child.pid === undefined) return;
      terminated = true;
      terminateProcessGroup(child.pid);
    }

    function onAbort(): void {
      terminate();
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, opts.timeoutMs);

    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = appendCapped(stdout, chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk);
    });

    // 스크립트가 stdin을 읽지 않고 끝나면 EPIPE가 난다. 결과에는 영향이 없어 무시한다
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);

    child.on("error", (error) => {
      stderr = appendCapped(stderr, error.message);
      finish(null);
    });

    function closePipes(): void {
      child.stdout.destroy();
      child.stderr.destroy();
    }

    child.on("exit", (code) => {
      // 끝낸 경우 손자 프로세스가 파이프를 잡고 있어도 기다리지 않는다
      if (terminated) {
        closePipes();
        return;
      }
      // 리더는 시간 안에 끝났으므로 파이프를 기다리는 동안 시간 제한이 지나도 시간 초과로 보지 않는다.
      // 그룹 정리(terminate의 SIGKILL 타이머)는 그대로 둔다
      clearTimeout(timeoutTimer);
      // 정상 종료인데 손자가 파이프를 쥐고 있으면 잠깐만 기다리고, 모은 출력으로 끝낸 뒤 그룹을 정리한다
      pipeTimer = setTimeout(() => {
        finish(code);
        terminate();
        closePipes();
      }, PIPE_CLOSE_GRACE_MS);
    });

    child.on("close", (code) => finish(code));
  });
}
