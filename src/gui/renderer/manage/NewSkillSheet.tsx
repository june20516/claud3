import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  isSkillDescription,
  isSkillName,
  normalizeSkillDescription,
  type AppApi,
  type SkillCreateResult,
} from "../../shared/ipc.js";
import { t, type MessageKey } from "../messages.js";

/** main과 같은 판정으로 어느 칸이 틀렸는지 고른다. 맞으면 undefined */
function inputError(name: string, description: string): MessageKey | undefined {
  if (!isSkillName(name)) return "skillNameInvalid";
  return isSkillDescription(description) ? undefined : "skillDescriptionInvalid";
}

export interface NewSkillSheetProps {
  api: AppApi;
  onCreated(id: string, name: string): void;
  onClose(): void;
}

/** 새 스킬 시트: 이름(폴더 이름이 된다)과 설명 */
export function NewSkillSheet({ api, onCreated, onClose }: NewSkillSheetProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<MessageKey | undefined>(undefined);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  const normalized = normalizeSkillDescription(description);
  const filled = name !== "" && normalized !== "";

  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || !filled) return;
    const invalid = inputError(name, normalized);
    setFailure(invalid);
    if (invalid !== undefined) return;
    setBusy(true);
    let result: SkillCreateResult;
    try {
      result = await api.createSkill(name, description);
    } catch {
      result = { ok: false, reason: "write" };
    }
    setBusy(false);
    if (result.ok) onCreated(result.id, name);
    else setFailure(result.reason === "exists" ? "skillExists" : "manageFailed");
  };

  return (
    <div className="overlay">
      <form className="sheet" role="dialog" aria-label={t("skillNew")} onSubmit={(event) => void create(event)}
        onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) onClose(); }}>
        <p className="sheet-name">{t("skillNew")}</p>
        <label className="manage-field">
          {t("skillName")}
          <input ref={nameRef} type="text" className="manage-mono" value={name} maxLength={SKILL_NAME_MAX} spellCheck={false}
            placeholder="review-pr" onChange={(event) => { setName(event.target.value); setFailure(undefined); }} />
        </label>
        <label className="manage-field">
          {t("skillDescription")}
          <textarea rows={3} value={description} maxLength={SKILL_DESCRIPTION_MAX} placeholder={t("skillDescriptionHint")}
            onChange={(event) => { setDescription(event.target.value); setFailure(undefined); }} />
        </label>
        {failure !== undefined && <p className="manage-error" role="status">{t(failure)}</p>}
        <div className="sheet-actions">
          <button type="submit" className="primary" disabled={busy || !filled}>{t("skillCreate")}</button>
          <button type="button" disabled={busy} onClick={onClose}>{t("manageCancel")}</button>
        </div>
      </form>
    </div>
  );
}
