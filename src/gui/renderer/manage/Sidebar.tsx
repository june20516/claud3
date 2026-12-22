import type { KeyboardEvent } from "react";

import type { ManageSection } from "../../shared/ipc.js";
import { t, type MessageKey } from "../messages.js";

interface NavItem {
  section: ManageSection;
  label: MessageKey;
}

interface NavGroup {
  label: MessageKey;
  items: NavItem[];
}

const HARNESS: NavGroup = {
  label: "manageNavHarness",
  items: [
    { section: "harness:rulebook", label: "manageNavRulebook" },
    { section: "harness:skills", label: "manageNavSkills" },
    { section: "harness:mcp", label: "manageNavMcp" },
    { section: "harness:hooks", label: "manageNavHooks" },
    { section: "harness:permissions", label: "manageNavPermissions" },
    { section: "harness:generated", label: "manageNavGenerated" },
    { section: "harness:import", label: "manageNavImport" },
  ],
};

const SETTINGS: NavGroup = {
  label: "manageNavSettings",
  items: [
    { section: "settings:keys", label: "manageNavKeys" },
    { section: "settings:general", label: "manageNavGeneral" },
    { section: "settings:cost", label: "manageNavCost" },
    { section: "settings:shortcuts", label: "manageNavShortcuts" },
  ],
};

const PERSONA: NavItem = { section: "persona", label: "manageNavPersona" };

/** 항목 이름(인격·하네스 빈 화면의 제목) */
export function sectionLabel(section: ManageSection): string {
  const item = [PERSONA, ...HARNESS.items, ...SETTINGS.items].find((entry) => entry.section === section);
  return item === undefined ? section : t(item.label);
}

export interface SidebarProps {
  section: ManageSection;
  importPending: number;
  onSelect(section: ManageSection): void;
}

/** ↑↓로 항목 사이 포커스를 옮긴다(Enter는 버튼이 받는다) */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
  const index = buttons.findIndex((button) => button === document.activeElement);
  if (index === -1) return;
  event.preventDefault();
  const next = event.key === "ArrowDown" ? Math.min(index + 1, buttons.length - 1) : Math.max(index - 1, 0);
  buttons[next]?.focus();
}

/** 관리 창 사이드바: 인격 / 하네스 하위 7 / 설정 하위 4를 모두 펼친 트리 */
export function Sidebar({ section, importPending, onSelect }: SidebarProps) {
  const item = (entry: NavItem, top = false) => {
    const selected = entry.section === section;
    const badge = entry.section === "harness:import" && importPending > 0;
    return (
      <button key={entry.section} type="button"
        className={`manage-nav-item${top ? " top" : ""}${selected ? " selected" : ""}`}
        aria-current={selected ? "page" : undefined}
        onClick={() => onSelect(entry.section)}>
        {t(entry.label)}
        {badge && (
          <span className="manage-badge" aria-label={t("manageImportBadge", { count: importPending })}>{importPending}</span>
        )}
      </button>
    );
  };
  const group = (entry: NavGroup) => (
    <div className="manage-nav-group" key={entry.label}>
      <div className="manage-nav-heading">{t(entry.label)}</div>
      {entry.items.map((child) => item(child))}
    </div>
  );
  return (
    <nav className="manage-nav" aria-label={t("manageNavLabel")} onKeyDown={moveFocus}>
      {item(PERSONA, true)}
      {group(HARNESS)}
      {group(SETTINGS)}
    </nav>
  );
}
