import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAllowRules } from "../src/harness/permissionRules/save.js";
import { createHarnessStore } from "../src/harness/store/store.js";

const PROJECT = "/work/app";
let configDir: string;

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), "claud3-save-"));
});
afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

function newStore() {
  return createHarnessStore({ configDir, onWarning: () => undefined });
}

describe("saveAllowRules", () => {
  it("global이면 전역 permissions.json의 allow 뒤에 붙이고 다른 값은 둔다", async () => {
    const store = newStore();
    await store.writePermissions({ allow: ["Read"], ask: ["Bash(git push *)"], deny: [], newProjects: "apply" });
    await saveAllowRules(store, PROJECT, ["Bash(npm test *)", "Read"], "global");
    expect(await store.readPermissions()).toEqual({
      allow: ["Read", "Bash(npm test *)"],
      ask: ["Bash(git push *)"],
      deny: [],
      newProjects: "apply",
    });
  });

  it("project면 그 프로젝트 파일의 allow에 붙이고 신뢰 값은 둔다", async () => {
    const store = newStore();
    await store.writeProject(PROJECT, { trusted: true, applyGlobal: false, permissions: { allow: [], ask: [], deny: ["Bash(rm *)"] } });
    await saveAllowRules(store, PROJECT, ["Edit(src/**)"], "project");
    expect(await store.readProject(PROJECT)).toEqual({
      trusted: true,
      applyGlobal: false,
      permissions: { allow: ["Edit(src/**)"], ask: [], deny: ["Bash(rm *)"] },
    });
    expect((await store.readPermissions()).allow).toEqual([]);
  });

  it("전역 파일이 깨져 있으면 덮어쓰지 않고 던진다", async () => {
    const store = newStore();
    await mkdir(store.paths.root, { recursive: true });
    await writeFile(store.paths.permissions, "{ 깨짐");
    await expect(saveAllowRules(store, PROJECT, ["Read"], "global")).rejects.toThrow();
  });
});
