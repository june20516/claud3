import { describe, expect, it } from "vitest";

import { manageOnly } from "../src/gui/main/manageOnly.js";

describe("manageOnly", () => {
  it("관리 창이면 그 창을 돌려주고, 아니면 던진다", () => {
    const manage = { kind: "manage" as const, id: 1 };
    expect(manageOnly(manage, "readRulebook")).toBe(manage);
    expect(() => manageOnly({ kind: "chat" as const }, "saveRulebook")).toThrow(/saveRulebook/);
    expect(() => manageOnly({ kind: "start" as const }, "closeManage")).toThrow(/관리 창/);
  });
});
