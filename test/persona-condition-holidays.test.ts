import { describe, expect, it } from "vitest";
import { addDays } from "../src/persona/condition/dates.js";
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

describe("내장 표 스냅샷", () => {
  // 작성 시점 spec 부록에서 옮긴 값이다. 부록을 고치면 함께 고친다(범위는 펼치고, 개천절·추석처럼 겹친 날은 두 번 나온다).
  const APPENDIX: Record<string, string[]> = {
    "2026": ["01-01", "02-16", "02-17", "02-18", "03-01", "03-02", "05-01", "05-05", "05-24", "05-25", "06-06", "07-17", "08-15", "08-17", "09-24", "09-25", "09-26", "10-03", "10-05", "10-09", "12-25"],
    "2027": ["01-01", "02-06", "02-07", "02-08", "02-09", "03-01", "05-01", "05-03", "05-05", "05-13", "06-06", "07-17", "07-19", "08-15", "08-16", "09-14", "09-15", "09-16", "10-03", "10-04", "10-09", "10-11", "12-25", "12-27"],
    "2028": ["01-01", "01-26", "01-27", "01-28", "03-01", "05-01", "05-02", "05-05", "06-06", "07-17", "08-15", "10-02", "10-03", "10-03", "10-04", "10-05", "10-05", "10-09", "12-25"],
    "2029": ["01-01", "02-12", "02-13", "02-14", "03-01", "05-01", "05-05", "05-07", "05-20", "05-21", "06-06", "07-17", "08-15", "09-21", "09-22", "09-23", "09-24", "10-03", "10-09", "12-25"],
    "2030": ["01-01", "02-02", "02-03", "02-04", "02-05", "03-01", "05-01", "05-05", "05-06", "05-09", "06-06", "07-17", "08-15", "09-11", "09-12", "09-13", "10-03", "10-09", "12-25"],
  };

  it.each(Object.entries(APPENDIX))("%s년 날짜 목록이 부록과 같다", (year, monthDays) => {
    const dates = BUILTIN_HOLIDAYS.filter((h) => h.date.startsWith(year)).map((h) => h.date.slice(5)).sort();
    expect(dates).toEqual(monthDays);
  });

  it("내장 표 마지막 날(2030-12-31)과 고정일 첫 해(2031-01-01) 경계", () => {
    expect(holidayNames("2030-12-31", [])).toEqual([]);
    expect(holidayNames("2031-01-01", [])).toEqual(["신정"]);
    expect(holidayPhase("2030-12-31", [])).toEqual({ phase: "eve", name: "신정" });
    expect(holidayPhase("2031-01-02", [])).toEqual({ phase: "after", name: "신정" });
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

  it("개인 휴가가 14일보다 길어도 앞뒤 경계와 안쪽 판정이 일관된다", () => {
    for (const length of [14, 15, 20, 30]) {
      const leave = Array.from({ length }, (_, i) => addDays("2031-03-04", i));
      const last = leave[length - 1];
      expect(holidayPhase("2031-03-03", leave)).toEqual({ phase: "eve", name: "휴가" });
      for (const date of leave) {
        expect(holidayPhase(date, leave)).toEqual({ phase: "day", name: "휴가" });
      }
      expect(holidayPhase(addDays(last, 1), leave)).toEqual({ phase: "after", name: "휴가" });
      expect(holidayPhase(addDays(last, 2), leave)).toBeNull();
    }
  });

  it("긴 휴가가 설날과 붙어도 묶음 이름은 기준일과 상관없이 같다", () => {
    // 2027-01-11부터 40일 휴가는 2027 설 연휴(02-06~09)와 이어져 한 묶음(01-09~02-21)이 된다.
    const leave = Array.from({ length: 40 }, (_, i) => addDays("2027-01-11", i));
    expect(holidayPhase("2027-01-08", leave)).toEqual({ phase: "eve", name: "설날" });
    for (let date = "2027-01-09"; date <= "2027-02-21"; date = addDays(date, 1)) {
      expect(holidayPhase(date, leave)).toEqual({ phase: "day", name: "설날" });
    }
    expect(holidayPhase("2027-02-22", leave)).toEqual({ phase: "after", name: "설날" });
  });
});
