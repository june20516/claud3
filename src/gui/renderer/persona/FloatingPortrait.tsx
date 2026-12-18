import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import type { PersonaDisplay } from "../../../persona/display.js";
import { t } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";
import type { SideOpenRequest } from "../side/layout.js";
import type { AgentView } from "../side/state.js";
import { WorkerBadge } from "./WorkerBadge.js";
import {
  SNAP_INSET,
  SNAP_MS,
  clampInto,
  dragPosition,
  fromRatio,
  nextSnapInDirection,
  toRatio,
  type Area,
  type Direction,
  type Point,
  type Size,
} from "./portraitSnap.js";

/** 한 번 누르기를 두 번 누르기와 구분하려고 기다리는 시간 */
export const CLICK_DELAY_MS = 250;
/** 이만큼 넘게 움직여야 끌기로 본다(그 이하는 누르기) */
export const DRAG_THRESHOLD = 4;
/** 화살표 한 번에 옮기는 거리 */
export const KEY_STEP = 16;

const ARROW_DIRECTIONS: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};
const STEP_VECTORS: Record<Direction, Point> = {
  left: { x: -KEY_STEP, y: 0 },
  right: { x: KEY_STEP, y: 0 },
  up: { x: 0, y: -KEY_STEP },
  down: { x: 0, y: KEY_STEP },
};

export interface FloatingPortraitProps {
  display: PersonaDisplay;
  monologueLine?: string;
  showThinking: boolean;
  /** 저장된 위치(0~1 비율) */
  ratio: Point;
  /** 대화 영역. 재기 전이면 undefined(왼쪽 위에 두고 움직이지 않는다) */
  area: Area | undefined;
  /** 놓을 때·키로 옮길 때 새 비율을 넘긴다(저장) */
  onMove(ratio: Point): void;
  /** 패널 펼치기(두 번 누르기·Enter) */
  onExpand(): void;
  agents?: AgentView[];
  onOpenSide?(request: SideOpenRequest): void;
}

interface Press {
  pointerId: number;
  startClient: Point;
  startPos: Point;
  dragging: boolean;
}

