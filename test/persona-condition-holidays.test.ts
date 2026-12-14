import { describe, expect, it } from "vitest";
import {
  BUILTIN_HOLIDAYS,
  FIXED_HOLIDAYS,
  holidayNames,
  holidayPhase,
} from "../src/persona/condition/holidays.js";

describe("holidayNames", () => {
  it("내장 표 연도는 대체공휴일도 원래 이름으로 돌려준다", () => {
    expect(holidayNames("2026-03-02", [])).toEqual(["삼일절"]);
    expect(holidayNames("2027-02-09", [])).toEqual(["설날"]);
    expect(holidayNames("2028-10-03", []).sort()).toEqual(["개천절", "추석"]);
    expect(holidayNames("2028-10-05", []).sort()).toEqual(["개천절", "추석"]);
  });

  it("범위 밖 연도는 고정일만 쓴다", () => {
    expect(holidayNames("2031-10-09", [])).toEqual(["한글날"]);
    expect(holidayNames("2031-02-01", [])).toEqual([]);
  });

  it("extra에 있는 날은 휴가가 붙는다", () => {
    expect(holidayNames("2026-12-24", ["2026-12-24"])).toEqual(["휴가"]);
    expect(holidayNames("2026-12-25", ["2026-12-25"])).toEqual(["크리스마스", "휴가"]);
  });

  it("표와 고정일 목록 규모", () => {
    expect(FIXED_HOLIDAYS).toHaveLength(10);
    // 부록 표의 연도별 날짜 수(범위는 펼치고 겹친 날은 항목마다 센다)
    const count = (year: string) => BUILTIN_HOLIDAYS.filter((h) => h.date.startsWith(year)).length;
    expect([2026, 2027, 2028, 2029, 2030].map((y) => count(String(y)))).toEqual([
      21, 24, 19, 20, 19,
    ]);
  });
});

describe("holidayPhase", () => {
  it("추석 묶음(2026-09-24~27)", () => {
    expect(holidayPhase("2026-09-23", [])).toEqual({ phase: "eve", name: "추석" });
    expect(holidayPhase("2026-09-25", [])).toEqual({ phase: "day", name: "추석" });
    expect(holidayPhase("2026-09-27", [])).toEqual({ phase: "day", name: "추석" });
    expect(holidayPhase("2026-09-28", [])).toEqual({ phase: "after", name: "추석" });
  });

  it("2027 설 묶음(2/6~2/9)", () => {
    expect(holidayPhase("2027-02-05", [])).toEqual({ phase: "eve", name: "설날" });
    expect(holidayPhase("2027-02-10", [])).toEqual({ phase: "after", name: "설날" });
  });

  it("2028 추석·개천절 겹침", () => {
    expect(holidayPhase("2028-10-03", [])).toEqual({ phase: "day", name: "추석" });
    expect(holidayPhase("2028-10-05", [])).toEqual({ phase: "day", name: "추석" });
    expect(holidayPhase("2028-10-06", [])).toEqual({ phase: "eve", name: "한글날" });
  });

  it("평범한 날과 그냥 주말은 null", () => {
    expect(holidayPhase("2026-12-14", [])).toBeNull();
    expect(holidayPhase("2026-12-12", [])).toBeNull();
  });

  it("개인 휴가는 이어진 공휴일과 한 묶음이다", () => {
    expect(holidayPhase("2026-12-24", ["2026-12-24"])).toEqual({ phase: "day", name: "휴가" });
  });

  it("day > eve > after 우선순위", () => {
    expect(holidayPhase("2026-10-08", [])).toEqual({ phase: "eve", name: "한글날" });
    expect(holidayPhase("2026-10-06", [])).toEqual({ phase: "after", name: "개천절" });
  });
});
