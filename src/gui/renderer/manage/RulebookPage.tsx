import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { AppApi, ManageState, RulebookFiles } from "../../shared/ipc.js";
import { formatAccelerator } from "../../shared/shortcuts.js";
import { Markdown } from "../markdown/Markdown.js";
import { t, type MessageKey } from "../messages.js";
import { ChoiceSheet } from "./ChoiceSheet.js";

/** ⌘S. 메뉴 단축키가 이 키를 쓰면 메뉴가 먼저 받으므로 화면은 받지 않는다(버튼만) */
const SAVE_KEY = "CmdOrCtrl+S";

/** 관리 창이 저장 안 한 편집을 지킬 때 부르는 저장. 저장했으면 true(실패·충돌이면 false) */
export type SaveForLeave = () => Promise<boolean>;

export interface RulebookPageProps {
  api: AppApi;
  state: ManageState;
  onDirtyChange(dirty: boolean): void;
  /** 이 화면이 보이는 동안 관리 창이 쓸 저장 함수를 넘긴다(사라지면 undefined) */
  registerSave(save: SaveForLeave | undefined): void;
}

type Doc = { kind: "loading" } | { kind: "error" } | { kind: "ready" };
type Status = "saved" | "failed" | "tooLarge";

const STATUS_TEXT: Record<Status, MessageKey> = {
  saved: "rulebookSaved",
  failed: "manageFailed",
  tooLarge: "rulebookTooLarge",
};

