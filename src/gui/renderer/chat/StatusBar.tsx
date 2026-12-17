import { useState } from "react";

import type { PermissionMode } from "../../../harness/events.js";
import type { ModelOption } from "../../../harness/runner.js";
import { PERMISSION_MODE_DESCRIPTIONS, PERMISSION_MODES, nextPermissionMode } from "../../../permissionModes.js";
import type { WindowState } from "../../shared/ipc.js";
import { t } from "../messages.js";

export interface StatusBarProps {
  state: WindowState;
  onSetMode(mode: PermissionMode): void;
  onSetModel(model: string): void;
  listModels(): Promise<ModelOption[]>;
}

/** CYCLE_PERMISSION_MODES 순서로 다음 모드. 순환에 없는 bypass는 default로 돌아간다. */
export function nextCycleMode(mode: PermissionMode): PermissionMode {
  return nextPermissionMode(mode);
}

const SELECTABLE_MODES = PERMISSION_MODES.filter((mode) => mode !== "bypass");

export function formatCost(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

type Menu = "mode" | "model" | undefined;

export function StatusBar({ state, onSetMode, onSetModel, listModels }: StatusBarProps) {
  const [menu, setMenu] = useState<Menu>(undefined);
  const [models, setModels] = useState<ModelOption[] | undefined>(undefined);

  const toggle = (next: Exclude<Menu, undefined>) => setMenu((current) => (current === next ? undefined : next));
  const openModels = () => {
    toggle("model");
    void listModels().then(setModels, () => setModels([]));
  };

  return (
    <div className={`status-bar${state.mode === "bypass" ? " warning" : ""}`} data-testid="status-bar">
      <span className="status-cwd">{state.cwdLabel}</span>
      {state.branch !== undefined && <span className="status-branch">{state.branch}</span>}
      <span className="status-spacer" />
      <span className="status-menu">
        <button type="button" data-testid="model-button" onClick={openModels}>{state.model ?? t("modelNone")}</button>
        {menu === "model" && (
          <ul className="status-list">
            {models === undefined && <li>{t("modelLoading")}</li>}
            {models?.map((model) => (
              <li key={model.id}>
                <button type="button" onClick={() => { onSetModel(model.id); setMenu(undefined); }}>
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
          <ul className="status-list">
            {SELECTABLE_MODES.map((mode) => (
              <li key={mode}>
                <button type="button" onClick={() => { onSetMode(mode); setMenu(undefined); }}>
                  <span className="status-item-name">{mode}</span>
                  <span className="status-item-desc">{PERMISSION_MODE_DESCRIPTIONS[mode]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </span>
      <span
        className="status-cost"
        title={t("costTitle", { session: formatCost(state.sessionCostUsd), total: `$${state.totalCostUsd.toFixed(4)}` })}
      >
        {formatCost(state.sessionCostUsd)}
      </span>
    </div>
  );
}
