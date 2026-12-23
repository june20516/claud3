import { describe, expect, it } from "vitest";
import { newSkillDocument, parseSkillDocument, skillNameOf } from "../src/harness/config/skillDocument.js";

describe("skillNameOf", () => {
  it("앞머리 name, 없거나 비었으면 폴더 이름", () => {
    expect(skillNameOf("---\nname: a\n---\n", "dir")).toBe("a");
    expect(skillNameOf("---\nname:\n---\n", "dir")).toBe("dir");
    expect(skillNameOf("본문만", "dir")).toBe("dir");
  });
});

describe("newSkillDocument", () => {
  it.each(["PR을 검토할 때: 쓴다", '"따옴표"로 시작하고 "끝남"', "'작은따옴표'", "# 주석 모양 - 목록", "a: b # c"])(
    "설명 %s을 그대로 다시 읽는다",
    (description) => {
      const document = parseSkillDocument(newSkillDocument("review-pr", description));
      expect(document.fields).toEqual({ name: "review-pr", description });
      expect(document.body.trim()).toBe("# review-pr");
    },
  );
});
