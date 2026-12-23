import { useCallback, useEffect, useRef, useState } from "react";

import type { AppApi, ManageSection, ManageState } from "../../shared/ipc.js";
import { setLanguage, t, useLanguage } from "../messages.js";
import { ChoiceSheet } from "./ChoiceSheet.js";
import { CostPage } from "./CostPage.js";
import { GeneralPage } from "./GeneralPage.js";
import { KeysPage } from "./KeysPage.js";
import { PlaceholderPage } from "./PlaceholderPage.js";
import { RulebookPage } from "./RulebookPage.js";
import { ShortcutsPage } from "./ShortcutsPage.js";
import { Sidebar, sectionLabel } from "./Sidebar.js";
import { SkillsPage } from "./SkillsPage.js";
import type { SaveForLeave } from "./useTextEditor.js";

/** 화면을 만든 항목인지. 나머지는 "준비 중" */
function isBuilt(section: ManageSection): boolean {
  return section.startsWith("settings:") || section === "harness:rulebook" || section === "harness:skills";
}

/** 관리 창(spec 3c-1): 사이드바 + 고른 화면. 상태는 main이 `manage:state`로 보낸다 */
export function ManageWindow({ api }: { api: AppApi }) {
  useLanguage();
  const [state, setState] = useState<ManageState | undefined>(undefined);
  const [section, setSection] = useState<ManageSection | undefined>(undefined);
  /** 저장 안 한 편집이 있을 때 미룬 동작(화면 옮기기·창 닫기). 있으면 저장 / 버리기 / 취소를 묻는다 */
  const [leave, setLeave] = useState<{ action: () => void } | undefined>(undefined);
  const [leaving, setLeaving] = useState(false);
  /** 앱 종료가 시작됨: 편집을 받지 않는다 */
  const [quitting, setQuitting] = useState(false);
  const sectionRef = useRef<ManageSection | undefined>(undefined);
  const dirty = useRef(false);
  const saveForLeave = useRef<SaveForLeave | undefined>(undefined);

  const show = useCallback((next: ManageSection): void => {
    sectionRef.current = next;
    setSection(next);
  }, []);

  /** 저장 안 한 편집이 있으면 묻고, 없으면 바로 한다 */
  const guarded = useCallback((action: () => void): void => {
    if (dirty.current) setLeave({ action });
    else action();
  }, []);

  const onDirtyChange = useCallback(
    (next: boolean): void => {
      if (dirty.current === next) return;
      dirty.current = next;
      // main이 창 닫기·앱 종료를 막을지 정한다
      api.setManageDirty(next).catch(() => undefined);
    },
    [api],
  );
  const registerSave = useCallback((save: SaveForLeave | undefined): void => {
    saveForLeave.current = save;
  }, []);

  // ready()에 main이 바로 답하므로 구독을 먼저 건다
  useEffect(() => {
    const unsubscribe = api.on((message) => {
      if (message.channel === "settings:changed") setLanguage(message.settings.language);
      if (message.channel === "manage:state") {
        setState(message.state);
        // 처음 받은 상태의 화면(저장해 둔 마지막 화면)으로 연다. 그 뒤의 상태는 화면을 바꾸지 않는다
        // (고른 직후 늦게 온 옛 상태나, 화면 저장이 실패한 뒤의 상태가 고른 화면을 되돌리지 않게)
        if (sectionRef.current === undefined) show(message.state.section);
      }
      if (message.channel === "manage:navigate" && message.section !== sectionRef.current) {
        const target = message.section;
        guarded(() => show(target));
      }
      if (message.channel === "manage:closeRequested") {
        // 받았다는 답으로 지금 값을 다시 알린다(main은 답이 없으면 화면이 멈춘 것으로 보고 다음 닫기를 막지 않는다).
        // 멈췄다 되살아난 뒤에도 main이 이 값으로 다시 지킨다
        api.setManageDirty(dirty.current).catch(() => undefined);
        guarded(() => void api.closeManage().catch(() => undefined));
      }
      if (message.channel === "manage:quitting") setQuitting(true);
    });
    api.ready().catch(() => undefined);
    return unsubscribe;
  }, [api, guarded, show]);

  const select = (next: ManageSection): void => {
    if (next === sectionRef.current) return;
    guarded(() => {
      show(next);
      // 저장하지 못해도 이번 창에서는 고른 화면을 유지한다(다음에 열 때만 옛 화면)
      api.setManageSection(next).catch(() => undefined);
    });
  };

  const saveAndLeave = async (): Promise<void> => {
    if (leave === undefined) return;
    setLeaving(true);
    const saved = (await saveForLeave.current?.()) ?? true;
    setLeaving(false);
    setLeave(undefined);
    // 저장이 실패하거나 충돌이면 옮기지 않는다(화면이 상태 줄·충돌 시트로 알린다)
    if (saved) leave.action();
  };

  const discardAndLeave = (): void => {
    if (leave === undefined) return;
    onDirtyChange(false);
    setLeave(undefined);
    leave.action();
  };

  if (state === undefined || section === undefined) return <div className="manage-window" />;
  return (
    <div className="manage-window">
      <Sidebar section={section} importPending={state.importPending} onSelect={select} />
      <main className="manage-main">
        {section === "settings:keys" && <KeysPage api={api} state={state} />}
        {section === "settings:general" && <GeneralPage api={api} state={state} />}
        {section === "settings:cost" && <CostPage api={api} state={state} onNavigate={select} />}
        {section === "settings:shortcuts" && <ShortcutsPage api={api} state={state} />}
        {section === "harness:rulebook" && (
          <RulebookPage api={api} state={state} locked={quitting} onDirtyChange={onDirtyChange} registerSave={registerSave} />
        )}
        {section === "harness:skills" && (
          <SkillsPage api={api} state={state} locked={quitting} guarded={guarded} onDirtyChange={onDirtyChange}
            registerSave={registerSave} />
        )}
        {!isBuilt(section) && <PlaceholderPage title={sectionLabel(section)} />}
      </main>
      {leave !== undefined && (
        <ChoiceSheet text={t("manageUnsaved")} busy={leaving}
          choices={[
            { label: t("manageSave"), primary: true, onClick: () => void saveAndLeave() },
            { label: t("manageDiscard"), danger: true, onClick: discardAndLeave },
          ]}
          onCancel={() => setLeave(undefined)} />
      )}
    </div>
  );
}
