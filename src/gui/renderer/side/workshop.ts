import type { AgentView } from "./state.js";

/** SD 캐릭터 모양 수. 한 바퀴 넘으면 번호를 붙인다 */
export const SD_SHAPES = 4;
/** 캐릭터 머리 위에 보이는 맡은 일의 글자 수 */
const LABEL_CHARS = 16;

export interface WorkerView {
  agentId: string;
  shape: number;
  number?: number;
  label: string;
  mood: "working" | "done" | "failed";
}

/**
 * 서브에이전트 목록 → 작업장 캐릭터 목록.
 * `order`는 처음 본 순서로 쌓은 agentId 목록이고, 거기 없는 것은 뒤에 붙는다.
 */
export function workshopView(agents: AgentView[], order: string[]): WorkerView[] {
  const known = new Set(order);
  const sequence = [...order, ...agents.filter((a) => !known.has(a.agentId)).map((a) => a.agentId)];
  const views: WorkerView[] = [];
  sequence.forEach((agentId, index) => {
    const agent = agents.find((a) => a.agentId === agentId);
    if (agent === undefined) return;
    const round = Math.floor(index / SD_SHAPES) + 1;
    views.push({
      agentId,
      shape: index % SD_SHAPES,
      ...(round >= 2 ? { number: round } : {}),
      label: Array.from(agent.description).slice(0, LABEL_CHARS).join(""),
      mood: agent.status === "running" ? "working" : agent.status,
    });
  });
  return views;
}
