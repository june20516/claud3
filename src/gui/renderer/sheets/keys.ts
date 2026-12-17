import type { KeyboardEvent } from "react";

/** 한글 등 조합 중인 키 입력인지(조합 확정 Enter·Esc를 시트가 가로채지 않게) */
export function isComposing(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** 버튼·select에서 난 키는 그 요소 자체 동작에 맡긴다 */
export function isControlTarget(event: KeyboardEvent): boolean {
  const target = event.target;
  return target instanceof HTMLButtonElement || target instanceof HTMLSelectElement;
}
