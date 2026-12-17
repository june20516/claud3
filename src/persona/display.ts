import { faceFor } from "./face.js";
import type { PersonaSnapshot } from "./runtime.js";

/** 화면에 보이는 인격 표시. 수치(stress·dopamine·관계·기억)는 담지 않는다. */
export interface PersonaDisplay {
  name: string;
  displayName: string;
  summary: string;
  color: string;
  face: string;
  latestAction?: string;
}

/** 이름의 UTF-16 코드 합으로 색상(H)을 정한다. */
export function personaColor(name: string): string {
  let sum = 0;
  for (let i = 0; i < name.length; i++) {
    sum += name.charCodeAt(i);
  }
  return `hsl(${sum % 360} 55% 45%)`;
}

export function personaDisplay(snapshot: PersonaSnapshot, latestAction?: string): PersonaDisplay {
  const { profile, reading } = snapshot;
  const display: PersonaDisplay = {
    name: profile.name,
    displayName: profile.displayName,
    summary: profile.summary,
    color: personaColor(profile.name),
    face: faceFor(reading),
  };
  if (latestAction !== undefined) {
    display.latestAction = latestAction;
  }
  return display;
}
