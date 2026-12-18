import { describe, expect, it } from "vitest";

import { SD_SHAPES, workshopView } from "../src/gui/renderer/side/workshop.js";
import type { AgentView } from "../src/gui/renderer/side/state.js";

function agent(id: string, over: Partial<AgentView> = {}): AgentView {
  return { agentId: id, description: `일 ${id}`, status: "running", startedAt: 0, tools: [], ...over };
}

describe("workshopView", () => {
  it("모양은 처음 본 순서대로 돌려 쓰고 한 바퀴 넘으면 번호를 붙인다", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const view = workshopView(ids.map((id) => agent(id)), ids);
    expect(SD_SHAPES).toBe(4);
    expect(view.map((w) => w.shape)).toEqual([0, 1, 2, 3, 0, 1]);
    expect(view.map((w) => w.number)).toEqual([undefined, undefined, undefined, undefined, 2, 2]);
  });

  it("order 순서로 늘어서고 order에 없는 것은 뒤에 붙는다", () => {
    const view = workshopView([agent("b"), agent("a"), agent("z")], ["a", "b"]);
    expect(view.map((w) => w.agentId)).toEqual(["a", "b", "z"]);
  });

  it("label은 description 앞 16자(코드 포인트)다", () => {
    const description = "😀".repeat(20);
    const [w] = workshopView([agent("a", { description })], ["a"]);
    expect(Array.from(w?.label ?? "")).toHaveLength(16);
  });

  it("상태를 표정으로 옮긴다", () => {
    const view = workshopView([agent("a"), agent("b", { status: "done" }), agent("c", { status: "failed" })], ["a", "b", "c"]);
    expect(view.map((w) => w.mood)).toEqual(["working", "done", "failed"]);
  });
});
