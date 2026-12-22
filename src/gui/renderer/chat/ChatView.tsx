import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PersonaDisplay } from "../../../persona/display.js";
import { t, uiText } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";
import { CarryCard } from "./CarryCard.js";
import { Message, type LoadThumb } from "./Message.js";
import type { ChatItem, ChatState } from "./state.js";
import { useAutoScroll } from "./useAutoScroll.js";

export interface ChatViewProps {
  items: ChatItem[];
  progress: ChatState["progress"];
  showThinking: boolean;
  persona?: PersonaDisplay;
  /** 스크롤 영역 맨 앞에 붙는 것(접힌 초상화, 빈 화면·오류 화면) */
  leading?: ReactNode;
  onRetry(text: string, imageIds: string[]): void;
  onRetryGreeting(): void;
  loadThumb: LoadThumb;
  /** 이어가는 중의 진행 문구. 턴 진행 줄이 있으면 그것만 보인다 */
  carryLabel?: string;
}

/** 서브에이전트 한 단계 들여쓰기(px) */
const SUBAGENT_INDENT = 16;

const SUBAGENT_STATUS = { running: "toolRunning", done: "toolOk", failed: "toolError" } as const;

/** 토큰·시간을 알 수 없는 이어가기 진행 줄 */
function CarryProgress({ label }: { label: string }) {
  return (
    <div className="chat-progress" role="status">
      <span className="chat-spinner" aria-hidden="true">◐</span>
      <span>{label}</span>
    </div>
  );
}

/** 진행 표시: 처리 중(압축 중), 경과 시간, 토큰. 경과 시간은 1초마다 다시 그린다 */
function Progress({ progress }: { progress: NonNullable<ChatState["progress"]> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - progress.startedAt) / 1000));
  return (
    <div className="chat-progress" role="status">
      <span className="chat-spinner" aria-hidden="true">◐</span>
      <span>{t(progress.compacting ? "progressCompacting" : "progressWorking")}</span>
      <span className="chat-progress-detail">{t("progressDetail", { seconds, tokens: progress.tokens })}</span>
    </div>
  );
}

interface ItemProps {
  item: ChatItem;
  showThinking: boolean;
  persona?: PersonaDisplay;
  onRetry(text: string, imageIds: string[]): void;
  onRetryGreeting(): void;
  loadThumb: LoadThumb;
}

function Item({ item, showThinking, persona, onRetry, onRetryGreeting, loadThumb }: ItemProps) {
  switch (item.kind) {
    case "user":
      return <Message item={item} showThinking={showThinking} loadThumb={loadThumb} />;
    case "persona":
      return (
        <div className="persona-turn">
          {persona !== undefined && (
            <div className="persona-head">
              <span className="persona-head-face" style={personaColorStyle(persona.color)}>{persona.face}</span>
              <span className="persona-head-name">{persona.displayName}</span>
            </div>
          )}
          <Message item={item} showThinking={showThinking} {...(persona === undefined ? {} : { personaColor: persona.color })} />
        </div>
      );
    case "subagent":
      return (
        <div className={`subagent ${item.status}`} style={{ marginLeft: item.depth * SUBAGENT_INDENT }}>
          <span className="subagent-desc">{item.description}</span>
          <span className="subagent-status">{t(SUBAGENT_STATUS[item.status])}</span>
        </div>
      );
    case "todo":
      return <div className="chat-line">{t("todoSummary", { total: item.total, done: item.done })}</div>;
    case "compact":
      return (
        <div className="chat-compact">
          {item.postTokens === undefined
            ? t("compactDoneNoPost", { pre: item.preTokens })
            : t("compactDone", { pre: item.preTokens, post: item.postTokens })}
        </div>
      );
    case "warning":
      return (
        <div className="chat-warning" role="alert">
          <span>{uiText(item.text)}</span>
          {(item.retryText !== undefined || item.retryImageIds !== undefined) && (
            <button type="button" onClick={() => onRetry(item.retryText ?? "", item.retryImageIds ?? [])}>{t("retrySend")}</button>
          )}
          {item.retryGreeting && <button type="button" onClick={onRetryGreeting}>{t("carryRetry")}</button>}
        </div>
      );
    case "print":
      return <pre className="chat-print">{item.text}</pre>;
    case "notice":
      return <div className={`chat-notice ${item.level}`}>{uiText(item.text)}</div>;
    case "questionCancelled":
      return <div className="chat-notice info">{t("questionCancelled")}</div>;
    case "historyDivider":
      return <div className="chat-divider">{t("historyDivider")}</div>;
    case "carryCard":
      return <CarryCard item={item} />;
    case "handoffDivider":
      return <div className="chat-handoff">{t("handoffDivider", { name: item.toDisplayName })}</div>;
  }
}

function itemKey(item: ChatItem, index: number): string {
  if ("id" in item) return item.id;
  if (item.kind === "subagent") return `agent-${item.agentId}`;
  return `${item.kind}-${index}`;
}

/** 가운데 대화 영역. 맨 아래면 새 응답을 따라가고, 위로 올려 읽는 중이면 "새 응답 ↓"을 보인다 */
export function ChatView({ items, progress, showThinking, persona, leading, onRetry, onRetryGreeting, loadThumb, carryLabel }: ChatViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  // 진행 줄이 생기거나 없어질 때도 바닥이면 따라간다
  const { hasNew, scrollToBottom } = useAutoScroll(scroller, [items, progress !== undefined, carryLabel]);
  return (
    <div className="chat-view">
      <div className="chat-scroll" data-testid="chat-scroll" ref={scroller}>
        {leading}
        {items.map((item, index) => (
          <Item key={itemKey(item, index)} item={item} showThinking={showThinking} onRetry={onRetry} onRetryGreeting={onRetryGreeting} loadThumb={loadThumb} {...(persona === undefined ? {} : { persona })} />
        ))}
        {progress !== undefined && <Progress progress={progress} />}
        {progress === undefined && carryLabel !== undefined && <CarryProgress label={carryLabel} />}
      </div>
      {hasNew && (
        <button type="button" className="chat-new" onClick={scrollToBottom}>{t("newResponse")}</button>
      )}
    </div>
  );
}
