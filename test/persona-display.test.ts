import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { personaColor, personaDisplay } from "../src/persona/display.js";
import { faceFor } from "../src/persona/face.js";
import { initialMood, readMood } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import type { PersonaSnapshot } from "../src/persona/runtime.js";

const profile = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function snapshot(): PersonaSnapshot {
  const state = { ...initialMood(new Date("2026-12-17T00:00:00Z")), stress: 80 };
  return { profile, state, reading: readMood(state.stress, state.dopamine) };
}

describe("personaDisplay", () => {
  it("얼굴·이름·소개를 스냅숏에서 가져온다", () => {
    const shot = snapshot();
    const display = personaDisplay(shot);
    expect(display.face).toBe(faceFor(shot.reading));
    expect(display.displayName).toBe(profile.displayName);
    expect(display.summary).toBe(profile.summary);
    expect(display.name).toBe(profile.name);
  });

  it("수치 없이 정해진 키만 담고, 최근 행동은 있을 때만 넣는다", () => {
    expect(Object.keys(personaDisplay(snapshot()))).toEqual(["name", "displayName", "summary", "color", "face"]);
    expect(Object.keys(personaDisplay(snapshot(), "(한숨)"))).toEqual([
      "name",
      "displayName",
      "summary",
      "color",
      "face",
      "latestAction",
    ]);
  });
});

describe("personaColor", () => {
  it("같은 이름은 같은 색이고 hsl 형식이다", () => {
    expect(personaColor("yuri")).toBe(personaColor("yuri"));
    expect(personaColor("yuri")).toMatch(/^hsl\(\d+ 55% 45%\)$/);
  });
});
