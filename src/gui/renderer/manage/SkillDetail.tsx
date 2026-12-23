import { useCallback, useEffect, useState } from "react";

import { parseSkillDocument, skillNameOf } from "../../../harness/config/skillDocument.js";
import type { AppApi, SkillFileList } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { ChoiceSheet } from "./ChoiceSheet.js";
import type { OpenedSkill } from "./SkillsPage.js";
import { TextEditor } from "./TextEditor.js";
import type { TextEditorOptions } from "./useTextEditor.js";

const SKILL_FILE = "SKILL.md";

type EditorWiring = Pick<TextEditorOptions, "shortcuts" | "onDirtyChange" | "registerSave"> & { locked: boolean };

interface SkillFileCardProps extends EditorWiring {
  api: AppApi;
  skill: OpenedSkill;
  file: string;
  files: SkillFileList;
  /** 방금 이 파일을 골랐다: 카드를 새로 만들어도 포커스를 고르기에 둔다 */
  picked: boolean;
  onPick(file: string): void;
  /** `SKILL.md`를 저장해 이름이 정해졌다 */
  onRenamed(name: string): void;
}

/** `.md`만 미리보기가 있고, `SKILL.md`는 앞머리를 뺀 본문을 보인다 */
function previewOf(file: string): ((text: string) => string) | undefined {
  if (file === SKILL_FILE) return (text) => parseSkillDocument(text).body;
  return file.toLowerCase().endsWith(".md") ? (text) => text : undefined;
}

/** 스킬 파일 하나의 편집 카드. 파일마다 `key`로 새로 만든다(늦게 온 옛 파일의 응답이 섞이지 않게) */
function SkillFileCard({ api, skill, file, files, picked, onPick, onRenamed, ...wiring }: SkillFileCardProps) {
  const read = useCallback(() => api.readSkillFile(skill.id, file), [api, skill.id, file]);
  const write = useCallback(
    (text: string, baseVersion: string, force: boolean) => api.saveSkillFile(skill.id, file, text, baseVersion, force),
    [api, skill.id, file],
  );
  const onSaved = useCallback(
    (text: string): void => {
      if (file === SKILL_FILE) onRenamed(skillNameOf(text, skill.id.split("/").at(-1) ?? skill.name));
    },
    [file, onRenamed, skill.id, skill.name],
  );

  const lead = (
    <div className="manage-row-text manage-skill-file">
      <select aria-label={t("skillFile")} value={file} autoFocus={picked} onChange={(event) => onPick(event.target.value)}>
        {files.files.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      {files.more > 0 && <span className="manage-muted">{t("skillMoreFiles", { count: files.more })}</span>}
    </div>
  );
  return (
    <TextEditor lead={lead} label={t("skillEditorLabel", { file })} readFailedText={t("skillFileReadFailed")}
      preview={previewOf(file)} readOnly={skill.origin !== "app"} read={read} write={write} onSaved={onSaved} {...wiring} />
  );
}

export interface SkillDetailProps extends EditorWiring {
  api: AppApi;
  skill: OpenedSkill;
  guarded(action: () => void): void;
  /** 목록으로 돌아간다 */
  onClose(): void;
}

/** 스킬 상세: 파일 고르기와 편집, 폴더 열기, 지우기. 앱 스킬만 고치고 지운다 */
export function SkillDetail({ api, skill, guarded, onClose, ...wiring }: SkillDetailProps) {
  const [name, setName] = useState(skill.name);
  const [files, setFiles] = useState<SkillFileList | { error: "read" } | undefined>(undefined);
  /** 고른 파일. 없으면 목록의 첫 파일(`SKILL.md`) */
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<"rulebookOpenFailed" | "skillDeleteFailed" | undefined>(undefined);

  const loadFiles = useCallback(async (): Promise<void> => {
    setFiles(undefined);
    try {
      setFiles(await api.skillFiles(skill.id));
    } catch {
      setFiles({ error: "read" });
    }
  }, [api, skill.id]);
  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const reveal = async (): Promise<void> => {
    const shown = await api.revealSkill(skill.id).catch(() => false);
    setFailure(shown ? undefined : "rulebookOpenFailed");
  };

  const remove = async (): Promise<void> => {
    setDeleting(true);
    const deleted = await api.deleteSkill(skill.id).catch(() => false);
    setDeleting(false);
    setConfirming(false);
    // 지운 스킬의 편집은 묻지 않고 버린다
    if (deleted) onClose();
    else setFailure("skillDeleteFailed");
  };

  const ready = files !== undefined && !("error" in files) ? files : undefined;
  const file = picked ?? ready?.files[0];
  const unreadable = files !== undefined && file === undefined;

  return (
    <div className="manage-page wide">
      <header className="manage-page-head with-action">
        <div>
          <button type="button" className="manage-link" onClick={() => guarded(onClose)}>{t("skillBack")}</button>
          <div className="manage-row-title">
            <h1>{name}</h1>
            {skill.plugin !== undefined && <span className="manage-pill">{skill.plugin}</span>}
            {skill.origin !== "app" && <span className="manage-pill">{t("skillReadOnly")}</span>}
          </div>
        </div>
        {failure !== undefined && <span className="manage-bad manage-muted" role="status">{t(failure)}</span>}
        <button type="button" onClick={() => void reveal()}>{t("skillReveal")}</button>
        {skill.origin === "app" && (
          <button type="button" className="danger" onClick={() => setConfirming(true)}>{t("skillDelete")}</button>
        )}
      </header>

      {unreadable && (
        <section className="manage-card">
          <div className="manage-row">
            <p className="manage-error" role="status">{t("skillFileReadFailed")}</p>
            <span className="manage-spacer" />
            <button type="button" onClick={() => void loadFiles()}>{t("rulebookRetry")}</button>
          </div>
        </section>
      )}
      {ready !== undefined && file !== undefined && (
        <SkillFileCard key={file} api={api} skill={skill} file={file} files={ready} picked={picked !== undefined}
          onPick={(next) => guarded(() => setPicked(next))} onRenamed={setName} {...wiring} />
      )}

      {confirming && (
        <ChoiceSheet text={t("skillDeleteConfirm", { name })} busy={deleting}
          choices={[{ label: t("skillTrash"), danger: true, onClick: () => void remove() }]}
          onCancel={() => setConfirming(false)} />
      )}
    </div>
  );
}
