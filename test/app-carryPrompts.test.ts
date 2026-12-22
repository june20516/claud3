import { describe, expect, it } from "vitest";
import { GREETING_REQUEST, SUMMARY_REQUEST, handoffRequest } from "../src/app/carryPrompts.js";

describe("이어가기 요청 글", () => {
  it("요약 요청은 담을 항목과 도구를 쓰지 말라는 말을 담는다", () => {
    for (const word of ["목표", "결정", "남은 일", "파일", "도구"]) {
      expect(SUMMARY_REQUEST).toContain(word);
    }
  });

  it("인수인계 요청은 받는 인격의 이름으로 시작하고 같은 항목을 담는다", () => {
    const request = handoffRequest("유리");
    expect(request.startsWith("유리에게 이 일을 넘깁니다")).toBe(true);
    for (const word of ["목표", "결정", "남은 일", "파일", "도구"]) {
      expect(request).toContain(word);
    }
  });

  it("첫 마디 요청은 인사와 이어갈 일을 청한다", () => {
    expect(GREETING_REQUEST).toContain("인사");
    expect(GREETING_REQUEST).toContain("이어갈 일");
  });
});
