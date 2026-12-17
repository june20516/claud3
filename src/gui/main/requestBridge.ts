// 권한·질문 요청 다리: 요청에 창 안 id를 붙여 화면으로 보내고 답을 기다린다. Electron을 모른다.
// 대화 호스트와 대화가 없는 시작 창의 명령(인격 만들기)이 함께 쓴다.
import type {
  PermissionDecision,
  PermissionPrompter,
  UserQuestionAnswers,
  UserQuestionPrompter,
} from "../../harness/prompts.js";
import type { MainToRenderer, PermissionCardRequest, QuestionCardRequest, QuestionSource } from "../shared/ipc.js";

export interface RequestBridge {
  /** 권한 카드. 답이 없이 끝나면 "deny" */
  prompter: PermissionPrompter;
  /** 질문 카드(source를 붙임). 답이 없이 끝나면 undefined */
  askerFor(source: QuestionSource): UserQuestionPrompter;
  answerPermission(id: number, decision: PermissionDecision): void;
  answerQuestion(id: number, answers: UserQuestionAnswers | undefined): void;
  /** 화면이 다시 구독했다: 기다리던 요청을 id 순서대로 다시 보낸다 */
  resend(): void;
  /**
   * 남은 권한 요청은 "deny", 질문은 undefined로 끝내고 화면에 request:cancel을 보내 카드를 지운다.
   * 그 뒤 요청은 바로 fallback으로 끝낸다
   */
  close(): void;
}

interface PendingRequest<Card, Answer> {
  card: Card;
  settle(answer: Answer): void;
}

/**
 * `nextRequestId`는 요청 id를 만든다. 같은 창에서 호스트를 바꿔도 id가 겹치지 않게 main이 창 밖에서 들고 넘긴다.
 * 없으면 이 다리 안에서 1부터 센다
 */
export function createRequestBridge(
  post: (message: MainToRenderer) => void,
  nextRequestId: () => number = localCounter(),
): RequestBridge {
  const permissions = new Map<number, PendingRequest<PermissionCardRequest, PermissionDecision>>();
  const questions = new Map<number, PendingRequest<QuestionCardRequest, UserQuestionAnswers | undefined>>();
  let closed = false;

  /** 요청에 id를 붙여 보내고 답을 기다린다. signal이 abort되면 취소를 알리고 fallback으로 끝낸다 */
  function waitForAnswer<Card, Answer>(
    pending: Map<number, PendingRequest<Card, Answer>>,
    card: Card,
    signal: AbortSignal | undefined,
    fallback: Answer,
    send: (id: number, card: Card) => void,
  ): Promise<Answer> {
    if (closed || signal?.aborted === true) return Promise.resolve(fallback);
    const id = nextRequestId();
    return new Promise((resolve) => {
      const onAbort = (): void => {
        if (!pending.has(id)) return;
        pending.delete(id);
        post({ channel: "request:cancel", id });
        resolve(fallback);
      };
      pending.set(id, {
        card,
        settle: (answer) => {
          signal?.removeEventListener("abort", onAbort);
          pending.delete(id);
          resolve(answer);
        },
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      send(id, card);
    });
  }

  const postPermission = (id: number, request: PermissionCardRequest): void =>
    post({ channel: "permission:request", id, request });
  const postQuestion = (id: number, request: QuestionCardRequest): void =>
    post({ channel: "question:request", id, request });

  return {
    // signal은 IPC로 복제할 수 없으므로 카드에서 뺀다.
    prompter: ({ signal, ...card }) => waitForAnswer(permissions, card, signal, "deny", postPermission),

    askerFor:
      (source) =>
      ({ signal, ...rest }) =>
        waitForAnswer(questions, { ...rest, source }, signal, undefined, postQuestion),

    answerPermission(id, decision) {
      permissions.get(id)?.settle(decision);
    },

    answerQuestion(id, answers) {
      questions.get(id)?.settle(answers);
    },

    resend() {
      const resend: [number, () => void][] = [
        ...[...permissions].map(([id, { card }]): [number, () => void] => [id, () => postPermission(id, card)]),
        ...[...questions].map(([id, { card }]): [number, () => void] => [id, () => postQuestion(id, card)]),
      ];
      for (const [, send] of resend.sort(([a], [b]) => a - b)) send();
    },

    close() {
      closed = true;
      // 화면에 남은 카드를 지운다(같은 창에서 인격을 바꾸면 화면은 그대로다)
      const cancelled = [...permissions.keys(), ...questions.keys()].sort((a, b) => a - b);
      for (const { settle } of [...permissions.values()]) settle("deny");
      for (const { settle } of [...questions.values()]) settle(undefined);
      for (const id of cancelled) post({ channel: "request:cancel", id });
    },
  };
}

function localCounter(): () => number {
  let last = 0;
  return () => ++last;
}
