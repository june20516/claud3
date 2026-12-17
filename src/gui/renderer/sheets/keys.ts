import type { KeyboardEvent } from "react";

/** 한글 등 조합 중인 키 입력인지(조합 확정 Enter·Esc를 시트가 가로채지 않게) */
export function isComposing(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/**
 * 카드가 뜰 때 포커스를 가져온다. 다만 입력창(textarea·input)에 쓰는 중이면 두어, 치던 키가 카드의 결정이 되지 않게 한다.
 * 카드 키는 카드에 포커스가 있을 때만 받는다(입력창이 잠긴 시작 질문 시트 등은 포커스를 받는다)
 */
export function focusUnlessTyping(element: HTMLElement | null): void {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) return;
  element?.focus();
}

/** 버튼·select에서 난 키는 그 요소 자체 동작에 맡긴다 */
export function isControlTarget(event: KeyboardEvent): boolean {
  const target = event.target;
  return target instanceof HTMLButtonElement || target instanceof HTMLSelectElement;
}
