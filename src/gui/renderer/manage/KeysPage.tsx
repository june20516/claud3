import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { KeyKind } from "../../../auth.js";
import type { AppApi, AppKeyChoice, KeyErrorCode, KeyStatus, ManageState } from "../../shared/ipc.js";
import { t, type MessageKey } from "../messages.js";
import { isComposing } from "../sheets/keys.js";
import { ConfirmSheet } from "./ConfirmSheet.js";
import { formatDateKey } from "./format.js";

const KEY_ERRORS: Record<KeyErrorCode, MessageKey> = {
  invalid: "keyErrorInvalid",
  keychain: "keyErrorKeychain",
  configBroken: "keyErrorConfigBroken",
  configWrite: "keyErrorConfigWrite",
};

const CHECK_TEXT: Record<NonNullable<KeyStatus["check"]>, MessageKey> = {
  ok: "keyCheckOk",
  unauthorized: "keyCheckUnauthorized",
  failed: "keyCheckFailed",
};

/** 키가 바뀌지 않은 실패(입력칸을 그대로 둔다) */
const KEPT_INPUT_ERRORS: readonly KeyErrorCode[] = ["invalid", "keychain"];

interface KeyCardProps {
  api: AppApi;
  kind: KeyKind;
  status: KeyStatus;
  /** 카드 아래 줄(Admin 키의 앱 키 ID) */
  footer?: ReactNode;
}

/** 키 한 종류 카드. 키 값은 입력칸(DOM)에만 두고 React 상태에 담지 않는다. 저장되면 바로 비운다 */
function KeyCard({ api, kind, status, footer }: KeyCardProps) {
  const titleId = useId();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<MessageKey | undefined>(undefined);

  useEffect(() => { if (editing) input.current?.focus(); }, [editing]);

  const clearInput = (): void => {
    if (input.current !== null) input.current.value = "";
  };

  const run = async (task: () => Promise<KeyStatus>): Promise<KeyStatus | undefined> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await task();
      if (result.error !== undefined) setError(KEY_ERRORS[result.error]);
      return result;
    } catch {
      setError("manageFailed");
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    const value = input.current?.value ?? "";
    if (value.trim() === "" || busy) return;
    const result = await run(() => api.saveKey(kind, value));
    if (result === undefined || (result.error !== undefined && KEPT_INPUT_ERRORS.includes(result.error))) return;
    clearInput();
    setEditing(false);
  };

  const cancel = (): void => {
    clearInput();
    setEditing(false);
    setError(undefined);
  };

  const remove = async (): Promise<void> => {
    setConfirming(false);
    await run(() => api.deleteKey(kind));
  };

  const title = kind === "api" ? t("apiKeyTitle") : t("adminKeyTitle");
  return (
    <section className="manage-card" aria-labelledby={titleId}>
      <div className="manage-key-head">
        <div className="manage-row-text">
          <div className="manage-row-title">
            <span id={titleId}>{title}</span>
            {kind === "admin" && <span className="manage-optional">{t("keyOptional")}</span>}
          </div>
          <div className="manage-row-desc">{kind === "api" ? t("apiKeyDesc") : t("adminKeyDesc")}</div>
          <div className="manage-key-status">
            <span className={`manage-pill${status.registered ? " on" : ""}`}>
              {status.registered ? t("keyRegistered") : t("keyMissing")}
            </span>
            {status.registered && status.changedOn !== undefined && (
              <span>{t("keyChangedOn", { date: formatDateKey(status.changedOn) })}</span>
            )}
            {status.registered && status.check !== undefined && (
              <>
                <span>·</span>
                <span className={status.check === "ok" ? "manage-ok" : "manage-bad"}>{t(CHECK_TEXT[status.check])}</span>
              </>
            )}
            {!status.registered && kind === "admin" && <span>{t("adminMissingNote")}</span>}
          </div>
        </div>
        <div className="manage-actions">
          {status.registered ? (
            <>
              <button type="button" disabled={busy} onClick={() => void run(() => api.checkKey(kind))}>{t("keyCheck")}</button>
              <button type="button" disabled={busy} onClick={() => setEditing(true)}>{t("keyChange")}</button>
              <button type="button" className="danger" disabled={busy} onClick={() => setConfirming(true)}>{t("keyDelete")}</button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => setEditing(true)}>{t("keyRegister")}</button>
          )}
        </div>
      </div>
      {editing && (
        <div className="manage-key-editor">
          <label htmlFor={inputId}>{kind === "api" ? t("keyNewApi") : t("keyNewAdmin")}</label>
          <div className="manage-key-input">
            <input id={inputId} ref={input} type="password" autoComplete="off" spellCheck={false}
              onKeyDown={(event) => {
                if (isComposing(event)) return;
                if (event.key === "Enter") void save();
                if (event.key === "Escape") cancel();
              }} />
            <button type="button" disabled={busy} onClick={cancel}>{t("manageCancel")}</button>
            <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{t("manageSave")}</button>
          </div>
          <div className="manage-row-desc">{t("keySaveNote")}</div>
        </div>
      )}
      {error !== undefined && <p className="manage-error" role="status">{t(error)}</p>}
      {footer}
      {confirming && (
        <ConfirmSheet
          text={kind === "api" ? t("keyDeleteConfirmApi") : t("keyDeleteConfirmAdmin")}
          confirmLabel={t("keyDelete")}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)} />
      )}
    </section>
  );
}

