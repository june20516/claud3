import type { Options, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { MoodReason } from "../mood.js";
import { OneShotQueryError, runStructuredQuery } from "../oneShot.js";
import type { OneShotQueryFn, OneShotResult } from "../oneShot.js";
import type { PersonaProfile } from "../profile.js";
import {
  RECENT_SUMMARIES_FOR_RECORD,
  RECORD_BUDGET_USD,
  RECORD_MAX_FAILURES,
  RECORD_TIMEOUT_MS,
} from "../tuning.js";
import { mergeMemoryFiles, pruneExperiences, summarizeSegmentMood, trimSessions } from "./experience.js";
import type { Experience, MemoryFile, MoodMarker, TrackedSession } from "./experience.js";
import { buildRecordPrompt, parseRecordOutput, RECORD_SCHEMA } from "./recordPrompt.js";
import type { RecordedItem } from "./recordPrompt.js";
import { buildSegment } from "./segment.js";

const RECORD_MODEL = "claude-haiku-5-5";
/** 구조화 출력은 내부 도구 호출로 끝나므로 1턴으로는 모자랄 수 있다(반응 판단기와 같다). */
const RECORD_MAX_TURNS = 3;

export type RecordModel = (prompt: string) => Promise<OneShotResult>;

/** 도구 없이, 사용자 설정(hook·플러그인)과 격리한 Haiku 호출. RECORD_TIMEOUT_MS가 지나면 중단한다. */
export function createRecordModel(queryFn: OneShotQueryFn, env: Record<string, string | undefined>): RecordModel {
  return async (prompt) => {
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), RECORD_TIMEOUT_MS);
    const options: Options = {
      model: RECORD_MODEL,
      tools: [],
      settingSources: [],
      // one-shot 세션이 /resume 목록과 따라잡기 대상에 남지 않게 한다.
      persistSession: false,
      maxTurns: RECORD_MAX_TURNS,
      maxBudgetUsd: RECORD_BUDGET_USD,
      env,
      abortController,
      outputFormat: { type: "json_schema", schema: RECORD_SCHEMA },
    };
    try {
      return await runStructuredQuery(queryFn, prompt, options);
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface MemoryRecorderDeps {
  profile: PersonaProfile;
  initialFile: MemoryFile;
  readMessages: (sessionId: string, cwd: string) => Promise<SessionMessage[]>;
  model: RecordModel;
  /** 디스크와 합쳐 저장하고 합친 결과를 돌려준다. */
  save: (file: MemoryFile) => Promise<MemoryFile>;
  /** 디스크의 현재 기억(없거나 깨졌으면 undefined). 다른 프로세스가 옮긴 커서를 기록 전에 반영한다. */
  reload: () => Promise<MemoryFile | undefined>;
  moodContext: () => { reasons: readonly MoodReason[]; markers: readonly MoodMarker[] };
  clock: () => Date;
  onCost: (usd: number) => void;
  onWarning: (message: string) => void;
  onChange: (file: MemoryFile) => void;
  /** 기억 저장이 성공했을 때 이번에 만든 경험만 넘긴다. */
  onRecorded?: (experiences: readonly Experience[]) => void;
}

export interface MemoryRecorder {
  /** 처음 보는 세션이면 커서 null로 추가하고, 아는 세션이면 lastSeenAt만 갱신한다. 저장은 대기열에서 한다. */
  register(sessionId: string, cwd: string): void;
  /**
   * 그 세션 기록을 대기열에 넣고 끝나면 resolve한다. 절대 reject하지 않는다. 등록 안 된 세션은 아무것도 하지 않는다.
   * urgent(압축 직전)면 기다리는 요청들보다 앞에 선다. 이미 돌고 있는 기록은 끊지 않는다.
   */
  request(sessionId: string, options?: { urgent?: boolean }): Promise<void>;
  /** 오래 못 읽은 세션을 정리하고, 남은 세션을 차례로 기록한다. */
  catchUp(): Promise<void>;
  current(): MemoryFile;
}

interface Job {
  task: () => Promise<void>;
  /** 같은 세션 기록 요청을 합칠 때 쓴다. 저장만 하는 작업은 없다. */
  key?: string;
  done: Promise<void>;
  finish: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateSession(file: MemoryFile, sessionId: string, change: Partial<TrackedSession>): MemoryFile {
  return {
    ...file,
    sessions: file.sessions.map((item) => (item.sessionId === sessionId ? { ...item, ...change } : item)),
  };
}

function recentSummaries(experiences: readonly Experience[]): string[] {
  return [...experiences]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, RECENT_SUMMARIES_FOR_RECORD)
    .map((item) => item.summary);
}

/**
 * 대화 구간을 읽어 인격이 기억할 일을 기록한다(spec 4.2). 기록은 전체에서 한 번에 하나씩 돈다.
 * 실패는 삼키고 경고는 실행당 한 번만 한다. 기억 내용은 화면에 내지 않는다.
 */
export function createMemoryRecorder(deps: MemoryRecorderDeps): MemoryRecorder {
  let file = deps.initialFile;
  let warned = false;
  /** 아직 시작하지 않은 작업. 한 번에 하나씩 앞에서부터 꺼내 돈다. */
  const jobs: Job[] = [];
  let pumping = false;

  function warn(error: unknown): void {
    if (!warned) {
      warned = true;
      deps.onWarning(`인격 기억을 기록하지 못했습니다: ${errorText(error)}`);
    }
  }

  async function pump(): Promise<void> {
    if (pumping) {
      return;
    }
    pumping = true;
    for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
      try {
        await job.task();
      } catch (error) {
        warn(error);
      }
      job.finish();
    }
    pumping = false;
  }

  /** 작업을 대기열에 넣는다. key가 같은 작업이 기다리고 있으면 그것을 돌려주고, urgent면 맨 앞으로 옮긴다. */
  function enqueue(task: () => Promise<void>, options: { key?: string; urgent?: boolean } = {}): Promise<void> {
    const waiting = options.key === undefined ? undefined : jobs.find((job) => job.key === options.key);
    if (waiting !== undefined) {
      if (options.urgent === true) {
        jobs.splice(jobs.indexOf(waiting), 1);
        jobs.unshift(waiting);
      }
      return waiting.done;
    }
    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const job: Job = { task, done, finish, ...(options.key === undefined ? {} : { key: options.key }) };
    if (options.urgent === true) {
      jobs.unshift(job);
    } else {
      jobs.push(job);
    }
    void pump();
    return done;
  }

  /** update를 적용해 저장하고 성공 여부를 돌려준다. 실패하면 메모리 상태를 바꾸지 않는다. 저장 대기 중 등록된 세션은 합쳐서 지킨다. */
  async function commit(update: (current: MemoryFile) => MemoryFile): Promise<boolean> {
    try {
      const saved = await deps.save(update(file));
      // 저장 결과가 이기고(같은 시각이어도), 저장하는 동안 메모리에만 생긴 세션은 남긴다.
      file = mergeMemoryFiles(file, saved);
      deps.onChange(file);
      return true;
    } catch (error) {
      warn(error);
      return false;
    }
  }

  /** 메모리 상태 그대로 저장만 한다(세션 등록·정리 반영). */
  async function saveCurrent(): Promise<void> {
    await commit((current) => current);
  }

  function buildExperiences(session: TrackedSession, segmentEnd: string, items: RecordedItem[], now: string): Experience[] {
    const mood = summarizeSegmentMood(deps.moodContext().reasons, [], session.recordedUntil, now);
    return items.map(
      (item, index): Experience => ({
        // 구간에서 정해지는 id라, 두 프로세스가 같은 구간을 겹쳐 기록해도 합칠 때 하나가 된다.
        id: `${session.sessionId}:${segmentEnd}:${index}`,
        ...item,
        at: now,
        sessionId: session.sessionId,
        moodReasons: mood.moodReasons,
        moodDelta: mood.moodDelta,
      }),
    );
  }

  /** 같은 인격의 다른 프로세스가 이미 기록한 구간을 다시 기록하지 않도록 디스크의 커서를 먼저 합친다. */
  async function syncFromDisk(): Promise<void> {
    try {
      const disk = await deps.reload();
      if (disk !== undefined) {
        file = mergeMemoryFiles(file, disk);
      }
    } catch {
      // 읽지 못하면 메모리 상태로 기록한다. 겹친 기록은 구간 기준 id로 합쳐진다.
    }
  }

  async function recordOnce(sessionId: string): Promise<void> {
    await syncFromDisk();
    const session = file.sessions.find((item) => item.sessionId === sessionId);
    if (session === undefined) {
      return;
    }
    const now = deps.clock().toISOString();
    let messages: SessionMessage[];
    try {
      messages = await deps.readMessages(sessionId, session.cwd);
    } catch (error) {
      warn(error);
      return;
    }
    const segment = buildSegment(messages, session.cursor, deps.profile.displayName);
    if (segment === undefined || segment.userInputs === 0) {
      await commit((current) => updateSession(current, sessionId, { lastReadAt: now }));
      return;
    }
    const { reasons, markers } = deps.moodContext();
    const prompt = buildRecordPrompt({
      profile: deps.profile,
      segment,
      mood: summarizeSegmentMood(reasons, markers, session.recordedUntil, now),
      recentSummaries: recentSummaries(file.experiences),
    });
    let items: RecordedItem[] | undefined;
    try {
      const result = await deps.model(prompt);
      deps.onCost(result.costUsd);
      items = parseRecordOutput(result.output);
      if (items === undefined) {
        warn(new Error("기록 결과 형식이 맞지 않습니다"));
      }
    } catch (error) {
      if (error instanceof OneShotQueryError) {
        deps.onCost(error.costUsd);
      }
      warn(error);
    }
    if (items === undefined) {
      const failures = session.failures + 1;
      // 같은 구간이 계속 실패하면 비용이 끝없이 나가므로 넘긴다.
      const change: Partial<TrackedSession> =
        failures >= RECORD_MAX_FAILURES
          ? { cursor: segment.lastUuid, failures: 0, recordedUntil: now, lastReadAt: now }
          : { failures, lastReadAt: now };
      await commit((current) => updateSession(current, sessionId, change));
      return;
    }
    const added = buildExperiences(session, segment.lastUuid, items, now);
    const saved = await commit((current) =>
      updateSession({ ...current, experiences: pruneExperiences([...current.experiences, ...added]) }, sessionId, {
        cursor: segment.lastUuid,
        failures: 0,
        recordedUntil: now,
        lastReadAt: now,
      }),
    );
    if (saved && added.length > 0) {
      notifyRecorded(added);
    }
  }

  /** 관계 쪽 처리가 던져도 기록 결과는 이미 저장돼 있다. */
  function notifyRecorded(added: readonly Experience[]): void {
    try {
      deps.onRecorded?.(added);
    } catch (error) {
      warn(error);
    }
  }

  // 작업은 꺼낼 때 목록에서 빠지므로, 기록 중에 온 같은 세션 요청은 끝난 뒤 새 커서부터 한 번 더 돈다.
  function request(sessionId: string, options: { urgent?: boolean } = {}): Promise<void> {
    return enqueue(() => recordOnce(sessionId), { key: sessionId, ...options });
  }

  return {
    register(sessionId, cwd) {
      const now = deps.clock().toISOString();
      const known = file.sessions.some((item) => item.sessionId === sessionId);
      file = known
        ? updateSession(file, sessionId, { lastSeenAt: now, cwd })
        : {
            ...file,
            sessions: [
              ...file.sessions,
              { sessionId, cwd, cursor: null, failures: 0, lastSeenAt: now, lastReadAt: null, recordedUntil: now },
            ],
          };
      void enqueue(saveCurrent);
    },
    request,
    async catchUp() {
      const trimmed = trimSessions(file.sessions, deps.clock());
      if (trimmed.length !== file.sessions.length) {
        file = { ...file, sessions: trimmed };
        await enqueue(saveCurrent);
      }
      await Promise.all(trimmed.map((item) => request(item.sessionId)));
    },
    current: () => file,
  };
}
