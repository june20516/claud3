import type { CSSProperties } from "react";

declare module "react" {
  interface CSSProperties {
    /** 인격 색. styles.css가 팔레트 글자색과 섞어 글자·테두리 색을 정한다 */
    "--persona-color"?: string;
  }
}

/**
 * 인격 색을 인라인 color 대신 CSS 변수로 넘긴다.
 * 인격 색(`personaColor()`, 명도 45% 고정)은 밝기에 따라 바탕과 대비가 모자라므로
 * 실제 색은 styles.css가 `color-mix(in oklab, 인격 색 60%, --c-text)`로 정한다.
 */
export function personaColorStyle(color: string): CSSProperties {
  return { "--persona-color": color };
}
