import { useState } from "react";

import { Markdown } from "../markdown/Markdown.js";
import { carryCardTitle, type ChatItem } from "./state.js";

/** 이어받은 글 카드. 접혀 있고, 머리를 누르면 전문이 보인다 */
export function CarryCard({ item }: { item: Extract<ChatItem, { kind: "carryCard" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="carry-card">
      <button type="button" className="carry-card-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {carryCardTitle(item)}
      </button>
      {open && (
        <div className="carry-card-body">
          <Markdown text={item.text} streaming={false} />
        </div>
      )}
    </div>
  );
}
