import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigBrokenError,
  isRulebookFileName,
  readUserConfig,
  resolvePermissionMode,
  userConfigAppSettings,
  writeUserConfig,
} from "../src/userConfig.js";

describe("readUserConfig", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-config-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeConfig(text: string): Promise<void> {
    await writeFile(join(dir, "config.json"), text, "utf8");
  }

  it("파일이 없으면 빈 설정이고 경고도 없다", async () => {
    expect(await readUserConfig(dir)).toEqual({ config: {}, warnings: [] });
  });

  it("permissionMode를 읽는다", async () => {
    await writeConfig(JSON.stringify({ permissionMode: "acceptEdits" }));
    expect(await readUserConfig(dir)).toEqual({ config: { permissionMode: "acceptEdits" }, warnings: [] });
  });

  it("permissionMode bypass를 읽는다", async () => {
    await writeConfig(JSON.stringify({ permissionMode: "bypass" }));
    expect(await readUserConfig(dir)).toEqual({ config: { permissionMode: "bypass" }, warnings: [] });
  });

  it("알 수 없는 권한 모드는 무시하고 경고한다", async () => {
    await writeConfig(JSON.stringify({ permissionMode: "yolo" }));
    const { config, warnings } = await readUserConfig(dir);

    expect(config).toEqual({});
    expect(warnings).toEqual([
      `${join(dir, "config.json")}: 알 수 없는 권한 모드: yolo (default, acceptEdits, plan, auto, bypass)`,
    ]);
  });

  it("holidays의 잘못된 값만 경고하고 버린다. permissionMode는 그대로 쓴다", async () => {
    await writeConfig(
      JSON.stringify({ holidays: ["2026-12-24", "2026-02-30", "20261224", 5], permissionMode: "plan" }),
    );
    const { config, warnings } = await readUserConfig(dir);

    expect(config).toEqual({ holidays: ["2026-12-24"], permissionMode: "plan" });
    const prefix = `${join(dir, "config.json")}: `;
    expect(warnings).toEqual([
      `${prefix}holidays의 날짜 형식이 아닙니다: 2026-02-30`,
      `${prefix}holidays의 날짜 형식이 아닙니다: 20261224`,
      `${prefix}holidays의 날짜 형식이 아닙니다: 5`,
    ]);
  });

  it("showThinking false를 읽는다", async () => {
    await writeConfig(JSON.stringify({ showThinking: false }));
    expect(await readUserConfig(dir)).toEqual({ config: { showThinking: false }, warnings: [] });
  });

  it("showThinking이 불리언이 아니면 경고 하나를 내고 키를 넣지 않는다", async () => {
    await writeConfig(JSON.stringify({ showThinking: "no" }));
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: showThinking 값을 무시했습니다: "no"`],
    });
  });

  it("guiTheme 문자열 값을 그대로 읽는다", async () => {
    await writeConfig(JSON.stringify({ guiTheme: "dark" }));
    expect(await readUserConfig(dir)).toEqual({ config: { guiTheme: "dark" }, warnings: [] });
  });

  it.each([[3, "3"], ["blue", '"blue"']])("guiTheme %j는 경고 하나를 내고 키를 넣지 않는다", async (value, shown) => {
    await writeConfig(JSON.stringify({ guiTheme: value }));
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: guiTheme 값을 무시했습니다: ${shown}`],
    });
  });

  it("writeUserConfig는 깨진 파일이나 객체가 아닌 파일이면 ConfigBrokenError를 던진다", async () => {
    await writeConfig("{ 깨짐");
    await expect(writeUserConfig({ showThinking: false }, dir)).rejects.toBeInstanceOf(ConfigBrokenError);
    await writeConfig("[]");
    await expect(writeUserConfig({ showThinking: false }, dir)).rejects.toBeInstanceOf(ConfigBrokenError);
  });

  it("isRulebookFileName은 경로가 아닌 파일 이름만 받는다", () => {
    expect(isRulebookFileName("AGENTS.md")).toBe(true);
    for (const name of ["", ".", "..", "a/b.md", "a\\b.md", 1]) {
      expect(isRulebookFileName(name)).toBe(false);
    }
  });

  it("writeUserConfig({ showThinking })는 다른 키를 보존한다", async () => {
    await writeConfig(JSON.stringify({ permissionMode: "plan", holidays: ["2026-12-25"] }));
    await writeUserConfig({ showThinking: false }, dir);
    expect((await readUserConfig(dir)).config).toEqual({
      permissionMode: "plan",
      holidays: ["2026-12-25"],
      showThinking: false,
    });
  });

  it("writeUserConfig({ guiTheme })는 다른 키를 보존한다", async () => {
    await writeConfig(JSON.stringify({ permissionMode: "plan", showThinking: false }));
    await writeUserConfig({ guiTheme: "light" }, dir);
    expect((await readUserConfig(dir)).config).toEqual({
      permissionMode: "plan",
      showThinking: false,
      guiTheme: "light",
    });
  });

  it("holidays가 배열이 아니면 경고 하나", async () => {
    await writeConfig(JSON.stringify({ holidays: "2026-12-24" }));
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: holidays는 날짜 문자열 배열이어야 합니다`],
    });
  });

  it("holidays만 있어도 읽는다", async () => {
    await writeConfig(JSON.stringify({ holidays: ["2026-12-24"] }));
    expect(await readUserConfig(dir)).toEqual({ config: { holidays: ["2026-12-24"] }, warnings: [] });
  });

  it("holidays에 유효한 날짜가 없으면 키를 넣지 않는다", async () => {
    await writeConfig(JSON.stringify({ holidays: [] }));
    expect(await readUserConfig(dir)).toEqual({ config: {}, warnings: [] });

    await writeConfig(JSON.stringify({ holidays: ["20261224"] }));
    expect((await readUserConfig(dir)).config).toEqual({});
  });

  it("holidays의 중복 날짜는 한 번만 넣는다", async () => {
    await writeConfig(JSON.stringify({ holidays: ["2026-12-24", "2026-12-25", "2026-12-24"] }));
    expect(await readUserConfig(dir)).toEqual({ config: { holidays: ["2026-12-24", "2026-12-25"] }, warnings: [] });
  });

  it("holidays 안의 객체·배열 값은 JSON으로 보여 준다", async () => {
    await writeConfig(JSON.stringify({ holidays: [{ date: "2026-12-24" }, ["2026-12-25"], null] }));
    const prefix = `${join(dir, "config.json")}: holidays의 날짜 형식이 아닙니다: `;
    expect((await readUserConfig(dir)).warnings).toEqual([
      `${prefix}{"date":"2026-12-24"}`,
      `${prefix}["2026-12-25"]`,
      `${prefix}null`,
    ]);
  });

  it("JSON이 깨졌거나 객체가 아니면 무시하고 경고하며 깨졌다고 알린다", async () => {
    await writeConfig("{ 깨진");
    const broken = await readUserConfig(dir);
    expect(broken.warnings).toEqual([`${join(dir, "config.json")}: JSON 형식이 아닙니다`]);
    expect(broken.broken).toBe(true);

    await writeConfig("[]");
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: JSON 객체가 아닙니다`],
      broken: true,
    });
  });

  it("permissionMode가 없으면 빈 설정이다", async () => {
    await writeConfig(JSON.stringify({ other: 1 }));
    expect(await readUserConfig(dir)).toEqual({ config: {}, warnings: [] });
  });

  it("rulebookNames를 읽고, 파일 이름이 아닌 값만 경고하고 버린다", async () => {
    await writeConfig(JSON.stringify({ rulebookNames: ["AGENTS.md", "a/b.md", "", 3, ".", "..", "a\\b", "GEMINI.md"] }));
    const { config, warnings } = await readUserConfig(dir);
    expect(config).toEqual({ rulebookNames: ["AGENTS.md", "GEMINI.md"] });
    const prefix = `${join(dir, "config.json")}: `;
    expect(warnings).toEqual([
      `${prefix}rulebookNames의 파일 이름이 아닙니다: a/b.md`,
      `${prefix}rulebookNames의 파일 이름이 아닙니다: `,
      `${prefix}rulebookNames의 파일 이름이 아닙니다: 3`,
      `${prefix}rulebookNames의 파일 이름이 아닙니다: .`,
      `${prefix}rulebookNames의 파일 이름이 아닙니다: ..`,
      `${prefix}rulebookNames의 파일 이름이 아닙니다: a\\b`,
    ]);
  });

  it("rulebookNames가 배열이 아니면 경고하고 기본값을 쓰도록 키를 넣지 않는다", async () => {
    await writeConfig(JSON.stringify({ rulebookNames: "AGENTS.md" }));
    const { config, warnings } = await readUserConfig(dir);
    expect(config).toEqual({});
    expect(warnings).toEqual([`${join(dir, "config.json")}: rulebookNames는 파일 이름 문자열 배열이어야 합니다`]);
  });

  it("빈 rulebookNames는 프로젝트 룰북을 읽지 않는다는 뜻으로 그대로 둔다", async () => {
    await writeConfig(JSON.stringify({ rulebookNames: [] }));
    expect(await readUserConfig(dir)).toEqual({ config: { rulebookNames: [] }, warnings: [] });
  });

  it("새 키를 읽고 틀린 값은 그 값만 경고하고 버린다", async () => {
    await writeConfig(
      JSON.stringify({
        uiLanguage: "en",
        prices: {
          "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
          bad: { input: -1, output: 1, cacheRead: 1, cacheWrite: 1 },
        },
        shortcuts: { find: "CmdOrCtrl+G", focusInput: "", nope: 3 },
        keys: { api: { changedOn: "2026-12-03", changedAt: "2026-12-03T05:10:00.000Z" }, admin: { changedOn: "어제" } },
        costSync: { apiKeyId: "apikey_01" },
      }),
    );
    const { config, warnings } = await readUserConfig(dir);

    expect(config.uiLanguage).toBe("en");
    expect(config.prices).toEqual({ "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } });
    expect(config.shortcuts).toEqual({ find: "CmdOrCtrl+G", focusInput: "" });
    expect(config.keys).toEqual({ api: { changedOn: "2026-12-03", changedAt: "2026-12-03T05:10:00.000Z" } });
    expect(config.costSync).toEqual({ apiKeyId: "apikey_01" });
    const prefix = `${join(dir, "config.json")}: `;
    expect(warnings).toEqual([
      `${prefix}prices.bad 값을 무시했습니다`,
      `${prefix}shortcuts.nope 값을 무시했습니다`,
      `${prefix}keys.admin 값을 무시했습니다`,
    ]);
  });

  it("키를 바꾼 시각이 시각이 아니면 그 값만 경고하고 날짜는 둔다", async () => {
    await writeConfig(JSON.stringify({ keys: { api: { changedOn: "2026-12-03", changedAt: "어제 오후" } } }));
    expect(await readUserConfig(dir)).toEqual({
      config: { keys: { api: { changedOn: "2026-12-03" } } },
      warnings: [`${join(dir, "config.json")}: keys.api.changedAt 값을 무시했습니다`],
    });
  });

  it("uiLanguage가 목록 밖이면 경고하고 키를 넣지 않는다", async () => {
    await writeConfig(JSON.stringify({ uiLanguage: "fr" }));
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: uiLanguage 값을 무시했습니다: "fr"`],
    });
  });

  it.each([1001, "4", null])("prices의 칸이 %j이면 그 모델을 버린다", async (input) => {
    await writeConfig(JSON.stringify({ prices: { m: { input, output: 1, cacheRead: 1, cacheWrite: 1 } } }));
    const { config, warnings } = await readUserConfig(dir);

    expect(config).toEqual({});
    expect(warnings).toHaveLength(1);
  });

  it("prices의 경계값 0과 1000은 읽는다", async () => {
    const price = { input: 0, output: 1000, cacheRead: 0, cacheWrite: 1000 };
    await writeConfig(JSON.stringify({ prices: { m: price } }));
    expect(await readUserConfig(dir)).toEqual({ config: { prices: { m: price } }, warnings: [] });
  });

  it.each(["prices", "shortcuts", "keys", "costSync"])("%s가 객체가 아니면 경고하고 키를 넣지 않는다", async (key) => {
    await writeConfig(JSON.stringify({ [key]: ["x"] }));
    const { config, warnings } = await readUserConfig(dir);

    expect(config).toEqual({});
    expect(warnings).toHaveLength(1);
  });

  it("prices·shortcuts의 틀린 값은 경고에 보이지 않는다(키를 잘못 붙여 넣었을 수 있다)", async () => {
    await writeConfig(JSON.stringify({ prices: { m: "sk-ant-secret" }, shortcuts: "sk-ant-secret" }));
    const { warnings } = await readUserConfig(dir);
    expect(warnings).toEqual([
      `${join(dir, "config.json")}: prices.m 값을 무시했습니다`,
      `${join(dir, "config.json")}: shortcuts 값을 무시했습니다`,
    ]);
  });

  it("costSync.apiKeyId가 빈 글이면 경고하고 키를 넣지 않는다", async () => {
    await writeConfig(JSON.stringify({ costSync: { apiKeyId: "" } }));
    expect(await readUserConfig(dir)).toEqual({
      config: {},
      warnings: [`${join(dir, "config.json")}: costSync.apiKeyId 값을 무시했습니다`],
    });
  });

  it("keys와 costSync의 틀린 값은 경고에 보이지 않는다", async () => {
    await writeConfig(
      JSON.stringify({ keys: { api: "sk-ant-secret" }, costSync: { apiKeyId: ["sk-ant-secret"] } }),
    );
    const { config, warnings } = await readUserConfig(dir);

    expect(config).toEqual({});
    expect(warnings).toHaveLength(2);
    expect(warnings.join()).not.toContain("sk-ant-secret");
  });
});

describe("resolvePermissionMode", () => {
  it("CLI → 앱 설정 → default 순서(Claude Code 설정은 읽지 않는다)", () => {
    expect(resolvePermissionMode("plan", { permissionMode: "acceptEdits" })).toBe("plan");
    expect(resolvePermissionMode(undefined, { permissionMode: "acceptEdits" })).toBe("acceptEdits");
    expect(resolvePermissionMode(undefined, {})).toBe("default");
  });

  it("CLI의 bypass가 우선한다", () => {
    expect(resolvePermissionMode("bypass", { permissionMode: "plan" })).toBe("bypass");
  });
});

describe("userConfigAppSettings", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-config-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("앱 설정의 기본 권한 모드를 읽고 다른 키는 두고 쓴다", async () => {
    await writeFile(join(dir, "config.json"), JSON.stringify({ holidays: ["2026-12-25"] }), "utf8");
    const settings = userConfigAppSettings(dir);
    expect(await settings.readPermissionMode()).toBeUndefined();
    await settings.writePermissionMode("plan");
    expect(await settings.readPermissionMode()).toBe("plan");
    expect((await readUserConfig(dir)).config).toEqual({ holidays: ["2026-12-25"], permissionMode: "plan" });
  });
});
