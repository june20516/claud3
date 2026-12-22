import { Fragment, useEffect, useState, type KeyboardEvent } from "react";

import type { AppApi, ManageState, ShortcutResult } from "../../shared/ipc.js";
import { formatAccelerator, parseAccelerator, type ShortcutAction } from "../../shared/shortcuts.js";
import { t, type MessageKey } from "../messages.js";

const ACTION_LABELS: Record<ShortcutAction, MessageKey> = {
  newConversation: "shortcutNewConversation",
  newWindow: "shortcutNewWindow",
  openProject: "shortcutOpenProject",
  openSessions: "shortcutOpenSessions",
  openManage: "shortcutOpenManage",
  closeWindow: "shortcutCloseWindow",
  quit: "shortcutQuit",
  togglePersonaPanel: "shortcutTogglePersonaPanel",
  toggleSidePanel: "shortcutToggleSidePanel",
  find: "shortcutFind",
  focusInput: "shortcutFocusInput",
  interrupt: "shortcutInterrupt",
  zoomIn: "shortcutZoomIn",
  zoomOut: "shortcutZoomOut",
  zoomReset: "shortcutZoomReset",
  cyclePermissionMode: "shortcutCyclePermissionMode",
};

function keyText(key: string): string {
  return key === "" ? t("shortcutNone") : formatAccelerator(key);
}

/** 겹침: 바꾸려던 동작·키와 그 키를 쓰는 동작 */
interface Conflict {
  action: ShortcutAction;
  key: string;
  with: ShortcutAction;
}

/** 줄 아래 한 줄 안내 */
interface Notice {
  action: ShortcutAction | undefined;
  text: MessageKey;
}

/** 설정 › 단축키(spec 5.5). 줄을 누르면 다음 키를 기록한다 */
export function ShortcutsPage({ api, state }: { api: AppApi; state: ManageState }) {
  const [recording, setRecording] = useState<ShortcutAction | undefined>(undefined);
  const [conflict, setConflict] = useState<Conflict | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);

  // 기록하는 동안 메뉴 단축키가 먼저 먹지 않게 main에 알린다
  useEffect(() => {
    if (recording === undefined) return;
    api.setRecordingShortcut(true).catch(() => undefined);
    return () => { api.setRecordingShortcut(false).catch(() => undefined); };
  }, [api, recording]);

  const handle = (action: ShortcutAction | undefined, task: () => Promise<ShortcutResult>, key?: string): void => {
    task().then(
      (result) => {
        if ("conflict" in result && key !== undefined && action !== undefined) {
          setConflict({ action, key, with: result.conflict });
        } else if ("reject" in result) {
          setNotice({ action, text: "shortcutRejected" });
        } else if ("ok" in result && !result.ok) {
          setNotice({ action, text: "configBroken" });
        }
      },
      () => setNotice({ action, text: "manageFailed" }),
    );
  };

  const start = (action: ShortcutAction): void => {
    setConflict(undefined);
    setNotice(undefined);
    setRecording(action);
  };

  const record = (action: ShortcutAction, event: KeyboardEvent<HTMLButtonElement>): void => {
    if (recording !== action) return;
    event.preventDefault();
    event.stopPropagation();
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (event.key === "Escape" && plain && !event.nativeEvent.isComposing) {
      setRecording(undefined);
      return;
    }
    const parsed = parseAccelerator({
      key: event.key,
      code: event.code,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      isComposing: event.nativeEvent.isComposing,
    });
    // 조합 중이거나 수정키만 눌렀으면 아무 말 없이 계속 기다린다
    if ("ignore" in parsed) return;
    if ("reject" in parsed) {
      setNotice({ action, text: "shortcutRejected" });
      return;
    }
    setNotice(undefined);
    setRecording(undefined);
    handle(action, () => api.setShortcut(action, parsed.key), parsed.key);
  };

  const replace = (current: Conflict): void => {
    setConflict(undefined);
    handle(current.action, () => api.forceShortcut(current.action, current.key));
  };

  const reset = (): void => {
    setConflict(undefined);
    setNotice(undefined);
    api.resetShortcuts().then(
      (result) => { if (!result.ok) setNotice({ action: undefined, text: "configBroken" }); },
      () => setNotice({ action: undefined, text: "manageFailed" }),
    );
  };

  return (
    <div className="manage-page">
      <header className="manage-page-head with-action">
        <div>
          <h1>{t("shortcutsTitle")}</h1>
          <p>{t("shortcutsDesc")}</p>
        </div>
        <button type="button" onClick={reset}>{t("resetToDefault")}</button>
      </header>
      {notice !== undefined && notice.action === undefined && <p className="manage-error" role="status">{t(notice.text)}</p>}
      <section className="manage-card">
        <ul className="manage-shortcuts">
          {state.shortcuts.map((row) => {
            const isRecording = recording === row.action;
            const name = t(ACTION_LABELS[row.action]);
            return (
              <Fragment key={row.action}>
                <li className={`manage-shortcut${isRecording ? " recording" : ""}`}>
                  <button type="button" className="manage-shortcut-row" aria-disabled={row.fixed}
                    onClick={() => { if (!row.fixed) start(row.action); }}
                    onKeyDown={(event) => record(row.action, event)}
                    onBlur={() => { if (isRecording) setRecording(undefined); }}>
                    <span className="manage-shortcut-name">{name}</span>
                    {isRecording ? (
                      <span className="manage-kbd recording">{t("shortcutRecording")}</span>
                    ) : (
                      <kbd className="manage-kbd">{keyText(row.key)}</kbd>
                    )}
                    {row.fixed && <span className="manage-muted">{t("shortcutSystem")}</span>}
                  </button>
                  {!row.fixed && row.key !== row.defaultKey && (
                    <button type="button" className="manage-small"
                      onClick={() => handle(row.action, () => api.setShortcut(row.action, null))}>
                      {t("shortcutDefault", { key: formatAccelerator(row.defaultKey) })}
                    </button>
                  )}
                </li>
                {conflict?.action === row.action && (
                  <li className="manage-shortcut-conflict" role="alert">
                    <span>{t("shortcutConflict", { key: formatAccelerator(conflict.key), action: t(ACTION_LABELS[conflict.with]) })}</span>
                    <button type="button" onClick={() => setConflict(undefined)}>{t("manageCancel")}</button>
                    <button type="button" className="primary" onClick={() => replace(conflict)}>{t("manageChange")}</button>
                  </li>
                )}
                {notice?.action === row.action && (
                  <li className="manage-shortcut-notice" role="status">{t(notice.text)}</li>
                )}
              </Fragment>
            );
          })}
        </ul>
      </section>
      <p className="manage-muted">{t("shortcutCompactNote")}</p>
    </div>
  );
}
