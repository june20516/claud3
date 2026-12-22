import { describe, expect, it, vi } from "vitest";
import { checkKey, type FetchLike } from "../src/gui/main/keyCheck.js";

function fetchWith(status: number): FetchLike & ReturnType<typeof vi.fn> {
  return vi.fn(async () => ({ status, json: async () => ({}) }));
}

describe("checkKey", () => {
  it("API 키는 /v1/models?limit=1을 x-api-key로 부른다", async () => {
    const fetch = fetchWith(200);
    expect(await checkKey("api", "sk-ant-api03-SECRET", fetch)).toBe("ok");
    const [url, init] = fetch.mock.calls[0] as Parameters<FetchLike>;
    expect(url).toBe("https://api.anthropic.com/v1/models?limit=1");
    expect(url).not.toContain("SECRET");
    expect(init.headers["x-api-key"]).toBe("sk-ant-api03-SECRET");
    expect(init.headers["anthropic-version"]).toBe("2026-10-21");
  });

  it("Admin 키는 /v1/organizations/me를 부른다", async () => {
    const fetch = fetchWith(200);
    expect(await checkKey("admin", "sk-ant-admin01-SECRET", fetch)).toBe("ok");
    expect((fetch.mock.calls[0] as Parameters<FetchLike>)[0]).toBe("https://api.anthropic.com/v1/organizations/me");
  });

  it("401·403은 unauthorized", async () => {
    expect(await checkKey("api", "k", fetchWith(401))).toBe("unauthorized");
    expect(await checkKey("admin", "k", fetchWith(403))).toBe("unauthorized");
  });

  it("그 밖의 비 2xx와 예외는 failed", async () => {
    expect(await checkKey("api", "k", fetchWith(500))).toBe("failed");
    expect(await checkKey("api", "k", fetchWith(404))).toBe("failed");
    const throwing: FetchLike = async () => {
      throw new Error("network down");
    };
    expect(await checkKey("api", "k", throwing)).toBe("failed");
  });
});
