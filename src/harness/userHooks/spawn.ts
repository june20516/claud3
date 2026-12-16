/** 사용자 훅 명령 하나를 실행한다(spec 2 6절). */

import { spawn } from "node:child_process";
import type { HookCommandSpec } from "../store/types.js";
import type { HookRunResult } from "./output.js";

export interface RunHookOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
  signal: AbortSignal;
}

/** SIGTERM 뒤 SIGKILL까지 기다리는 시간 */
const KILL_GRACE_MS = 1000;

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

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    function finish(exitCode: number | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      opts.signal.removeEventListener("abort", onAbort);
      resolve({ exitCode, stdout, stderr, timedOut });
    }

    function killGroup(signal: NodeJS.Signals): void {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // 이미 끝난 그룹
      }
    }

    function terminate(): void {
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
      killTimer.unref();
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

    child.on("exit", () => {
      if (killTimer) clearTimeout(killTimer);
      // 끝낸 경우 그룹 밖으로 나간 손자 프로세스가 파이프를 잡고 있어도 기다리지 않는다
      if (timedOut || opts.signal.aborted) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
    });

    child.on("close", (code) => finish(code));
  });
}
