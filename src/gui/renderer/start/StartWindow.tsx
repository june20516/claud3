import { useEffect, useRef, useState, type DragEvent } from "react";

import type { UserQuestionAnswers } from "../../../harness/prompts.js";
import type { AppApi, MainToRenderer, QuestionCardRequest, RecentProject, WindowState } from "../../shared/ipc.js";
import { QuestionCard } from "../cards/QuestionCard.js";
import { setLanguage, t, useLanguage } from "../messages.js";
import { formatDate } from "../sheets/SessionItem.js";

interface PendingQuestion {
  id: number;
  request: QuestionCardRequest;
}

/** 아래에 쌓는 글(명령 출력·알림) */
interface OutputLine {
  key: number;
  text: string;
  warn: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 오류 문구의 첫 줄(키 없음 오류는 뒤에 터미널용 안내가 붙어 있어 화면 안내로 바꿔 보인다) */
function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

function RecentList(props: {
  projects: RecentProject[];
  onOpen(project: RecentProject): void;
  onRemove(project: RecentProject): void;
}) {
  const { projects, onOpen, onRemove } = props;
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined);
  if (projects.length === 0) return <p className="start-note">{t("recentNone")}</p>;
  return (
    <ul className="recent-list">
      {projects.map((project) => (
        <li key={project.path} className={project.missing ? "recent-item missing" : "recent-item"}
          onContextMenu={(event) => { event.preventDefault(); setMenuFor(project.path); }}>
          <button type="button" className="recent-open" onClick={() => onOpen(project)}>
            <span className="recent-label">{project.label}</span>
            <span className="recent-path">{project.pathLabel}</span>
            <span className="recent-meta">
              <span>{formatDate(Date.parse(project.lastUsedAt))}</span>
              {project.lastPersona !== undefined && <span className="recent-persona">{project.lastPersona}</span>}
            </span>
          </button>
          <button type="button" className="recent-menu" aria-label={t("itemMenu")}
            onClick={() => setMenuFor(menuFor === project.path ? undefined : project.path)}>⋯</button>
          {menuFor === project.path && (
            <div className="popover recent-popover">
              <button type="button" onClick={() => { setMenuFor(undefined); onRemove(project); }}>{t("removeRecent")}</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 시작 창: window:state의 phase로 화면을 고른다(loading·startup 최근 프로젝트·empty 인격 만들기·error 키 안내) */
export function StartWindow({ api }: { api: AppApi }) {
  useLanguage();
  const [state, setState] = useState<WindowState | undefined>(undefined);
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [questions, setQuestions] = useState<PendingQuestion[]>([]);
  const [output, setOutput] = useState<OutputLine[]>([]);
  const [missingNote, setMissingNote] = useState(false);
  const nextKey = useRef(0);

  const phase = state?.phase ?? "loading";
  const current = questions[0];

  const addLine = (text: string, warn: boolean): void => {
    const key = nextKey.current++;
    setOutput((lines) => [...lines, { key, text, warn }]);
  };
  const warn = (error: unknown): void => addLine(errorText(error), true);

  /** 올리면 최근 목록을 다시 읽는다(목록에서 뺀 뒤) */
  const [projectsVersion, setProjectsVersion] = useState(0);

  const onMessage = (message: MainToRenderer): void => {
    switch (message.channel) {
      case "window:state":
        setState(message.state);
        return;
      case "question:request":
        // ready() 때 main이 기다리던 질문을 다시 보내도 겹치지 않게
        setQuestions((list) => (list.some((item) => item.id === message.id) ? list : [...list, { id: message.id, request: message.request }]));
        return;
      case "request:cancel":
        setQuestions((list) => list.filter((item) => item.id !== message.id));
        return;
      case "settings:changed":
        setLanguage(message.settings.language);
        return;
      case "command:print":
        addLine(message.text, false);
        return;
      case "notice":
        addLine(message.text, message.level === "warn");
        return;
      default:
        return;
    }
  };

  // 구독은 한 번만 걸고, 그 안에서는 매 렌더의 최신 처리기를 부른다
  const latest = useRef(onMessage);
  latest.current = onMessage;
  const latestWarn = useRef(warn);
  latestWarn.current = warn;

  useEffect(() => {
    const unsubscribe = api.on((message) => latest.current(message));
    api.ready().catch((error: unknown) => latest.current({ channel: "notice", text: errorText(error), level: "warn" }));
    return unsubscribe;
  }, [api]);

  // 목록 화면이 될 때마다(인격을 다 만들고 돌아온 때 포함)와 목록에서 뺀 뒤 최근 목록을 다시 읽는다
  useEffect(() => {
    if (phase !== "startup") return;
    let live = true;
    api.listRecentProjects().then(
      (list) => { if (live) setProjects(list); },
      (error: unknown) => { if (live) latestWarn.current(error); },
    );
    return () => { live = false; };
  }, [api, phase, projectsVersion]);

  const openRecent = (project: RecentProject): void => {
    if (project.missing) {
      setMissingNote(true);
      return;
    }
    setMissingNote(false);
    api.openProject(project.path).catch(warn);
  };

  const removeRecent = (project: RecentProject): void => {
    api.removeRecentProject(project.path).then(() => setProjectsVersion((version) => version + 1), warn);
  };

  const answer = (id: number, answers: UserQuestionAnswers | undefined): void => {
    setQuestions((list) => list.filter((item) => item.id !== id));
    api.answerQuestion(id, answers).catch(warn);
  };

  const onDragOver = (event: DragEvent): void => {
    event.preventDefault();
  };
  const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    if (phase !== "startup") return;
    const file = event.dataTransfer.files[0];
    if (file === undefined) return;
    const path = api.pathForFile(file);
    if (path !== "") api.openProject(path).catch(warn);
  };

  return (
    <div className="start-window" onDragOver={onDragOver} onDrop={onDrop}>
      {phase === "startup" && (
        <section className="start-section">
          <h2>{t("recentProjects")}</h2>
          <RecentList projects={projects} onOpen={openRecent} onRemove={removeRecent} />
          {missingNote && <p className="start-note warn">{t("folderMissing")}</p>}
          <div className="sheet-actions">
            <button type="button" onClick={() => { api.openProject().catch(warn); }}>{t("openFolder")}</button>
          </div>
          <p className="start-note">{t("dropFolderHint")}</p>
        </section>
      )}
      {phase === "empty" && (
        <section className="start-section">
          <p>{t("needPersona")}</p>
          <div className="sheet-actions">
            <button type="button" onClick={() => { api.runCommand("/persona-create").catch(warn); }}>{t("createPersonaStart")}</button>
          </div>
        </section>
      )}
      {phase === "error" && (
        <section className="start-section error-screen">
          {state?.errorMessage !== undefined && <p>{firstLine(state.errorMessage)}</p>}
          {state?.errorKind === "apiKey" && (
            <>
              <h2>{t("keyGuideTitle")}</h2>
              <p>{t("keyGuideStep")}</p>
              <pre className="key-command"><code>{t("keyGuideCommand")}</code></pre>
              <p>{t("keyGuideAfter")}</p>
            </>
          )}
          <div className="sheet-actions">
            {state?.errorKind === "apiKey" && (
              <button type="button" className="primary" onClick={() => { api.openManage("settings:keys").catch(warn); }}>
                {t("registerKey")}
              </button>
            )}
            <button type="button" onClick={() => { api.retryApiKey().catch(warn); }}>{t("retryKey")}</button>
          </div>
        </section>
      )}
      {phase !== "startup" && phase !== "empty" && phase !== "error" && <p className="start-note">{t("startLoading")}</p>}
      {current !== undefined && (
        <QuestionCard key={current.id} request={current.request} position={{ index: 0, total: questions.length }}
          variant="sheet" onAnswer={(answers) => answer(current.id, answers)} />
      )}
      {output.length > 0 && (
        <div className="start-output">
          {output.map((line) => <p key={line.key} className={line.warn ? "warn" : undefined}>{line.text}</p>)}
        </div>
      )}
    </div>
  );
}