/** 앱 키 ID를 고르는 시트(이름·hint·만든 날) */
function AppKeySheet({ api, onClose }: { api: AppApi; onClose(): void }) {
  const [choices, setChoices] = useState<AppKeyChoice[] | undefined>(undefined);
  const [error, setError] = useState<MessageKey | undefined>(undefined);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // 시트 안에 포커스가 있어야 Esc로 닫힌다
  useEffect(() => { cancelRef.current?.focus(); }, []);

  useEffect(() => {
    let alive = true;
    api.listAppKeys().then(
      (list) => { if (alive) setChoices(list); },
      () => { if (alive) setError("appKeyListFailed"); },
    );
    return () => { alive = false; };
  }, [api]);

  const choose = async (id: string): Promise<void> => {
    try {
      await api.setAppKeyId(id);
      onClose();
    } catch {
      setError("manageFailed");
    }
  };

  return (
    <div className="overlay">
      <div className="sheet" role="dialog" aria-label={t("appKeyChooseTitle")}
        onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
        <p className="sheet-name">{t("appKeyChooseTitle")}</p>
        {choices !== undefined && choices.length === 0 && <p className="sheet-note">{t("appKeyListEmpty")}</p>}
        {choices !== undefined && choices.length > 0 && (
          <ul className="sheet-list">
            {choices.map((choice) => (
              <li key={choice.id}>
                <button type="button" className="sheet-item" onClick={() => void choose(choice.id)}>
                  <span className="sheet-name">{choice.name}</span>
                  <span className="manage-mono">{choice.hint}</span>
                  <span className="sheet-summary">{t("appKeyCreated", { date: formatDateKey(choice.createdAt.slice(0, 10)) })}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error !== undefined && <p className="manage-error">{t(error)}</p>}
        <div className="sheet-actions">
          <button type="button" ref={cancelRef} onClick={onClose}>{t("manageCancel")}</button>
        </div>
      </div>
    </div>
  );
}

/** 설정 › 연동과 키(spec 5.1) */
export function KeysPage({ api, state }: { api: AppApi; state: ManageState }) {
  const [choosing, setChoosing] = useState(false);
  const { api: apiKey, admin, apiKeyId } = state.keys;

  const appKeyRow = (
    <div className="manage-card-foot">
      <span>{t("appKeyId")}</span>
      <span className="manage-mono">{apiKeyId ?? "—"}</span>
      <span className="manage-spacer" />
      {!admin.registered && <span>{t("appKeyAuto")}</span>}
      {admin.registered && state.sync.state === "needsKeyChoice" && (
        <button type="button" onClick={() => setChoosing(true)}>{t("appKeyChoose")}</button>
      )}
    </div>
  );

  return (
    <div className="manage-page">
      <header className="manage-page-head">
        <h1>{t("keysTitle")}</h1>
        <p>{t("keysDesc")}</p>
      </header>
      <KeyCard api={api} kind="api" status={apiKey} />
      <KeyCard api={api} kind="admin" status={admin} footer={appKeyRow} />
      {choosing && <AppKeySheet api={api} onClose={() => setChoosing(false)} />}
    </div>
  );
}