/** 하네스 › 룰북(spec 3c-2a): 앱 전역 룰북 편집·미리보기·저장과 프로젝트별 읽는 파일 목록 */
export function RulebookPage({ api, state, onDirtyChange, registerSave }: RulebookPageProps) {
  const projectId = useId();
  const [doc, setDoc] = useState<Doc>({ kind: "loading" });
  const [text, setText] = useState("");
  /** 마지막으로 읽거나 저장한 글. 지금 글과 다르면 저장 안 됨 */
  const [savedText, setSavedText] = useState("");
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status | undefined>(undefined);
  const [conflict, setConflict] = useState(false);
  const [files, setFiles] = useState<RulebookFiles | undefined>(undefined);
  const [openFailed, setOpenFailed] = useState<ReadonlySet<string>>(new Set());

  // 저장 바탕: 마지막으로 읽거나 저장한 version. ⌘S·관리 창 시트가 지금 글을 읽게 글도 ref에 둔다
  const version = useRef("");
  const textRef = useRef("");
  const savingRef = useRef(false);
  const filesGeneration = useRef(0);
  const selectedProject = useRef<string | undefined>(undefined);

  const dirty = doc.kind === "ready" && text !== savedText;

  const load = useCallback(async (): Promise<void> => {
    setDoc({ kind: "loading" });
    let result: Awaited<ReturnType<AppApi["readRulebook"]>>;
    try {
      result = await api.readRulebook();
    } catch {
      result = { error: "read" };
    }
    if ("error" in result) {
      setDoc({ kind: "error" });
      return;
    }
    version.current = result.version;
    textRef.current = result.text;
    setText(result.text);
    setSavedText(result.text);
    setStatus(undefined);
    setDoc({ kind: "ready" });
  }, [api]);

  const loadFiles = useCallback(
    async (projectPath?: string): Promise<void> => {
      // 늦게 온 옛 목록이 나중 고르기를 덮지 않게 가장 최근 요청만 반영한다
      const generation = ++filesGeneration.current;
      let result: RulebookFiles;
      try {
        result = await api.rulebookFiles(projectPath);
      } catch {
        result = { error: "read" };
      }
      if (generation !== filesGeneration.current) return;
      if (!("error" in result)) selectedProject.current = result.selected;
      setOpenFailed(new Set());
      setFiles(result);
    },
    [api],
  );

  useEffect(() => {
    void load();
    void loadFiles();
  }, [load, loadFiles]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  // 화면을 떠나면(버리기 뒤 등) 저장 안 한 편집도 없다
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (savingRef.current) return false;
      const sent = textRef.current;
      savingRef.current = true;
      setSaving(true);
      setStatus(undefined);
      let result: Awaited<ReturnType<AppApi["saveRulebook"]>>;
      try {
        result = await api.saveRulebook(sent, version.current, force);
      } catch {
        result = { ok: false, reason: "write" };
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
      if (result.ok) {
        version.current = result.version;
        setSavedText(sent);
        setConflict(false);
        setStatus("saved");
        void loadFiles(selectedProject.current);
        return true;
      }
      if (result.reason === "conflict") setConflict(true);
      else setStatus(result.reason === "tooLarge" ? "tooLarge" : "failed");
      return false;
    },
    [api, loadFiles],
  );

  useEffect(() => {
    if (doc.kind !== "ready") return undefined;
    registerSave(() => save());
    return () => registerSave(undefined);
  }, [doc.kind, registerSave, save]);

  const menuOwnsSave = state.shortcuts.some((row) => row.key === SAVE_KEY);
  useEffect(() => {
    if (menuOwnsSave || doc.kind !== "ready") return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.code !== "KeyS") return;
      event.preventDefault();
      if (!conflict) void save();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOwnsSave, doc.kind, conflict, save]);

  const change = (next: string): void => {
    textRef.current = next;
    setText(next);
    setStatus(undefined);
  };

  const open = async (path: string): Promise<void> => {
    let opened: boolean;
    try {
      opened = await api.openRulebookFile(path);
    } catch {
      opened = false;
    }
    setOpenFailed((current) => {
      const next = new Set(current);
      if (opened) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const statusLine = (): string | undefined => {
    if (saving) return t("rulebookSaving");
    if (status === "failed" || status === "tooLarge") return t(STATUS_TEXT[status]);
    if (dirty) return t("rulebookUnsaved");
    return status === undefined ? undefined : t(STATUS_TEXT[status]);
  };

  const saveTitle = menuOwnsSave ? t("manageSave") : t("rulebookSaveKey", { key: formatAccelerator(SAVE_KEY) });
  const line = statusLine();

  return (
    <div className="manage-page wide">
      <header className="manage-page-head">
        <h1>{t("manageNavRulebook")}</h1>
        <p>{t("rulebookDesc")}</p>
      </header>

      <section className="manage-card">
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("rulebookGlobal")}</div>
          </div>
          {doc.kind === "ready" && (
            <>
              <div className="manage-segmented" role="radiogroup" aria-label={t("rulebookModeLabel")}>
                {(["edit", "preview"] as const).map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={mode === value}
                    className={mode === value ? "selected" : undefined} onClick={() => setMode(value)}>
                    {t(value === "edit" ? "rulebookEdit" : "rulebookPreview")}
                  </button>
                ))}
              </div>
              <button type="button" className="primary" title={saveTitle} disabled={saving}
                onClick={() => void save()}>
                {t("manageSave")}
              </button>
            </>
          )}
        </div>
        {doc.kind === "error" && (
          <div className="manage-row">
            <p className="manage-error" role="status">{t("rulebookReadFailed")}</p>
            <span className="manage-spacer" />
            <button type="button" onClick={() => void load()}>{t("rulebookRetry")}</button>
          </div>
        )}
        {doc.kind === "ready" && (
          <div className="manage-rulebook-body">
            {mode === "edit" ? (
              <textarea className="manage-rulebook-editor" aria-label={t("rulebookEditorLabel")} value={text}
                placeholder={t("rulebookPlaceholder")} spellCheck={false}
                onChange={(event) => change(event.target.value)} />
            ) : (
              <div className="manage-rulebook-preview">
                {text.trim() === "" ? <p className="manage-muted">{t("rulebookEmpty")}</p> : <Markdown text={text} />}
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

      <section className="manage-card">
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("rulebookFilesTitle")}</div>
          </div>
          {files !== undefined && !("error" in files) && (
            files.projects.length === 0 ? (
              <span className="manage-muted">{t("rulebookNoProjects")}</span>
            ) : (
              <>
                <label htmlFor={projectId} className="manage-muted">{t("rulebookProject")}</label>
                <select id={projectId} value={files.selected ?? ""}
                  onChange={(event) => void loadFiles(event.target.value)}>
                  {files.projects.map((project) => (
                    <option key={project.path} value={project.path}>{project.label}</option>
                  ))}
                </select>
              </>
            )
          )}
        </div>
        {files !== undefined && "error" in files && (
          <p className="manage-error manage-pad" role="status">{t("rulebookFilesFailed")}</p>
        )}
        {files !== undefined && !("error" in files) && (
          <ol className="manage-rulebook-files" aria-label={t("rulebookFilesTitle")}>
            {files.files.map((file, index) => (
              <li key={file.path} className="manage-row">
                <span className="manage-rulebook-index">{index + 1}</span>
                <div className="manage-row-text">
                  {file.kind === "global" ? (
                    <div className="manage-row-title">
                      <span>{t("rulebookGlobal")}</span>
                      {file.empty && <span className="manage-muted">{t("rulebookEmpty")}</span>}
                    </div>
                  ) : null}
                  <div className={file.kind === "global" ? "manage-row-desc manage-mono" : "manage-mono"}>{file.display}</div>
                </div>
                {openFailed.has(file.path) && <span className="manage-bad manage-muted">{t("rulebookOpenFailed")}</span>}
                <button type="button" className="manage-small" aria-label={t("rulebookOpenFile", { path: file.display })}
                  onClick={() => void open(file.path)}>
                  {t("rulebookOpen")}
                </button>
              </li>
            ))}
          </ol>
        )}
        <div className="manage-card-foot">{t("rulebookSubdirNote")}</div>
      </section>

      {conflict && (
        <ChoiceSheet text={t("rulebookConflict")} busy={saving}
          choices={[
            { label: t("rulebookOverwrite"), danger: true, onClick: () => void save(true) },
            {
              label: t("rulebookReload"),
              onClick: () => {
                setConflict(false);
                void load();
              },
            },
          ]}
          onCancel={() => setConflict(false)} />
      )}
    </div>
  );
}
