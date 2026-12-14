import { execFile } from "node:child_process";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { promisify } from "node:util";
import { isWorkTime } from "./mood.js";
import type { MoodEvent, MoodState } from "./mood.js";
import type { PersonaProfile } from "./profile.js";
import { BREAK_MS, CPU_BUSY_RATIO, CPU_SAMPLE_MS, MEMORY_AVAILABLE_LOW } from "./tuning.js";

const execFileAsync = promisify(execFile);
const SATURDAY = 6;
const SUNDAY = 0;

/** 시간·시스템 신호의 출처. 테스트에서 가짜로 바꾼다. */
export interface SignalSources {
  now: Date;
  /** 메모리 여유율(%). 읽지 못하면 undefined. */
  readMemoryAvailablePercent: () => Promise<number | undefined>;
  loadAverage1m: number;
  cpuCount: number;
  /**
   * 실제 CPU 사용률(0~1)을 잰다. 읽지 못하면 undefined. 있으면 loadavg 대신 쓴다(darwin).
   * macOS의 loadavg는 대기·I/O 스레드까지 세어 CPU가 한가해도 높게 나온다.
   */
  readCpuUsage?: () => Promise<number | undefined>;
}

/** os.cpus() 시간 합계의 한 시점. total은 user·nice·sys·idle·irq 합, idle은 그중 유휴. */
export interface CpuTimes {
  idle: number;
  total: number;
}

/** 두 시점 사이의 사용률 = 1 − (idle 증가분 ÷ 전체 증가분). 증가분이 없으면 undefined. */
export function cpuUsageBetween(before: CpuTimes, after: CpuTimes): number | undefined {
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  return total > 0 && idle >= 0 ? 1 - idle / total : undefined;
}

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { idle, total };
}

/** CPU_SAMPLE_MS 간격으로 두 번 읽어 사용률을 낸다. 실패하면 undefined. */
export async function sampleCpuUsage(
  read: () => CpuTimes = readCpuTimes,
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, CPU_SAMPLE_MS)),
): Promise<number | undefined> {
  try {
    const before = read();
    await wait();
    return cpuUsageBetween(before, read());
  } catch {
    return undefined;
  }
}

/** `sysctl -n kern.memorystatus_level` 출력(여유율 %)을 읽는다. */
export function parseMemoryStatusLevel(stdout: string): number | undefined {
  const value = Number(stdout.trim());
  return stdout.trim() !== "" && Number.isFinite(value) ? value : undefined;
}

/**
 * macOS의 os.freemem()은 캐시를 사용 중으로 쳐서 항상 90%대 사용률로 나온다.
 * 그래서 darwin에서는 커널의 메모리 여유율을 읽고, 그 밖의 OS에서만 os 값을 쓴다.
 */
async function readMemoryAvailablePercent(): Promise<number | undefined> {
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync("sysctl", ["-n", "kern.memorystatus_level"]);
      return parseMemoryStatusLevel(stdout);
    } catch {
      return undefined;
    }
  }
  return (freemem() / totalmem()) * 100;
}

export function createSystemSignalSources(now: Date, platform: string = process.platform): SignalSources {
  return {
    now,
    readMemoryAvailablePercent,
    loadAverage1m: loadavg()[0] ?? 0,
    cpuCount: Math.max(1, cpus().length),
    ...(platform === "darwin" ? { readCpuUsage: () => sampleCpuUsage() } : {}),
  };
}

/**
 * 시간·시스템 신호. state는 감쇠 전 상태여야 한다(updatedAt으로 쉰 시간을 잰다).
 * isFirstPromptOfSession이면 주말 출근 신호를 한 번 낸다.
 */
export async function signalEvents(
  state: MoodState,
  profile: PersonaProfile,
  sources: SignalSources,
  isFirstPromptOfSession: boolean,
): Promise<MoodEvent[]> {
  const { now } = sources;
  const events: MoodEvent[] = [];
  if (now.getTime() - Date.parse(state.updatedAt) > BREAK_MS) {
    events.push({ kind: "returnAfterBreak" });
  }
  const day = now.getDay();
  if (isFirstPromptOfSession && (day === SATURDAY || day === SUNDAY)) {
    events.push({ kind: "weekendStart" });
  }
  if (profile.workHours !== null && !isWorkTime(profile.workHours, now)) {
    events.push({ kind: "afterHours" });
  }
  // darwin의 CPU 샘플은 약 200ms를 기다리므로 메모리 읽기(sysctl)와 동시에 돌린다.
  const [memoryAvailable, cpuRatio] = await Promise.all([
    sources.readMemoryAvailablePercent(),
    sources.readCpuUsage === undefined ? sources.loadAverage1m / sources.cpuCount : sources.readCpuUsage(),
  ]);
  if (memoryAvailable !== undefined && memoryAvailable < MEMORY_AVAILABLE_LOW) {
    events.push({ kind: "memoryPressure" });
  }
  if (cpuRatio !== undefined && cpuRatio > CPU_BUSY_RATIO) {
    events.push({ kind: "cpuBusy" });
  }
  return events;
}
