import { useEffect, useRef, useState } from "react";

import type { PermissionMode } from "../../../harness/events.js";
import type { ModelOption } from "../../../harness/runner.js";
import { PERMISSION_MODES, nextPermissionMode, type SelectablePermissionMode } from "../../../permissionModes.js";
import type { CostBrief, WindowState } from "../../shared/ipc.js";
import { t } from "../messages.js";

export interface StatusBarProps {
  state: WindowState;
  /** main이 보낸 비용 요약. 받기 전에는 0으로 보인다 */
  cost?: CostBrief;
  /** 비용 금액을 누르면 보조 패널 비용 탭을 연다 */
  onOpenCost(): void;
  onSetMode(mode: PermissionMode): void;
  onSetModel(model: string): void;
  listModels(): Promise<ModelOption[]>;
}

/** CYCLE_PERMISSION_MODES 순서로 다음 모드. 순환에 없는 bypass는 default로 돌아간다. */
export function nextCycleMode(mode: PermissionMode): PermissionMode {
  return nextPermissionMode(mode);
}

const SELECTABLE_MODES = PERMISSION_MODES.filter((mode) => mode !== "bypass");

const MODE_DESCRIPTION = {
  default: "modeDescDefault",
  acceptEdits: "modeDescAcceptEdits",
  plan: "modeDescPlan",
  auto: "modeDescAuto",
  bypass: "modeDescBypass",
} as const satisfies Record<SelectablePermissionMode, string>;

/** 추정 금액 문구: "≈ $0.42", 음수면 "≈ -$1.00". 금액은 늘 추정이라 ≈를 붙인다 */
export function formatApproxUsd(usd: number): string {
  const amount = Math.abs(usd).toFixed(2);
  const sign = usd < 0 && amount !== "0.00" ? "-" : "";
  return `≈ ${sign}$${amount}`;
}

type Menu = "mode" | "model" | undefined;

export function StatusBar({ state, cost, onOpenCost, onSetMode, onSetModel, listModels }: StatusBarProps) {
  const [menu, setMenu] = useState<Menu>(undefined);
  const [models, setModels] = useState<ModelOption[] | "failed" | undefined>(undefined);
  const requestId = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  // Esc와 바깥 클릭으로 메뉴를 닫는다
  useEffect(() => {
    if (menu === undefined) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(undefined); };
    const onDown = (event: MouseEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMenu(undefined);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [menu]);

  const toggle = (next: Exclude<Menu, undefined>) => setMenu((current) => (current === next ? undefined : next));
  const openModels = () => {
    if (menu === "model") {
      setMenu(undefined);
      return;
    }
    setMenu("model");
    setModels(undefined);
    const id = ++requestId.current;
    listModels().then(
      (list) => { if (id === requestId.current) setModels(list); },
      () => { if (id === requestId.current) setModels("failed"); },
    );
  };

  return (
    <div ref={root} className={`status-bar${state.mode === "bypass" ? " warning" : ""}`} data-testid="status-bar">
      <span className="status-cwd">{state.cwdLabel}</span>
      {state.branch !== undefined && <span className="status-branch">{state.branch}</span>}
      <span className="status-spacer" />
      <button type="button" className="status-cost" data-testid="status-cost" onClick={onOpenCost}
        {...(cost === undefined ? {} : {
          title: t("statusCostTitle", { today: formatApproxUsd(cost.today.usd), remaining: formatApproxUsd(cost.remaining.usd) }),
        })}>
        {formatApproxUsd(cost?.sessionUsd ?? 0)} ▸
      </button>
      <span className="status-menu">
        <button type="button" data-testid="model-button" onClick={openModels}>{state.model ?? t("modelNone")}</button>
        {menu === "model" && (
          <ul className="status-list" role="menu">
            {models === undefined && <li>{t("modelLoading")}</li>}
            {models === "failed" && <li>{t("modelsFailed")}</li>}
            {Array.isArray(models) && models.length === 0 && <li>{t("modelsEmpty")}</li>}
            {Array.isArray(models) && models.map((model) => (
              <li key={model.id} role="none">
                <button type="button" role="menuitem" onClick={() => { onSetModel(model.id); setMenu(undefined); }}>
                  <span className="status-item-name">{model.label}</span>
                  {model.description !== undefined && <span className="status-item-desc">{model.description}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </span>
      <span className="status-menu">
        <button type="button" data-testid="mode-button" title={t("modeLabel")} onClick={() => toggle("mode")}>{state.mode}</button>
        {menu === "mode" && (
          <ul className="status-list" role="menu">
            {SELECTABLE_MODES.map((mode) => (
              <li key={mode} role="none">
                <button type="button" role="menuitem" onClick={() => { onSetMode(mode); setMenu(undefined); }}>
                  <span className="status-item-name">{mode}</span>
                  <span className="status-item-desc">{t(MODE_DESCRIPTION[mode])}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </span>
    </div>
  );
}
