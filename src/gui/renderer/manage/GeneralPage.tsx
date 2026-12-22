import { useId, useRef, useState, type ReactNode } from "react";

import { PERMISSION_MODES, type SelectablePermissionMode } from "../../../permissionModes.js";
import type { GuiTheme, UiLanguage } from "../../../userConfig.js";
import type { AppApi, GeneralSettings, ManageState } from "../../shared/ipc.js";
import { formatAccelerator } from "../../shared/shortcuts.js";
import { t, type MessageKey } from "../messages.js";

const MODE_DESCRIPTIONS: Record<SelectablePermissionMode, MessageKey> = {
  default: "modeDescDefault",
  acceptEdits: "modeDescAcceptEdits",
  plan: "modeDescPlan",
  auto: "modeDescAuto",
  bypass: "modeDescBypass",
};

const THEMES: readonly { value: GuiTheme; label: MessageKey }[] = [
  { value: "system", label: "themeSystem" },
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
];

const LANGUAGES: readonly { value: UiLanguage; label: MessageKey }[] = [
  { value: "system", label: "languageSystem" },
  { value: "ko", label: "languageKo" },
  { value: "en", label: "languageEn" },
];

/** 체크로 보이는 룰북 이름(하네스 기본 순서) */
const RULEBOOK_CHOICES = ["AGENTS.md", "CLAUDE.md"];

type Row = "mode" | "thinking" | "theme" | "language" | "rulebook" | "holidays";

/** 목록째 보내는 설정 */
type ListField = "holidays" | "rulebookNames";

interface SegmentedProps<T extends string> {
  label: string;
  options: readonly { value: T; label: MessageKey }[];
  value: T;
  onChange(value: T): void;
}

/** 시안의 붙은 버튼 묶음(라디오 하나 고르기) */
function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div className="manage-segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
          className={option.value === value ? "selected" : undefined}
          onClick={() => { if (option.value !== value) onChange(option.value); }}>
          {t(option.label)}
        </button>
      ))}
    </div>
  );
}

