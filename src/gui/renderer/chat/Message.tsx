import { Markdown } from "../markdown/Markdown.js";
import { Monologue } from "./Monologue.js";
import { ToolLine } from "./ToolLine.js";
import type { ChatItem } from "./state.js";

export interface MessageProps {
  item: Extract<ChatItem, { kind: "user" | "persona" }>;
  /** 행동 줄 색 */
  personaColor?: string;
  showThinking: boolean;
}

/** 사용자 글과 인격 응답(글·혼잣말·도구 블록) 한 항목 */
export function Message({ item, personaColor, showThinking }: MessageProps) {
  if (item.kind === "user") {
    return <div className="message user">{item.text}</div>;
  }
  return (
    <div className="message persona">
      {item.blocks.map((block, index) => {
        switch (block.kind) {
          case "text":
            return (
              <Markdown
                key={index}
                text={block.text}
                streaming={item.streaming && index === item.blocks.length - 1}
                {...(personaColor === undefined ? {} : { personaColor })}
              />
            );
          case "monologue":
            return <Monologue key={index} text={block.text} done={block.done} showThinking={showThinking} />;
          case "tools":
            return <ToolLine key={index} tools={block.tools} />;
        }
      })}
    </div>
  );
}
