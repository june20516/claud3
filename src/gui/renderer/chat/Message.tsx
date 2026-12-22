import { useEffect, useState } from "react";

import { Markdown } from "../markdown/Markdown.js";
import { t } from "../messages.js";
import { Monologue } from "./Monologue.js";
import { ToolLine } from "./ToolLine.js";
import type { ChatItem } from "./state.js";

export interface MessageProps {
  item: Extract<ChatItem, { kind: "user" | "persona" }>;
  /** 행동 줄 색 */
  personaColor?: string;
  showThinking: boolean;
  /** 저장해 둔 그림의 data URL. 읽지 못하면 undefined */
  loadThumb?: LoadThumb;
}

export type LoadThumb = (path: string) => Promise<string | undefined>;

function UserImage({ path, loadThumb }: { path: string; loadThumb: LoadThumb }) {
  /** undefined = 읽는 중, null = 없음 */
  const [thumb, setThumb] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    loadThumb(path).then(
      (url) => { if (live) setThumb(url ?? null); },
      () => { if (live) setThumb(null); },
    );
    return () => { live = false; };
  }, [path, loadThumb]);
  if (thumb === undefined) return null;
  if (thumb === null) return <span className="message-image-missing">{t("imageMissing")}</span>;
  return <img className="message-image" src={thumb} alt="" />;
}

/** 사용자 글과 인격 응답(글·혼잣말·도구 블록) 한 항목 */
export function Message({ item, personaColor, showThinking, loadThumb }: MessageProps) {
  if (item.kind === "user") {
    return (
      <div className="message user">
        {item.images !== undefined && loadThumb !== undefined && (
          <div className="message-images">
            {item.images.map((path, index) => <UserImage key={`${path}-${index}`} path={path} loadThumb={loadThumb} />)}
          </div>
        )}
        {item.text !== "" && <div className="message-text">{item.text}</div>}
      </div>
    );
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
