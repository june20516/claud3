import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { AppApi, ManageState, RulebookFiles } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { TextEditor } from "./TextEditor.js";
import type { SaveForLeave } from "./useTextEditor.js";

export interface RulebookPageProps {
  api: AppApi;
  state: ManageState;
  /** 앱 종료 중: 편집칸을 읽기 전용으로 둔다 */
  locked?: boolean;
  onDirtyChange(dirty: boolean): void;
  /** 이 화면이 보이는 동안 관리 창이 쓸 저장 함수를 넘긴다(사라지면 undefined) */
  registerSave(save: SaveForLeave | undefined): void;
}

const wholeText = (text: string): string => text;

/** 하네스 › 룰북(spec 3c-2a): 앱 전역 룰북 편집·미리보기·저장과 프로젝트별 읽는 파일 목록 */
export function RulebookPage({ api, state, locked = false, onDirtyChange, registerSave }: RulebookPageProps) {
  const projectId = useId();
  const [files, setFiles] = useState<RulebookFiles | undefined>(undefined);
  const [openFailed, setOpenFailed] = useState<ReadonlySet<string>>(new Set());

  const filesGeneration = useRef(0);
  const selectedProject = useRef<string | undefined>(undefined);

  const read = useCallback(() => api.readRulebook(), [api]);
  const write = useCallback(
    (text: string, baseVersion: string, force: boolean) => api.saveRulebook(text, baseVersion, force),
    [api],
  );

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
    void loadFiles();
  }, [loadFiles]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // 전역 룰북의 비어 있음이 바뀌었을 수 있다. 화면을 떠난 뒤면 읽지 않는다(main의 열기 허용 목록이 옛 프로젝트로 바뀐다)
  const onSaved = useCallback((): void => {
    if (mounted.current) void loadFiles(selectedProject.current);
  }, [loadFiles]);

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

  return (
    <div className="manage-page wide">
      <header className="manage-page-head">
        <h1>{t("manageNavRulebook")}</h1>
        <p>{t("rulebookDesc")}</p>
      </header>

      <TextEditor
        lead={
          <div className="manage-row-text">
            <div className="manage-row-title">{t("rulebookGlobal")}</div>
          </div>
        }
        label={t("rulebookEditorLabel")} placeholder={t("rulebookPlaceholder")} readFailedText={t("rulebookReadFailed")}
        preview={wholeText} readOnly={false} locked={locked} shortcuts={state.shortcuts}
        read={read} write={write} onSaved={onSaved} onDirtyChange={onDirtyChange} registerSave={registerSave} />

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
    </div>
  );
}