interface DragView {
  pos: Point;
  snap?: Point;
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * 대화 영역(main 요소) 크기와 그 기준 입력창(bottom 요소) 위 y를 잰다.
 * ResizeObserver가 있으면 두 요소를, 없으면 창 크기 변화를 본다.
 */
export function useConversationArea(
  mainRef: RefObject<HTMLElement | null>,
  bottomRef: RefObject<HTMLElement | null>,
  active: boolean,
): Area | undefined {
  const [area, setArea] = useState<Area | undefined>(undefined);
  useLayoutEffect(() => {
    if (!active) return;
    const measure = (): void => {
      const main = mainRef.current;
      if (main === null) return;
      const bottom = bottomRef.current;
      const inputTop = bottom === null
        ? main.clientHeight
        : bottom.getBoundingClientRect().top - main.getBoundingClientRect().top;
      const next: Area = { width: main.clientWidth, height: main.clientHeight, inputTop };
      setArea((prev) => (prev !== undefined && prev.width === next.width && prev.height === next.height && prev.inputTop === next.inputTop ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    for (const element of [mainRef.current, bottomRef.current]) {
      if (element !== null) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [mainRef, bottomRef, active]);
  return area;
}

/** 인격 패널을 접었을 때 대화 영역 위에 떠 있는 초상화. 끌어 옮기고 붙는 자리에 끌린다 */
export function FloatingPortrait(props: FloatingPortraitProps) {
  const { display, monologueLine, showThinking, ratio, area, onMove, onExpand, agents = [], onOpenSide } = props;
  const element = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  // 저장을 기다리지 않고 바로 옮겨 보이게 지역 비율을 두고, 밖에서 바뀌면 따른다
  const [localRatio, setLocalRatio] = useState<Point>(ratio);
  const [drag, setDrag] = useState<DragView | undefined>(undefined);
  const [bubbleHidden, setBubbleHidden] = useState(false);
  /** 놓은 직후 붙는 자리로 미끄러지는 동안만 참(창 크기·말풍선 변화 때는 미끄러지지 않게) */
  const [sliding, setSliding] = useState(false);
  const slideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<Press | undefined>(undefined);
  const lastDrag = useRef<DragView | undefined>(undefined);
  const suppressClick = useRef(false);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const { x: ratioX, y: ratioY } = ratio;
  useEffect(() => {
    setLocalRatio((prev) => (prev.x === ratioX && prev.y === ratioY ? prev : { x: ratioX, y: ratioY }));
  }, [ratioX, ratioY]);

  // 말풍선 등으로 크기가 바뀌면 다시 재서 영역 안 자리를 다시 계산한다
  useLayoutEffect(() => {
    const node = element.current;
    if (node === null) return;
    const next = { width: node.offsetWidth, height: node.offsetHeight };
    setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
  });

  useEffect(() => () => {
    clearTimeout(clickTimer.current);
    clearTimeout(slideTimer.current);
  }, []);

  const placed: Point = area === undefined
    ? { x: SNAP_INSET, y: SNAP_INSET }
    : clampInto(fromRatio(localRatio, area, size), area, size);
  const shown = drag?.pos ?? placed;

  const commit = (pos: Point): void => {
    if (area === undefined) return;
    const next = toRatio(pos, area, size);
    setLocalRatio(next);
    onMove(next);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || area === undefined) return;
    // 앞선 끌기를 창 밖에서 놓아 click이 오지 않았으면 남은 막기 표시를 지운다
    suppressClick.current = false;
    press.current = {
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      startPos: placed,
      dragging: false,
    };
    // 창 밖에서 놓아도 pointerup을 받게 잡는다(없는 환경이면 건너뜀)
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // 잡지 못해도 끌기는 된다
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = press.current;
    if (current === undefined || area === undefined) return;
    const dx = event.clientX - current.startClient.x;
    const dy = event.clientY - current.startClient.y;
    if (!current.dragging && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    current.dragging = true;
    const raw = { x: current.startPos.x + dx, y: current.startPos.y + dy };
    const view = dragPosition(raw, area, size, event.altKey);
    lastDrag.current = view;
    setDrag(view);
  };

  const endPress = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = press.current;
    press.current = undefined;
    if (current === undefined) return;
    try {
      if (event.currentTarget.hasPointerCapture?.(current.pointerId)) event.currentTarget.releasePointerCapture(current.pointerId);
    } catch {
      // 이미 풀렸으면 그대로
    }
    if (!current.dragging) return;
    suppressClick.current = true;
    const view = lastDrag.current;
    lastDrag.current = undefined;
    setDrag(undefined);
    if (view === undefined) return;
    // 붙는 자리가 있으면 그 자리로 SNAP_MS 동안 미끄러지고, 없으면 놓은 자리
    clearTimeout(slideTimer.current);
    setSliding(true);
    slideTimer.current = setTimeout(() => {
      slideTimer.current = undefined;
      setSliding(false);
    }, SNAP_MS);
    commit(view.snap ?? view.pos);
  };

  const onClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    clearTimeout(clickTimer.current);
    clickTimer.current = undefined;
    // 두 번째 누름이면 말풍선 토글을 하지 않는다(dblclick이 펼친다)
    if (event.detail >= 2) return;
    clickTimer.current = setTimeout(() => {
      clickTimer.current = undefined;
      setBubbleHidden((hidden) => !hidden);
    }, CLICK_DELAY_MS);
  };

  const onDoubleClick = (): void => {
    clearTimeout(clickTimer.current);
    clickTimer.current = undefined;
    onExpand();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // 배지 버튼 등 안쪽 요소의 키는 그 요소가 처리한다
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onExpand();
      return;
    }
    const direction = ARROW_DIRECTIONS[event.key];
    if (direction === undefined || area === undefined) return;
    event.preventDefault();
    const step = STEP_VECTORS[direction];
    const target = event.shiftKey
      ? nextSnapInDirection(placed, direction, area, size)
      : clampInto({ x: placed.x + step.x, y: placed.y + step.y }, area, size);
    if (target === undefined || samePoint(target, placed)) return;
    commit(target);
  };

  const showBubble = showThinking && monologueLine !== undefined && !bubbleHidden;
  const dragging = drag !== undefined;

  return (
    <>
      {drag?.snap !== undefined && (
        <div className="snap-hint" data-testid="snap-hint" aria-hidden="true"
          style={{ left: `${Math.round(drag.snap.x)}px`, top: `${Math.round(drag.snap.y)}px`, width: `${size.width}px`, height: `${size.height}px` }} />
      )}
      <div
        ref={element}
        className="persona-portrait floating-portrait"
        data-testid="persona-portrait"
        role="button"
        tabIndex={0}
        aria-label={t("portraitLabel", { name: display.displayName })}
        title={display.displayName}
        {...(dragging ? { "data-dragging": "true" } : {})}
        style={{
          ...personaColorStyle(display.color),
          left: `${Math.round(shown.x)}px`,
          top: `${Math.round(shown.y)}px`,
          transition: sliding && !dragging ? `left ${SNAP_MS}ms ease-out, top ${SNAP_MS}ms ease-out` : "none",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onLostPointerCapture={endPress}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      >
        <span className="persona-face">{display.face}</span>
        <span className="persona-initial">{Array.from(display.displayName)[0] ?? ""}</span>
        {showBubble && <span className="persona-bubble" data-testid="monologue-bubble">{monologueLine}</span>}
        {onOpenSide !== undefined && (
          <WorkerBadge count={agents.filter((agent) => agent.status === "running").length} onOpenSide={onOpenSide} />
        )}
      </div>
    </>
  );
}
