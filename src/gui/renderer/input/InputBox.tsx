import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";

import { ATTACHMENT_MAX_PER_MESSAGE, type AttachmentResult } from "../../shared/ipc.js";
import { t, uiText, type UiText } from "../messages.js";
import { imageType, prepareImage, type Attachment } from "./attachments.js";
import { historyNavigator } from "./history.js";
import { convertToPng as convertWithCanvas, type ConvertToPng } from "./imageConvert.js";
import { slashSuggestions } from "./slash.js";

/** 밖에서 입력창으로 되돌리는 말(멈춤 확인으로 거둔 대기 말). 새 객체가 올 때마다 한 번 넣는다 */
export interface RestoredInput {
  text: string;
  files: string[];
  imageIds: string[];
}

export interface InputBoxProps {
  busy: boolean;
  locked: boolean;
  /** 이어가는 중: 쓰기는 되지만 보내지 않는다 */
  blocked?: boolean;
  hint?: "question" | "permission" | "plan";
  queued?: string;
  /** 쓰던 글 뒤에 줄을 바꿔 잇고(명령을 쓰던 중이면 앞에), 첨부는 칩으로 되살린다 */
  restore?: RestoredInput;
  /** 대화에 안내 한 줄을 낸다(되돌리지 못한 그림 장수 등) */
  onNotice?(text: UiText): void;
  /** busy면 부모가 대기 메시지로 들고 있다. */
  onSubmit(text: string, files: string[], imageIds: string[]): void;
  /** undefined = 대기 취소 */
  onEditQueued(text: string | undefined): void;
  onInterrupt(): void;
  /** 거짓이면 Esc로 중단하지 않는다(카드가 떠 있을 때. ■ 버튼은 그대로 중단) */
  interruptOnEscape?: boolean;
  /** 최근 것부터(history[0]이 가장 최근) — 터미널 입력 기록과 같은 순서 */
  history: string[];
  commands: { name: string; description: string }[];
  pathForFile(file: File): string;
  prepareAttachment(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>;
  /** 테스트에서 가짜를 넣는다 */
  convertToPng?: ConvertToPng;
}

const HINT_KEYS = { question: "answerToQuestion", permission: "answerToPermission", plan: "answerToPlan" } as const;

/** 붙여넣은 그림처럼 파일 이름이 없는 칩의 이름 */
const PASTED_IMAGE: UiText = { key: "pastedImage" };

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** 되돌린 글을 쓰던 글과 줄바꿈으로 잇는다. 쓰던 글이 명령이면 되돌린 글을 앞에 둔다 */
function joinRestored(current: string, restored: string): string {
  if (current === "") return restored;
  return current.startsWith("/") ? `${restored}\n${current}` : `${current}\n${restored}`;
}

export function InputBox(props: InputBoxProps) {
  const { busy, locked, hint, queued, history, commands, interruptOnEscape = true, blocked = false } = props;
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [overLimit, setOverLimit] = useState(false);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // 같은 틱에 여러 파일을 더해도 장수를 바로 세게 두는 사본
  const attachmentsRef = useRef<Attachment[]>([]);
  const nextKey = useRef(0);
  const composing = useRef(false);
  const navigator = useRef(historyNavigator(history));
  /** 준비한 그림의 이름·미리보기. 되돌린 그림 칩을 같은 모습으로 다시 그린다 */
  const preparedImages = useRef(new Map<string, { name: UiText; thumb?: string }>());

  useEffect(() => {
    navigator.current = historyNavigator(history);
  }, [history]);

  useEffect(() => {
    if (props.restore !== undefined) restoreInput(props.restore);
    // 되돌릴 말이 새로 올 때만 넣는다
  }, [props.restore]);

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

  const commitAttachments = (next: Attachment[]) => {
    attachmentsRef.current = next;
    setAttachments(next);
  };

  /** 준비 중에 뺀 칩이면 아무것도 바꾸지 않는다 */
  const settle = (key: number, patch: Partial<Attachment>) => {
    commitAttachments(attachmentsRef.current.map((a) => (a.key === key ? { ...a, ...patch } : a)));
  };

  const addImage = (file: File, name: string | undefined) => {
    const images = attachmentsRef.current.filter((a) => a.kind === "image" && a.state !== "failed");
    if (images.length >= ATTACHMENT_MAX_PER_MESSAGE) {
      setOverLimit(true);
      return;
    }
    const key = nextKey.current++;
    commitAttachments([...attachmentsRef.current, { key, name: name ?? PASTED_IMAGE, kind: "image", state: "preparing" }]);
    const deps = { convertToPng: props.convertToPng ?? convertWithCanvas, prepareAttachment: props.prepareAttachment };
    prepareImage(file, name, deps).then(
      (result) => {
        if (result.ok) preparedImages.current.set(result.id, { name: name ?? PASTED_IMAGE, thumb: result.thumb });
        settle(key, result.ok
          ? { state: "ready", id: result.id, thumb: result.thumb }
          : { state: "failed", reason: result.reason });
      },
      () => settle(key, { state: "failed", reason: { key: "imageUnreadable" } }),
    );
  };

  /** 끌어 놓거나 고른 파일: 그림은 준비하고, 그 밖은 경로만 싣는다 */
  const addFiles = (files: Iterable<File>) => {
    for (const file of files) {
      if (imageType(file) !== undefined) {
        addImage(file, file.name);
        continue;
      }
      const path = props.pathForFile(file);
      commitAttachments([...attachmentsRef.current, { key: nextKey.current++, name: baseName(path), kind: "path", state: "ready", path }]);
    }
  };

  /**
   * 되돌린 말: 글은 쓰던 글 뒤에 줄을 바꿔 잇고(쓰던 글이 명령이면 합친 글이 명령으로 읽히지 않게 앞에 둔다),
   * 경로·그림은 칩으로 다시 단다. 그림 장수 상한을 넘는 것은 달지 않고 몇 장인지 알린다
   */
  const restoreInput = (restored: RestoredInput) => {
    if (restored.text !== "") setText((current) => joinRestored(current, restored.text));
    const chips: Attachment[] = restored.files.map((path) => ({
      key: nextKey.current++, name: baseName(path), kind: "path", state: "ready", path,
    }));
    const imageCount = attachmentsRef.current.filter((a) => a.kind === "image" && a.state !== "failed").length;
    const room = Math.max(ATTACHMENT_MAX_PER_MESSAGE - imageCount, 0);
    const dropped = restored.imageIds.length - room;
    if (dropped > 0) props.onNotice?.({ key: "restoreImagesDropped", vars: { count: dropped, max: ATTACHMENT_MAX_PER_MESSAGE } });
    for (const id of restored.imageIds.slice(0, room)) {
      const known = preparedImages.current.get(id);
      chips.push({
        key: nextKey.current++,
        name: known?.name ?? PASTED_IMAGE,
        kind: "image",
        state: "ready",
        id,
        ...(known?.thumb === undefined ? {} : { thumb: known.thumb }),
      });
    }
    if (chips.length > 0) commitAttachments([...attachmentsRef.current, ...chips]);
  };

  const removeAttachment = (key: number) => {
    commitAttachments(attachmentsRef.current.filter((a) => a.key !== key));
    setOverLimit(false);
  };

  // 질문의 답과 명령에는 첨부가 실리지 않으므로 칩을 남긴다
  const carriesAttachments = hint !== "question" && !text.startsWith("/");
  const imageIds = attachments.flatMap((a) => (a.id === undefined ? [] : [a.id]));
  const preparing = attachments.some((a) => a.state === "preparing");
  const empty = text.trim() === "" && !(carriesAttachments && imageIds.length > 0);
  // 준비 중인 그림은 첨부를 싣는 보내기만 막는다(질문의 답·명령은 첨부를 가져가지 않는다)
  const canSend = !blocked && !(preparing && carriesAttachments) && !empty;

  const submit = () => {
    if (!canSend) return;
    if (carriesAttachments) {
      props.onSubmit(text, attachments.flatMap((a) => (a.path === undefined ? [] : [a.path])), imageIds);
      commitAttachments([]);
      setOverLimit(false);
    } else {
      props.onSubmit(text, [], []);
    }
    setText("");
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
    addFiles(Array.from(e.dataTransfer.files));
  };

  // 클립보드 그림의 파일 이름("image.png")은 뜻이 없어 넘기지 않는다
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // 표·문서를 복사하면 글과 그 모습을 그린 그림이 함께 온다. 글이 있으면 글을 붙인다
    if (e.clipboardData.getData("text/plain") !== "") return;
    const images = Array.from(e.clipboardData.files).filter((file) => imageType(file) !== undefined);
    if (images.length === 0) return;
    e.preventDefault();
    for (const image of images) addImage(image, undefined);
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
      {attachments.map((a) => (
        <div className={`input-chip ${a.state}`} key={a.key}>
          {a.thumb !== undefined && <img src={a.thumb} alt="" />}
          <span>{uiText(a.name)}</span>
          {a.state === "preparing" && <span className="input-chip-note">{t("imagePreparing")}</span>}
          {a.reason !== undefined && <span className="input-chip-note">{uiText(a.reason)}</span>}
          <button type="button" aria-label={t("removeFile")} onClick={() => removeAttachment(a.key)}>✕</button>
        </div>
      ))}
      {overLimit && <div className="input-hint" role="status">{t("imageLimit")}</div>}
      {empty && !preparing && attachments.length > 0 && <div className="input-hint">{t("needMessage")}</div>}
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
      <button type="button" className="input-attach" aria-label={t("attachButton")} disabled={locked} onClick={() => picker.current?.click()}>📎</button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          // 비워야 같은 파일을 다시 고를 수 있다
          e.target.value = "";
        }}
      />
      <textarea
        ref={box}
        rows={1}
        value={text}
        disabled={locked}
        placeholder={t("inputPlaceholder")}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCompositionStart={() => { composing.current = true; }}
        // Safari는 compositionend 뒤에 Enter keydown이 오므로 한 틱 늦게 푼다(그 keydown은 keyCode 229)
        onCompositionEnd={() => { setTimeout(() => { composing.current = false; }, 0); }}
      />
      {busy ? (
        <button type="button" className="input-stop" aria-label={t("stop")} onClick={props.onInterrupt}>■</button>
      ) : (
        <button type="button" className="input-send" aria-label={t("send")} disabled={locked || !canSend} onClick={submit}>↑</button>
      )}
    </div>
  );
}
