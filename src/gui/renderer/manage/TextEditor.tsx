import { useState, type ReactNode } from "react";

import { formatAccelerator } from "../../shared/shortcuts.js";
import { Markdown } from "../markdown/Markdown.js";
import { t, type MessageKey } from "../messages.js";
import { ChoiceSheet } from "./ChoiceSheet.js";
import { SAVE_KEY, useTextEditor, type TextEditorOptions, type TextEditorStatus } from "./useTextEditor.js";

const STATUS_TEXT: Record<TextEditorStatus, MessageKey> = {
  saved: "rulebookSaved",
  failed: "manageFailed",
  tooLarge: "rulebookTooLarge",
};

export interface TextEditorProps extends TextEditorOptions {
  /** 머리 줄 왼쪽(제목이나 파일 고르기) */
  lead: ReactNode;
  /** 편집칸의 접근성 이름 */
  label: string;
  placeholder?: string;
  /** 읽지 못했을 때의 문구 */
  readFailedText: string;
  /** 미리보기에 그릴 마크다운. 없으면 미리보기를 두지 않는다 */
  preview?(text: string): string;
  /** 앱 종료 중: 편집칸을 읽기 전용으로 둔다 */
  locked: boolean;
}

/** 글 파일 편집 카드: 편집·미리보기, 저장, 상태 줄, 충돌 시트 */
export function TextEditor({ lead, label, placeholder, readFailedText, preview, locked, ...options }: TextEditorProps) {
  const editor = useTextEditor(options);
  const { doc, text, dirty, saving, status, conflict, menuOwnsSave } = editor;
  const [mode, setMode] = useState<"edit" | "preview">("edit");

  const errorText = (): string | undefined => {
    if (doc.kind !== "error") return undefined;
    if (doc.error === "binary") return t("textBinary");
    return doc.error === "tooLarge" ? t("textTooLarge") : readFailedText;
  };
  const statusLine = (): string | undefined => {
    if (saving) return t("rulebookSaving");
    if (status === "failed" || status === "tooLarge") return t(STATUS_TEXT[status]);
    if (dirty) return t("rulebookUnsaved");
    return status === undefined ? undefined : t(STATUS_TEXT[status]);
  };

  const saveTitle = menuOwnsSave ? t("manageSave") : t("rulebookSaveKey", { key: formatAccelerator(SAVE_KEY) });
  const line = statusLine();
  const markdown = mode === "preview" ? (preview?.(text) ?? "") : "";

  return (
    <>
      <section className="manage-card">
        <div className="manage-row">
          {lead}
          {doc.kind === "ready" && preview !== undefined && (
            <div className="manage-segmented" role="radiogroup" aria-label={t("rulebookModeLabel")}>
              {(["edit", "preview"] as const).map((value) => (
                <button key={value} type="button" role="radio" aria-checked={mode === value}
                  className={mode === value ? "selected" : undefined} onClick={() => setMode(value)}>
                  {t(value === "edit" ? "rulebookEdit" : "rulebookPreview")}
                </button>
              ))}
            </div>
          )}
          {doc.kind === "ready" && !options.readOnly && (
            <button type="button" className="primary" title={saveTitle} disabled={saving}
              onClick={() => void editor.save()}>
              {t("manageSave")}
            </button>
          )}
        </div>
        {doc.kind === "error" && (
          <div className="manage-row">
            <p className="manage-error" role="status">{errorText()}</p>
            <span className="manage-spacer" />
            {doc.error === "read" && <button type="button" onClick={editor.reload}>{t("rulebookRetry")}</button>}
          </div>
        )}
        {doc.kind === "ready" && (
          <div className="manage-rulebook-body">
            {mode === "edit" ? (
              <textarea className="manage-rulebook-editor" aria-label={label} value={text}
                readOnly={locked || options.readOnly} placeholder={placeholder} spellCheck={false}
                onChange={(event) => editor.change(event.target.value)} />
            ) : (
              <div className="manage-rulebook-preview">
                {markdown.trim() === "" ? <p className="manage-muted">{t("rulebookEmpty")}</p> : <Markdown text={markdown} />}
              </div>
            )}
          </div>
        )}
        {doc.kind === "ready" && line !== undefined && (
          <div className="manage-card-foot" role="status"
            title={status === "saved" && !dirty ? t("rulebookSavedHint") : undefined}>
            <span className={status === "failed" || status === "tooLarge" ? "manage-bad" : undefined}>{line}</span>
          </div>
        )}
      </section>

      {conflict && (
        <ChoiceSheet text={t("rulebookConflict")} busy={saving}
          choices={[
            { label: t("rulebookOverwrite"), danger: true, onClick: () => void editor.save(true) },
            { label: t("rulebookReload"), onClick: editor.reload },
          ]}
          onCancel={editor.closeConflict} />
      )}
    </>
  );
}
