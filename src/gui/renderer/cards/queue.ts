import type { PermissionCardRequest, QuestionCardRequest } from "../../shared/ipc.js";

/** 기다리는 요청. kind로 request 모양이 정해진다 */
export type PendingRequest =
  | { id: number; kind: "permission" | "plan"; request: PermissionCardRequest }
  | { id: number; kind: "question"; request: QuestionCardRequest };

export type RequestAction = { type: "add"; item: PendingRequest } | { type: "remove"; id: number };

/** 기다리는 요청 목록. 도착 순서를 지키고, 없어진 요청만 뺀다 */
export function reduceRequests(list: PendingRequest[], action: RequestAction): PendingRequest[] {
  if (action.type === "add") return [...list, action.item];
  return list.filter((item) => item.id !== action.id);
}

/** 권한 요청에 plan 필드가 있으면 계획 승인이다 */
export function kindOfPermission(request: PermissionCardRequest): "permission" | "plan" {
  return request.plan === undefined ? "permission" : "plan";
}

/** 요청 목록을 들고 있는 작은 저장소(값을 바꾸지 않고 reduceRequests를 거친다) */
export function createRequestQueue() {
  let list: PendingRequest[] = [];
  return {
    add(item: PendingRequest): void { list = reduceRequests(list, { type: "add", item }); },
    remove(id: number): void { list = reduceRequests(list, { type: "remove", id }); },
    items(): readonly PendingRequest[] { return list; },
  };
}
