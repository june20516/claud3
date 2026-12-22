import { useEffect, useRef, useState } from "react";

import type { AppApi, ManageSection, ManageState } from "../../shared/ipc.js";
import { setLanguage, useLanguage } from "../messages.js";
import { CostPage } from "./CostPage.js";
import { GeneralPage } from "./GeneralPage.js";
import { KeysPage } from "./KeysPage.js";
import { PlaceholderPage } from "./PlaceholderPage.js";
import { ShortcutsPage } from "./ShortcutsPage.js";
import { Sidebar, sectionLabel } from "./Sidebar.js";

/** 관리 창(spec 3c-1): 사이드바 + 고른 화면. 상태는 main이 `manage:state`로 보낸다 */
export function ManageWindow({ api }: { api: AppApi }) {
  useLanguage();
  const [state, setState] = useState<ManageState | undefined>(undefined);
  const [section, setSection] = useState<ManageSection | undefined>(undefined);
  /** main이 마지막으로 알려 준 화면. 바뀌었을 때만 따른다(고른 직후 늦게 온 옛 상태가 되돌리지 않게) */
  const mainSection = useRef<ManageSection | undefined>(undefined);

  // ready()에 main이 바로 답하므로 구독을 먼저 건다
  useEffect(() => {
    const unsubscribe = api.on((message) => {
      if (message.channel === "settings:changed") setLanguage(message.settings.language);
      if (message.channel === "manage:state") {
        setState(message.state);
        if (message.state.section !== mainSection.current) {
          mainSection.current = message.state.section;
          setSection(message.state.section);
        }
      }
    });
    api.ready().catch(() => undefined);
    return unsubscribe;
  }, [api]);

  const select = (next: ManageSection): void => {
    setSection(next);
    api.setManageSection(next).catch(() => {
      // 저장하지 못했으면 main이 아는 화면을 모르는 것으로 두어, 다음에 오는 열기 요청(같은 화면이어도)을 따른다
      mainSection.current = undefined;
    });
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
        {!section.startsWith("settings:") && <PlaceholderPage title={sectionLabel(section)} />}
      </main>
    </div>
  );
}
