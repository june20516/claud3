import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { AppApi, SkillList as SkillListResult, SkillRow } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { NewSkillSheet } from "./NewSkillSheet.js";
import type { OpenedSkill } from "./SkillsPage.js";

export interface SkillListProps {
  api: AppApi;
  /** 고른 프로젝트 경로(없으면 가장 최근) */
  project: RefObject<string | undefined>;
  onOpen(skill: OpenedSkill): void;
}

/** 스킬 목록: 앱·플러그인·프로젝트 묶음, 켜기·끄기, 새 스킬 */
export function SkillList({ api, project, onOpen }: SkillListProps) {
  const [list, setList] = useState<SkillListResult | undefined>(undefined);
  /** 목록을 기다리는 새 프로젝트. 그동안 옛 프로젝트의 스킬을 숨긴다 */
  const [switchingTo, setSwitchingTo] = useState<string | undefined>(undefined);
  /** 저장 중인 켜짐 값(스킬 id → 값) */
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const generation = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    // 늦게 온 옛 목록이 나중 고르기를 덮지 않게 가장 최근 요청만 반영한다
    const request = ++generation.current;
    let result: SkillListResult;
    try {
      result = await api.skillList(project.current);
    } catch {
      result = { error: "read" };
    }
    if (request !== generation.current) return;
    if (!("error" in result)) project.current = result.selected;
    setSwitchingTo(undefined);
    setList(result);
  }, [api, project]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectProject = (path: string): void => {
    project.current = path;
    setSwitchingTo(path);
    void load();
  };

  const setEnabled = async (id: string, enabled: boolean): Promise<void> => {
    setPending((current) => new Map(current).set(id, enabled));
    setFailed((current) => new Set([...current].filter((other) => other !== id)));
    let saved: boolean;
    try {
      saved = await api.setSkillEnabled(id, enabled);
    } catch {
      saved = false;
    }
    // 같은 이름의 다른 스킬도 함께 켜지거나 가려질 수 있다
    if (saved) await load();
    else setFailed((current) => new Set(current).add(id));
    setPending((current) => new Map([...current].filter(([other]) => other !== id)));
  };

  const row = (skill: SkillRow): ReactNode => {
    const enabled = pending.get(skill.id) ?? skill.enabled;
    return (
      <li key={skill.id} className="manage-row manage-skill">
        <button type="button" className="manage-skill-open" aria-label={t("skillOpen", { name: skill.name })}
          onClick={() => onOpen(skill)}>
          <span className="manage-row-title">
            {skill.name}
            {skill.plugin !== undefined && <span className="manage-pill">{skill.plugin}</span>}
            {skill.shadowed && <span className="manage-pill" title={t("skillShadowedHint")}>{t("skillShadowed")}</span>}
          </span>
          <span className="manage-row-desc">{skill.description === "" ? t("skillNoDescription") : skill.description}</span>
        </button>
        {failed.has(skill.id) && <span className="manage-bad manage-muted" role="status">{t("manageFailed")}</span>}
        {skill.origin !== "project" && (
          <button type="button" role="switch" className="manage-switch" aria-checked={enabled}
            aria-label={t("skillToggle", { name: skill.name })} disabled={pending.has(skill.id)}
            onClick={() => void setEnabled(skill.id, !enabled)} />
        )}
        <span className="manage-chevron" aria-hidden="true">›</span>
      </li>
    );
  };

  const rows = (skills: SkillRow[], label: string): ReactNode =>
    skills.length === 0 ? (
      <p className="manage-muted manage-pad">{t("skillEmpty")}</p>
    ) : (
      <ul className="manage-skills" aria-label={label}>{skills.map(row)}</ul>
    );

  const title = (text: string): ReactNode => (
    <div className="manage-row-text">
      <div className="manage-row-title">{text}</div>
    </div>
  );

  const groups = (ready: Exclude<SkillListResult, { error: "read" }>): ReactNode => {
    const of = (origin: SkillRow["origin"]): SkillRow[] => ready.skills.filter((skill) => skill.origin === origin);
    const plugins = of("plugin");
    return (
      <>
        <section className="manage-card">
          <div className="manage-row">{title(t("skillGroupApp"))}</div>
          {rows(of("app"), t("skillGroupApp"))}
        </section>
        {plugins.length > 0 && (
          <section className="manage-card">
            <div className="manage-row">{title(t("skillGroupPlugin"))}</div>
            {rows(plugins, t("skillGroupPlugin"))}
          </section>
        )}
        <section className="manage-card">
          <div className="manage-row">
            {title(t("skillGroupProject"))}
            {ready.projects.length === 0 ? (
              <span className="manage-muted">{t("rulebookNoProjects")}</span>
            ) : (
              <select aria-label={t("rulebookProject")} value={switchingTo ?? ready.selected ?? ""}
                onChange={(event) => selectProject(event.target.value)}>
                {ready.projects.map((entry) => (
                  <option key={entry.path} value={entry.path}>{entry.label}</option>
                ))}
              </select>
            )}
          </div>
          {switchingTo === undefined && ready.projectTrusted === false && (
            <p className="manage-muted manage-pad">{t("skillUntrusted")}</p>
          )}
          {switchingTo === undefined && ready.projectTrusted === true && rows(of("project"), t("skillGroupProject"))}
        </section>
      </>
    );
  };

  return (
    <div className="manage-page wide">
      <header className="manage-page-head with-action">
        <div>
          <h1>{t("manageNavSkills")}</h1>
          <p>{t("skillsDesc")}</p>
        </div>
        <button type="button" className="primary" onClick={() => setCreating(true)}>{t("skillNew")}</button>
      </header>
      {list !== undefined && "error" in list && (
        <section className="manage-card">
          <div className="manage-row">
            <p className="manage-error" role="status">{t("rulebookFilesFailed")}</p>
            <span className="manage-spacer" />
            <button type="button" onClick={() => void load()}>{t("rulebookRetry")}</button>
          </div>
        </section>
      )}
      {list !== undefined && !("error" in list) && groups(list)}
      {creating && (
        <NewSkillSheet api={api} onClose={() => setCreating(false)}
          onCreated={(id, name) => onOpen({ id, name, origin: "app" })} />
      )}
    </div>
  );
}
