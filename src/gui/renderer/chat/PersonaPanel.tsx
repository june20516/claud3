import { useEffect, useRef } from "react";

import type { PersonaDisplay } from "../../../persona/display.js";
import { t } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";

export const PANEL_MIN_WIDTH = 200;
export const PANEL_MAX_WIDTH = 480;

export interface PersonaPanelProps {
  display: PersonaDisplay;
  monologueLine?: string;
  /** 설정의 혼잣말 표시 여부(WindowState에는 없어 props로 받는다) */
  showThinking: boolean;
  collapsed: boolean;
  width: number;
  onResize(width: number): void;
  onToggle(): void;
}

function clampWidth(width: number): number {
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, width));
}

export function PersonaPanel(props: PersonaPanelProps) {
  const { display, monologueLine, showThinking, collapsed, width, onResize, onToggle } = props;
  const dragCleanup = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => dragCleanup.current?.(), []);

  if (collapsed) {
    return (
      <div
        className="persona-portrait"
        data-testid="persona-portrait"
        style={personaColorStyle(display.color)}
        onDoubleClick={onToggle}
        title={display.displayName}
      >
        <span className="persona-face">{display.face}</span>
        <span className="persona-initial">{Array.from(display.displayName)[0] ?? ""}</span>
        {showThinking && monologueLine !== undefined && (
          <span className="persona-bubble" data-testid="monologue-bubble">{monologueLine}</span>
        )}
      </div>
    );
  }

  const startDrag = (event: React.MouseEvent) => {
    event.preventDefault(); // 끄는 동안 글자가 선택되지 않게
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (move: MouseEvent) => onResize(clampWidth(startWidth + move.clientX - startX));
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", stop);
      dragCleanup.current = undefined;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", stop);
    dragCleanup.current = stop;
  };

  return (
    <aside className="persona-panel" style={{ width }} onDoubleClick={onToggle}>
      <span className="persona-volume" aria-disabled="true" title={t("voiceNotReady")}>🔇</span>
      <div className="persona-face-big" style={personaColorStyle(display.color)}>{display.face}</div>
      <div className="persona-name">{display.displayName}</div>
      {display.latestAction !== undefined && <div className="persona-action">{display.latestAction}</div>}
      {showThinking && monologueLine !== undefined && (
        <div className="persona-bubble" data-testid="monologue-bubble">{monologueLine}</div>
      )}
      <div
        className="persona-resize"
        data-testid="panel-resize"
        role="separator"
        aria-label={t("panelResize")}
        onMouseDown={startDrag}
        onDoubleClick={(event) => event.stopPropagation()}
      />
    </aside>
  );
}
