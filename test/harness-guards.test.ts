import { describe, expect, it } from "vitest";
import { isRecord } from "../src/harness/guards.js";

describe("isRecord", () => {
  it("배열이 아닌 객체만 true", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("a")).toBe(false);
  });
});
