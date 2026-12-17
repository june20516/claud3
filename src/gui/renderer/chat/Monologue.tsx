import { useState } from "react";
import { t } from "../messages.js";

export interface MonologueProps {
  text: string;
  done: boolean;
  showThinking: boolean;
}

/** 문장 끝(`.?!。…`) 뒤 공백이나 줄바꿈으로 나눈 마지막 문장 */
export function lastSentence(text: string): string {
  const sentences = text
    .trim()
    .split(/(?<=[.?!。…])\s+|(?<=[。…])|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
  return sentences.at(-1) ?? "";
}

/** 모델의 혼잣말. 받는 중에는 마지막 문장 한 줄, 끝난 뒤에는 누르면 전체를 보인다. */
export function Monologue({ text, done, showThinking }: MonologueProps) {
  const [expanded, setExpanded] = useState(false);
  if (!showThinking) return null;
  const short = lastSentence(text);
  if (!done) return <div className="monologue">{short}</div>;
  return (
    <button
      type="button"
      className="monologue"
      aria-expanded={expanded}
      title={expanded ? t("monologueCollapse") : t("monologueExpand")}
      onClick={() => setExpanded(!expanded)}
    >
      {expanded ? text : short}
    </button>
  );
}
