import { describe, expect, it } from "vitest";
import { carryOverSection, parseCarryOver, subjectParticle, type CarryOver } from "../src/harness/carryOver.js";

const handoffHead = "## 이어받은 대화\n\n";
const handoffTail = " 남긴 인수인계 글입니다. 이 글을 바탕으로 일을 이어받습니다.\n\n글";

describe("carryOverSection", () => {
  it("요약 문단", () => {
    expect(carryOverSection({ kind: "summary", fromSessionId: "s1", text: "요약 글" })).toBe(
      "## 이어받은 대화\n\n이전 세션에서 이어지는 대화입니다. 아래는 이전 대화의 요약입니다.\n\n요약 글",
    );
  });

  it("인수인계 문단은 표시 이름과 조사", () => {
    const carryOver: CarryOver = { kind: "handoff", fromSessionId: "s1", fromPersona: "yuri", fromDisplayName: "유리", text: "글" };
    expect(carryOverSection(carryOver)).toBe(`${handoffHead}유리가${handoffTail}`);
    expect(carryOverSection({ ...carryOver, fromDisplayName: "민준" })).toBe(`${handoffHead}민준이${handoffTail}`);
  });

  it("표시 이름이 없으면 인격 이름, 그것도 없으면 이전 담당", () => {
    const carryOver: CarryOver = { kind: "handoff", fromSessionId: "s1", text: "글" };
    expect(carryOverSection({ ...carryOver, fromPersona: "yuri" })).toBe(`${handoffHead}yuri가${handoffTail}`);
    expect(carryOverSection(carryOver)).toBe(`${handoffHead}이전 담당이${handoffTail}`);
  });
});

describe("subjectParticle", () => {
  it("받침이 있는 한글이면 이, 그 밖은 가", () => {
    expect(subjectParticle("민준")).toBe("이");
    expect(subjectParticle("유리")).toBe("가");
    expect(subjectParticle("Rapi")).toBe("가");
    expect(subjectParticle("R2")).toBe("가");
  });
});

describe("parseCarryOver", () => {
  const full: CarryOver = { kind: "handoff", fromSessionId: "s1", fromPersona: "yuri", fromDisplayName: "유리", text: "글" };

  it("맞는 값은 그대로 읽는다", () => {
    expect(parseCarryOver(full)).toEqual(full);
    expect(parseCarryOver({ kind: "summary", fromSessionId: "s1", text: "글" })).toEqual({ kind: "summary", fromSessionId: "s1", text: "글" });
  });

  it("kind·fromSessionId·text가 글이 아니면 undefined", () => {
    expect(parseCarryOver({ ...full, kind: "other" })).toBeUndefined();
    expect(parseCarryOver({ ...full, fromSessionId: 1 })).toBeUndefined();
    expect(parseCarryOver({ ...full, text: undefined })).toBeUndefined();
    expect(parseCarryOver("글")).toBeUndefined();
    expect(parseCarryOver(undefined)).toBeUndefined();
  });

  it("글이 아닌 선택 필드는 그 필드만 버린다", () => {
    expect(parseCarryOver({ ...full, fromPersona: 1, fromDisplayName: null })).toEqual({ kind: "handoff", fromSessionId: "s1", text: "글" });
  });
});
