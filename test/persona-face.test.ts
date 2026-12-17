import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { faceFor } from "../src/persona/face.js";

it("얼굴 이모지를 고른다", () => {
  expect(faceFor({ direction: null, intensity: "calm" })).toBe("😐");
  expect(faceFor({ direction: "hot", intensity: "extreme" })).toBe("🤬");
  expect(faceFor({ direction: "sunken", intensity: "normal" })).toBe("😮‍💨");
});

it("소스에 node: import가 없다", () => {
  const source = readFileSync(new URL("../src/persona/face.ts", import.meta.url), "utf8");
  expect(source).not.toContain('from "node:');
});
