import { describe, expect, it } from "vitest";
import { addDays, daysBetween, localDateKey, weekdayOf } from "../src/persona/condition/dates.js";

describe("condition dates", () => {
  it("로컬 시간 기준 날짜 키를 만든다", () => {
    expect(localDateKey(new Date(2026, 11, 14, 23, 59))).toBe("2026-12-14");
    expect(localDateKey(new Date(2026, 0, 5, 0, 0))).toBe("2026-01-05");
  });

  it("날짜를 더하고 뺀다", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2026-12-14", 0)).toBe("2026-12-14");
  });

  it("두 날짜 사이 일수를 센다(to - from)", () => {
    expect(daysBetween("2026-12-14", "2027-01-02")).toBe(19);
    expect(daysBetween("2027-01-02", "2026-12-14")).toBe(-19);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
  });

  it("요일을 돌려준다(0 일 ~ 6 토)", () => {
    expect(weekdayOf("2026-12-14")).toBe(1);
    expect(weekdayOf("2026-12-13")).toBe(0);
    expect(weekdayOf("2026-12-19")).toBe(6);
  });
});
