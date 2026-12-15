import { ModelCallError } from "../src/harness/model/client.js";
import type { ModelClient, StructuredRequest, StructuredResult } from "../src/harness/model/client.js";

const NO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/** 한 번의 응답: 값을 돌려주거나(`value`), ModelCallError(`failure`)로 실패한다. */
export type FakeReply = { value: unknown; costUsd?: number } | { failure: string; costUsd?: number };

/** 요청을 기록하고, 준비한 응답을 차례로(마지막 응답은 반복해서) 돌려주는 가짜 ModelClient. */
export function fakeModelClient(...replies: FakeReply[]): { client: ModelClient; requests: StructuredRequest[] } {
  const requests: StructuredRequest[] = [];
  const client: ModelClient = {
    async structured(request) {
      requests.push(request);
      const reply = replies[Math.min(requests.length, replies.length) - 1];
      if (reply === undefined) throw new Error("준비한 응답이 없어요");
      const costUsd = reply.costUsd ?? 0.01;
      if ("failure" in reply) throw new ModelCallError(reply.failure, costUsd);
      return { value: reply.value, usage: NO_USAGE, costUsd };
    },
  };
  return { client, requests };
}

/** 요청을 기록하고 끝나지 않는 가짜 ModelClient(중단·시간 제한 확인용). */
export function hangingModelClient(): { client: ModelClient; requests: StructuredRequest[] } {
  const requests: StructuredRequest[] = [];
  const client: ModelClient = {
    structured(request) {
      requests.push(request);
      return new Promise<StructuredResult>(() => {});
    },
  };
  return { client, requests };
}
