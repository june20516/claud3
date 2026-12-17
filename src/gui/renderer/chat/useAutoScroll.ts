import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 바닥에서 이 거리(px) 안이면 맨 아래로 보고 새 응답을 따라간다 */
export const STICK_DISTANCE = 40;

function nearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_DISTANCE;
}

/**
 * 대화 영역 자동 스크롤. 맨 아래(40px 안)에 있으면 `deps` 값 중 하나가 바뀔 때 따라가고,
 * 위로 올려 읽는 중이면 따라가지 않고 `hasNew`를 켠다.
 */
export function useAutoScroll(ref: RefObject<HTMLElement | null>, deps: readonly unknown[]): {
  hasNew: boolean;
  scrollToBottom(): void;
} {
  const stick = useRef(true);
  const [hasNew, setHasNew] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const onScroll = (): void => {
      stick.current = nearBottom(el);
      if (stick.current) setHasNew(false);
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, [ref]);

  // 그린 직후(화면에 보이기 전) 바닥으로 옮겨 깜빡임이 없게 한다
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else setHasNew(true);
    // deps는 호출하는 쪽이 늘 같은 길이로 준다
  }, [ref, ...deps]);

  const scrollToBottom = useCallback((): void => {
    const el = ref.current;
    if (el === null) return;
    el.scrollTop = el.scrollHeight;
    stick.current = true;
    setHasNew(false);
  }, [ref]);

  return { hasNew, scrollToBottom };
}
