import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { t } from "../messages.js";
import { historyNavigator } from "./history.js";
import { isImagePath, slashSuggestions } from "./slash.js";

export interface InputBoxProps {
  busy: boolean;
  locked: boolean;
  /** 이어가는 중: 쓰기는 되지만 보내지 않는다 */
  blocked?: boolean;
  hint?: "question" | "permission" | "plan";
  queued?: string;
  /** busy면 부모가 대기 메시지로 들고 있다. */
  onSubmit(text: string, files: string[]): void;
  /** undefined = 대기 취소 */
  onEditQueued(text: string | undefined): void;
  onInterrupt(): void;
  /** 거짓이면 Esc로 중단하지 않는다(카드가 떠 있을 때. ■ 버튼은 그대로 중단) */
  interruptOnEscape?: boolean;
  /** 최근 것부터(history[0]이 가장 최근) — 터미널 입력 기록과 같은 순서 */
  history: string[];
  commands: { name: string; description: string }[];
  pathForFile(file: File): string;
}

interface Attachment {
  path: string;
  name: string;
  image: boolean;
}

const HINT_KEYS = { question: "answerToQuestion", permission: "answerToPermission", plan: "answerToPlan" } as const;

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function InputBox(props: InputBoxProps) {
  const { busy, locked, hint, queued, history, commands, interruptOnEscape = true, blocked = false } = props;
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const navigator = useRef(historyNavigator(history));

  useEffect(() => {
    navigator.current = historyNavigator(history);
  }, [history]);

  // 내용에 맞춰 높이를 늘린다
  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const suggestions = dismissed ? [] : slashSuggestions(text, commands);
  const current = Math.min(selected, Math.max(suggestions.length - 1, 0));

  const change = (value: string) => {
    setText(value);
    setSelected(0);
    setDismissed(false);
  };

  const pick = (name: string) => {
    change(`/${name} `);
  };

  const submit = () => {
    if (blocked || text.trim() === "") return;
    props.onSubmit(text, attachments.filter((a) => !a.image).map((a) => a.path));
    setText("");
    setAttachments([]);
    navigator.current.reset();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 한글 등 조합 중의 Enter는 글자를 확정할 뿐이다. 브라우저마다 신호가 달라 셋 다 본다.
    if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return;
    const el = e.currentTarget;
    if (suggestions.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setSelected((current + step + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && text.trim() !== `/${suggestions[current].name}`)) {
        e.preventDefault();
        pick(suggestions[current].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (e.key === "Escape" && busy && interruptOnEscape) {
      e.preventDefault();
      props.onInterrupt();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    const noSelection = el.selectionStart === el.selectionEnd;
    if (e.key === "ArrowUp" && noSelection && !el.value.slice(0, el.selectionStart).includes("\n")) {
      const prev = navigator.current.up(text);
      if (prev !== undefined) {
        e.preventDefault();
        change(prev);
      }
    } else if (e.key === "ArrowDown" && noSelection && !el.value.slice(el.selectionEnd).includes("\n")) {
      const next = navigator.current.down(text);
      if (next !== undefined) {
        e.preventDefault();
        change(next);
      }
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (locked) return;
    const added = Array.from(e.dataTransfer.files).map((file): Attachment => {
      const path = props.pathForFile(file);
      return { path, name: baseName(path), image: isImagePath(path) };
    });
    setAttachments((prev) => [...prev, ...added]);
  };

  return (
    <div className="input-box" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {hint !== undefined && <div className="input-hint">{t(HINT_KEYS[hint])}</div>}
      {blocked && <div className="input-hint">{t("carrying")}</div>}
      {queued !== undefined && (
        <div className="input-chip queued">
          <span>{t("queuedLabel")}</span>
          <span>{queued}</span>
          <button type="button" aria-label={t("cancelQueued")} onClick={() => props.onEditQueued(undefined)}>✕</button>
        </div>
      )}
      {attachments.map((a, i) => (
        <div className="input-chip" key={`${a.path}-${i}`}>
          <span>{a.name}</span>
          {a.image && <span className="input-chip-note">{t("imageNotYet")}</span>}
          <button
            type="button"
            aria-label={t("removeFile")}
            onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
          >✕</button>
        </div>
      ))}
      {text.trim() === "" && attachments.length > 0 && <div className="input-hint">{t("needMessage")}</div>}
      {suggestions.length > 0 && (
        <ul className="slash-list" role="listbox">
          {suggestions.map((c, i) => (
            <li
              key={c.name}
              role="option"
              data-name={c.name}
              aria-selected={i === current}
              className={i === current ? "selected" : undefined}
              onMouseDown={(e) => { e.preventDefault(); pick(c.name); }}
            >
              <span className="slash-name">{c.name}</span> <span className="slash-desc">{c.description}</span>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={box}
        rows={1}
        value={text}
        disabled={locked}
        placeholder={t("inputPlaceholder")}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => { composing.current = true; }}
        // Safari는 compositionend 뒤에 Enter keydown이 오므로 한 틱 늦게 푼다(그 keydown은 keyCode 229)
        onCompositionEnd={() => { setTimeout(() => { composing.current = false; }, 0); }}
      />
      {busy ? (
        <button type="button" className="input-stop" aria-label={t("stop")} onClick={props.onInterrupt}>■</button>
      ) : (
        <button type="button" className="input-send" aria-label={t("send")} disabled={locked || blocked || text.trim() === ""} onClick={submit}>↑</button>
      )}
    </div>
  );
}
