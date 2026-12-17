import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { t } from "../messages.js";
import type { SideOpenRequest } from "../side/layout.js";
import type { AgentView } from "../side/state.js";
import { workshopView } from "../side/workshop.js";
import { MOOD_MESSAGE, SdCharacter } from "./SdCharacter.js";

/** 끝난 캐릭터가 사라지기까지 보이는 시간(ms) */
const FADE_MS = 2000;

export interface WorkshopProps {
  agents: AgentView[];
  onOpenSide(request: SideOpenRequest): void;
}

/** 서브에이전트가 일하는 동안 작은 캐릭터로 나란히 서 있는 띠 */
export function Workshop({ agents, onOpenSide }: WorkshopProps) {
  const order = useRef<string[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  // 처음 본 순서. 대화가 reset돼 서브에이전트가 비면 새로 시작한다.
  // 같은 agents로 몇 번 렌더해도 결과가 같아(멱등) StrictMode의 이중 렌더에도 안전하다
  if (agents.length === 0) order.current = [];
  for (const agent of agents) {
    if (!order.current.includes(agent.agentId)) order.current.push(agent.agentId);
  }

  useEffect(() => {
    if (agents.length === 0) {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
      setGone((current) => (current.size === 0 ? current : new Set()));
      return;
    }
    const revived = agents.filter((a) => a.status === "running" && timers.current.has(a.agentId));
    for (const agent of revived) {
      clearTimeout(timers.current.get(agent.agentId));
      timers.current.delete(agent.agentId);
    }
    if (revived.length > 0) {
      setGone((current) => {
        const next = new Set(current);
        for (const agent of revived) next.delete(agent.agentId);
        return next;
      });
    }
    for (const agent of agents) {
      if (agent.status === "running" || timers.current.has(agent.agentId)) continue;
      const timer = setTimeout(() => {
        setGone((current) => new Set(current).add(agent.agentId));
      }, FADE_MS);
      timers.current.set(agent.agentId, timer);
    }
  }, [agents]);

  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  const workers = workshopView(agents, order.current).filter((worker) => !gone.has(worker.agentId));
  const workerCount = workers.length;

  // 띠가 실제로 넘칠 때만 개수를 보인다. 캐릭터 수가 바뀌거나 폭이 바뀌면 다시 잰다
  const strip = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useLayoutEffect(() => {
    const el = strip.current;
    if (el === null) return;
    const measure = () => setOverflowing(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [workerCount]);

  if (workerCount === 0) return null;

  return (
    <div className="workshop" data-testid="workshop">
      <div className="workshop-strip" ref={strip}>
        {workers.map((worker) => (
          <button
            key={worker.agentId}
            type="button"
            className="workshop-worker"
            aria-label={`${worker.label} ${t(MOOD_MESSAGE[worker.mood])}`}
            onClick={() => onOpenSide({ tab: "work", agentId: worker.agentId })}
          >
            <SdCharacter shape={worker.shape} label={worker.label} mood={worker.mood}
              {...(worker.number === undefined ? {} : { number: worker.number })} />
          </button>
        ))}
      </div>
      {overflowing && <span className="workshop-count">{t("workshopCount", { count: workerCount })}</span>}
    </div>
  );
}
