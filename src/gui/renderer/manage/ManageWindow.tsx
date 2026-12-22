import { useEffect, useState } from "react";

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

  // ready()에 main이 바로 답하므로 구독을 먼저 건다
  useEffect(() => {
    const unsubscribe = api.on((message) => {
      if (message.channel === "settings:changed") setLanguage(message.settings.language);
      if (message.channel === "manage:state") {
        setState(message.state);
        // 처음 받은 상태의 화면(저장해 둔 마지막 화면)으로 연다. 그 뒤의 상태는 화면을 바꾸지 않는다
        // (고른 직후 늦게 온 옛 상태나, 화면 저장이 실패한 뒤의 상태가 고른 화면을 되돌리지 않게)
        setSection((current) => current ?? message.state.section);
      }
      if (message.channel === "manage:navigate") setSection(message.section);
    });
    api.ready().catch(() => undefined);
    return unsubscribe;
  }, [api]);

  const select = (next: ManageSection): void => {
    setSection(next);
    // 저장하지 못해도 이번 창에서는 고른 화면을 유지한다(다음에 열 때만 옛 화면)
    api.setManageSection(next).catch(() => undefined);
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
