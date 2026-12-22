// 하네스 세션 테스트용 가짜 실행기. 보낸 입력을 모으고, 시험이 실행기 이벤트를 직접 낸다
import { vi } from "vitest";
import { AsyncQueue } from "../src/asyncQueue.js";
import type { RunnerEvent } from "../src/harness/events.js";
import type { ModelOption, Runner, RunnerOpenParams, RunnerSession, RunnerState, UserInput } from "../src/harness/runner.js";

export class FakeRunnerSession implements RunnerSession {
  private readonly queue = new AsyncQueue<RunnerEvent>();
  readonly events: AsyncIterable<RunnerEvent> = this.queue;
  readonly sent: UserInput[] = [];
  readonly interrupt = vi.fn(async () => {});
  readonly permissionModeChanged = vi.fn(() => {});
  readonly compact = vi.fn(async (_instruction?: string) => {});
  readonly setModel = vi.fn(async (_model: string) => {});
  readonly listModels = vi.fn(async (): Promise<ModelOption[]> => [{ id: "opus", label: "Opus" }]);
  readonly close = vi.fn(async () => {
    this.queue.close();
  });
  stateValue: RunnerState | undefined;
  transcriptPathValue: string | undefined = "/sdk/h.jsonl";

  constructor(readonly params: RunnerOpenParams) {}

  transcriptPath(): string | undefined {
    return this.transcriptPathValue;
  }

  send(input: UserInput): void {
    this.sent.push(input);
  }

  state(): RunnerState | undefined {
    return this.stateValue;
  }

  emit(...events: RunnerEvent[]): void {
    for (const event of events) this.queue.push(event);
  }

  /** 실행기가 연결을 포기해 이벤트를 끝낸다 */
  end(): void {
    this.queue.close();
  }
}

export class FakeRunner implements Runner {
  constructor(readonly id = "fake-runner") {}

  readonly limits = [];
  readonly sessions: FakeRunnerSession[] = [];

  open(params: RunnerOpenParams): RunnerSession {
    const session = new FakeRunnerSession(params);
    this.sessions.push(session);
    return session;
  }

  get last(): FakeRunnerSession {
    const session = this.sessions.at(-1);
    if (!session) throw new Error("실행기가 열리지 않았습니다");
    return session;
  }
}
