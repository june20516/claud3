import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { personaCreator, researchUsageCall } from "../src/app/personaCreator.js";
import type { Runner } from "../src/harness/runner.js";
import { fakeModelClient } from "./fakeModelClient.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const runner: Runner = {
  id: "fake",
  limits: [],
  open: () => {
    throw new Error("열리지 않아야 합니다");
  },
};

describe("personaCreator", () => {
  it("주어진 실행기·ModelClient·인격 폴더로 인격 만들기 흐름을 돌린다(기존 이름이면 덮어쓰기를 묻고, 취소하면 그 폴더에 쓰지 않음)", async () => {
    const personasDir = mkdtempSync(join(tmpdir(), "pc-app-"));
    dirs.push(personasDir);
    const printed: string[] = [];
    const asked: string[] = [];
    const create = personaCreator({
      runner,
      modelClient: fakeModelClient({ failure: "부르지 않음" }).client,
      recordResearch: () => undefined,
      personasDir,
    });
    await create("Bad Name", { ask: async () => undefined, print: (text) => printed.push(text), signal: new AbortController().signal });
    expect(printed.join("\n")).toContain("사용법: /persona-create");
    await create("mio", {
      ask: async ({ questions }) => {
        asked.push(...questions.map((question) => question.header));
        return undefined;
      },
      print: (text) => printed.push(text),
      signal: new AbortController().signal,
    });
    expect(asked).toEqual(["참고 자료"]);
    expect(printed.at(-1)).toBe("인격 만들기를 취소했습니다");
  });
});

describe("researchUsageCall", () => {
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, webSearchRequests: 1 };

  it("모델이 하나면 그 모델의 금액이 전체 금액이다", () => {
    const call = researchUsageCall({ "claude-opus-5-5": usage }, 0.3);
    expect(call).toMatchObject({ kind: "personaResearch", usd: 0.3, modelUsd: { "claude-opus-5-5": 0.3 } });
  });

  it("모델이 여럿이면 모델별 금액을 모르니 modelUsd를 넣지 않는다(전체 금액이 모델마다 두 번 잡히지 않게)", () => {
    const call = researchUsageCall({ "claude-opus-5-5": usage, "claude-haiku-5-5": usage }, 0.3);
    expect(call.usd).toBe(0.3);
    expect(call).not.toHaveProperty("modelUsd");
  });
});