/** 설정 › 일반(spec 5.2). 바꾸면 바로 저장한다 */
export function GeneralPage({ api, state }: { api: AppApi; state: ManageState }) {
  const general = state.general;
  const modeId = useId();
  const [errors, setErrors] = useState<Partial<Record<Row, MessageKey>>>({});
  const [holiday, setHoliday] = useState("");
  /**
   * 보냈지만 아직 화면 상태에 다 반영됐다고 볼 수 없는 목록(휴가·룰북). 연달아 바꿀 때 이것을 바탕으로 만들어,
   * 처리 중인 앞의 변경을 옛 목록으로 덮지 않는다. 중간 상태가 와도 비우지 않고, 보낸 저장이 모두 끝났을 때만
   * 비운다(main은 상태를 보낸 뒤에 답하므로 그때는 최신 상태가 와 있다). 실패한 목록은 바로 뺀다
   */
  const pending = useRef<Partial<Record<ListField, string[]>>>({});
  const inFlight = useRef(0);
  const listBase = (field: ListField): string[] => pending.current[field] ?? general[field];

  const apply = async (row: Row, patch: Partial<GeneralSettings>): Promise<boolean> => {
    let error: MessageKey | undefined;
    inFlight.current += 1;
    try {
      const result = await api.setGeneral(patch);
      if (!result.ok) error = result.reason === "configBroken" ? "configBroken" : "settingsInvalid";
    } catch {
      error = "manageFailed";
    } finally {
      inFlight.current -= 1;
      if (inFlight.current === 0) pending.current = {};
    }
    setErrors((current) => ({ ...current, [row]: error }));
    return error === undefined;
  };

  /** 목록 하나를 보낸다. 실패하면 그 목록이 아직 마지막 것일 때만 바탕에서 뺀다 */
  const sendList = async (row: Row, field: ListField, list: string[]): Promise<boolean> => {
    pending.current[field] = list;
    const ok = await apply(row, { [field]: list });
    if (!ok && pending.current[field] === list) delete pending.current[field];
    return ok;
  };

  const errorLine = (row: Row): ReactNode => {
    const key = errors[row];
    return key === undefined ? null : <p className="manage-error" role="status">{t(key)}</p>;
  };

  const cycleKey = state.shortcuts.find((row) => row.action === "cyclePermissionMode")?.key ?? "";
  // 저장된 순서를 먼저, 아직 켜지 않은 기본 이름은 뒤에
  const rulebookOptions = [...new Set([...general.rulebookNames, ...RULEBOOK_CHOICES])];
  const toggleRulebook = (name: string, on: boolean): void => {
    const base = listBase("rulebookNames");
    const next = on ? [...base.filter((item) => item !== name), name] : base.filter((item) => item !== name);
    void sendList("rulebook", "rulebookNames", next);
  };

  const addHoliday = async (): Promise<void> => {
    const base = listBase("holidays");
    if (holiday === "" || base.includes(holiday)) return;
    if (await sendList("holidays", "holidays", [...base, holiday].sort())) setHoliday("");
  };

  return (
    <div className="manage-page">
      <header className="manage-page-head">
        <h1>{t("generalTitle")}</h1>
        <p>{t("generalDesc")}</p>
      </header>

      <section className="manage-card">
        <div className="manage-row">
          <div className="manage-row-text">
            <label htmlFor={modeId} className="manage-row-title">{t("generalMode")}</label>
            <div className="manage-row-desc">
              {t("generalModeDesc", { key: cycleKey === "" ? t("shortcutNone") : formatAccelerator(cycleKey) })}
            </div>
            {errorLine("mode")}
          </div>
          <select id={modeId} value={general.permissionMode}
            onChange={(event) => {
              const mode = PERMISSION_MODES.find((item) => item === event.target.value);
              if (mode !== undefined) void apply("mode", { permissionMode: mode });
            }}>
            {PERMISSION_MODES.map((mode) => (
              <option key={mode} value={mode}>{`${mode} — ${t(MODE_DESCRIPTIONS[mode])}`}</option>
            ))}
          </select>
        </div>
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("generalThinking")}</div>
            <div className="manage-row-desc">{t("generalThinkingDesc")}</div>
            {errorLine("thinking")}
          </div>
          <label className="manage-check">
            <input type="checkbox" checked={general.showThinking}
              onChange={(event) => void apply("thinking", { showThinking: event.target.checked })} />
            {t("generalOn")}
          </label>
        </div>
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("generalTheme")}</div>
            <div className="manage-row-desc">{t("generalThemeDesc")}</div>
            {errorLine("theme")}
          </div>
          <Segmented label={t("generalTheme")} options={THEMES} value={general.theme}
            onChange={(theme) => void apply("theme", { theme })} />
        </div>
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("generalLanguage")}</div>
            <div className="manage-row-desc">{t("generalLanguageDesc")}</div>
            {errorLine("language")}
          </div>
          <Segmented label={t("generalLanguage")} options={LANGUAGES} value={general.uiLanguage}
            onChange={(uiLanguage) => void apply("language", { uiLanguage })} />
        </div>
      </section>

      <section className="manage-card">
        <div className="manage-row stacked">
          <div className="manage-row-title">{t("generalRulebook")}</div>
          <div className="manage-row-desc">{t("generalRulebookDesc")}</div>
          <div className="manage-rulebooks">
            {rulebookOptions.map((name) => {
              const checked = general.rulebookNames.includes(name);
              // 둘 다 끌 수는 없다: 마지막 하나는 비활성
              const last = checked && general.rulebookNames.length === 1;
              return (
                <label key={name} className="manage-check manage-mono">
                  <input type="checkbox" checked={checked} disabled={last}
                    onChange={(event) => toggleRulebook(name, event.target.checked)} />
                  {name}
                </label>
              );
            })}
          </div>
          {errorLine("rulebook")}
        </div>
      </section>

      <section className="manage-card">
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("generalHolidays")}</div>
            <div className="manage-row-desc">{t("generalHolidaysDesc")}</div>
          </div>
          <input type="date" aria-label={t("holidayDate")} value={holiday}
            onChange={(event) => setHoliday(event.target.value)} />
          <button type="button" disabled={holiday === ""} onClick={() => void addHoliday()}>{t("holidayAdd")}</button>
        </div>
        {general.holidays.length > 0 && (
          <ul className="manage-chips">
            {general.holidays.map((date) => (
              <li key={date} className="manage-chip manage-mono">
                {date}
                <button type="button" aria-label={t("holidayRemove", { date })}
                  onClick={() => void sendList("holidays", "holidays", listBase("holidays").filter((item) => item !== date))}>✕</button>
              </li>
            ))}
          </ul>
        )}
        {errorLine("holidays")}
      </section>
    </div>
  );
}
