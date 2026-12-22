import { describe, expect, it, vi } from "vitest";
import { MissingApiKeyError } from "../src/auth.js";
import { loadAppServicesSteps, retryAction, type StartupKeys } from "../src/gui/main/startup.js";

describe("loadAppServicesSteps", () => {
  it("키 → 설정 → 공용 기능 순서로 돌고 결과를 돌려준다", async () => {
    const create = vi.fn((_keys: StartupKeys, config: { showThinking?: boolean }) => ({ config }));
    const result = await loadAppServicesSteps({
      readApiKey: async () => "k",
      readUserConfig: async () => ({ config: { showThinking: false }, warnings: ["w"] }),
      create,
    });
    expect(result).toEqual({ ok: true, services: { config: { showThinking: false } }, config: { showThinking: false }, warnings: ["w"] });
  });

  it("공용 기능에는 키 값이 아니라 키를 그때그때 읽는 함수를 넘긴다", async () => {
    let key = "k1";
    const readApiKey = vi.fn(async () => key);
    let keys: StartupKeys | undefined;
    await loadAppServicesSteps({
      readApiKey,
      readUserConfig: async () => ({ config: {}, warnings: [] }),
      create: (received) => {
        keys = received;
        return 1;
      },
    });
    key = "k2";
    expect(await keys?.api()).toBe("k2");
  });

  it("키가 없으면 키 안내 문구", async () => {
    const create = vi.fn();
    const result = await loadAppServicesSteps({
      readApiKey: async () => {
        throw new MissingApiKeyError();
      },
      readUserConfig: async () => ({ config: {}, warnings: [] }),
      create,
    });
    expect(result).toEqual({ ok: false, message: new MissingApiKeyError().message, kind: "apiKey" });
    expect(create).not.toHaveBeenCalled();
  });

  it("키를 읽다 다른 오류면 그 이유", async () => {
    const result = await loadAppServicesSteps({
      readApiKey: async () => {
        throw new Error("security 없음");
      },
      readUserConfig: async () => ({ config: {}, warnings: [] }),
      create: () => 1,
    });
    expect(result).toEqual({ ok: false, message: "API 키를 읽지 못했습니다: security 없음" });
  });

  it("설정 읽기나 공용 기능 만들기가 던지면 앱 시작 실패 문구", async () => {
    const configFailed = await loadAppServicesSteps({
      readApiKey: async () => "k",
      readUserConfig: async () => {
        throw new Error("EACCES");
      },
      create: () => 1,
    });
    expect(configFailed).toEqual({ ok: false, message: "앱을 시작하지 못했습니다: EACCES" });
    const createFailed = await loadAppServicesSteps({
      readApiKey: async () => "k",
      readUserConfig: async () => ({ config: {}, warnings: [] }),
      create: () => {
        throw new Error("깨짐");
      },
    });
    expect(createFailed).toEqual({ ok: false, message: "앱을 시작하지 못했습니다: 깨짐" });
  });
});

describe("retryAction", () => {
  it("공용 기능이 없으면 처음부터, 있는데 오류 화면이면 준비 단계만, 그 밖은 아무것도", () => {
    expect(retryAction({ hasServices: false, phase: "error" })).toBe("load");
    expect(retryAction({ hasServices: true, phase: "error" })).toBe("prepare");
    expect(retryAction({ hasServices: true, phase: "startup" })).toBe("none");
    expect(retryAction({ hasServices: false, phase: "loading" })).toBe("load");
  });
});
