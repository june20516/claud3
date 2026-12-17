import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editDiff } from "../src/diffModel.js";

describe("editDiff", () => {
  it("Edit는 old_string과 new_string의 줄 차이를 낸다", () => {
    const result = editDiff("Edit", { file_path: "a.ts", old_string: "a\nb", new_string: "a\nc" });
    expect(result).toEqual({
      path: "a.ts",
      added: 1,
      removed: 1,
      lines: [
        { kind: "context", text: "a", oldNo: 1, newNo: 1 },
        { kind: "remove", text: "b", oldNo: 2 },
        { kind: "add", text: "c", newNo: 2 },
      ],
    });
  });

  it("MultiEdit는 edits를 차례로 이어 붙인다", () => {
    const result = editDiff("MultiEdit", {
      file_path: "a.ts",
      edits: [
        { old_string: "x", new_string: "y" },
        { old_string: "p", new_string: "q" },
      ],
    });
    expect(result?.added).toBe(2);
    expect(result?.removed).toBe(2);
    expect(result?.lines.map((line) => line.kind)).toEqual(["remove", "add", "remove", "add"]);
  });

  it("Write는 content 전체를 add로 낸다", () => {
    const result = editDiff("Write", { file_path: "n.ts", content: "x\ny" });
    expect(result?.added).toBe(2);
    expect(result?.removed).toBe(0);
    expect(result?.lines).toEqual([
      { kind: "add", text: "x", newNo: 1 },
      { kind: "add", text: "y", newNo: 2 },
    ]);
  });

  it("다른 도구와 틀린 형식은 undefined", () => {
    expect(editDiff("Bash", { command: "ls" })).toBeUndefined();
    expect(editDiff("Edit", { file_path: "a.ts", old_string: 1, new_string: "b" })).toBeUndefined();
    expect(editDiff("MultiEdit", { file_path: "a.ts", edits: [{ old_string: 1 }] })).toBeUndefined();
    expect(editDiff("Write", { content: "x" })).toBeUndefined();
  });
});

it("소스에 node: import가 없다", () => {
  const source = readFileSync(new URL("../src/diffModel.ts", import.meta.url), "utf8");
  expect(source).not.toContain('from "node:');
});
