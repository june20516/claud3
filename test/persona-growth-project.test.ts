import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readList, readText } from "../src/persona/growth/changes.js";
import type { ChangeOp } from "../src/persona/growth/changes.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { ChangeSet, GrowthFile } from "../src/persona/growth/ledger.js";
import { needsProjectionWrite, profileFingerprint, projectProfile } from "../src/persona/growth/project.js";
import { validateProfile } from "../src/persona/profile.js";
import type { PersonaProfile } from "../src/persona/profile.js";

function loadProfile(): PersonaProfile {
  const raw: unknown = JSON.parse(readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"));
  const result = validateProfile(raw);
  if (!result.ok) {
    throw new Error("fixture invalid");
  }
  return result.profile;
}

function set(id: string, ops: ChangeOp[], revertedAt?: string): ChangeSet {
  const base: ChangeSet = { id, message: "m", ops, evidence: [], userReply: null, approvedAt: "2026-12-15T00:00:00.000Z" };
  return revertedAt ? { ...base, revertedAt } : base;
}

function fileWith(...changes: ChangeSet[]): GrowthFile {
  return { ...emptyGrowthFile(), changes, revision: changes.length };
}

function setSummary(before: string, after: string, base: string): ChangeOp {
  return { op: "set", path: "summary", before, after, base };
}

describe("projectProfile", () => {
  it("묶음을 승인 순으로 적용한다", () => {
    const original = loadProfile();
    const file = fileWith(
      set("g-1", [setSummary(original.summary, "B", original.summary), { op: "add", path: "catchphrases", item: "새 말버릇" }]),
      set("g-2", [setSummary("B", "C", original.summary)]),
    );
    const result = projectProfile(original, file);
    expect(result.valid).toBe(true);
    expect(result.profile.summary).toBe("C");
    expect(readList(result.profile, "catchphrases")).toContain("새 말버릇");
    expect(result.conflicts).toEqual([]);
    expect(original.summary).not.toBe("C");
  });

  it("되돌린 묶음은 적용하지 않는다", () => {
    const original = loadProfile();
    const file = fileWith(set("g-1", [setSummary(original.summary, "B", original.summary)], "2026-12-16T00:00:00.000Z"));
    expect(projectProfile(original, file).profile.summary).toBe(original.summary);
  });

  it("원본이 이미 한 일은 충돌 없이 한 번만 반영한다", () => {
    const original = loadProfile();
    const existing = readList(original, "catchphrases")[0];
    const reaction = original.reactions[0];
    if (existing === undefined || reaction === undefined) {
      throw new Error("fixture needs data");
    }
    const removed: PersonaProfile = { ...original, reactions: original.reactions.slice(1) };
    const file = fileWith(
      set("g-1", [
        { op: "add", path: "catchphrases", item: existing },
        { op: "remove", path: "reactions", item: reaction },
      ]),
    );
    const result = projectProfile(removed, file);
    expect(result.valid).toBe(true);
    expect(readList(result.profile, "catchphrases").filter((item) => item === existing)).toHaveLength(1);
    expect(result.profile.reactions).toEqual(removed.reactions);
    expect(result.conflicts).toEqual([]);
  });

  it("원본이 base와 달라지면 충돌이지만 성장 값을 쓴다", () => {
    const original = loadProfile();
    const changed = { ...original, summary: "A'" };
    const file = fileWith(set("g-1", [setSummary("A", "B", "A")]));
    const result = projectProfile(changed, file);
    expect(result.conflicts).toEqual([{ path: "summary", original: "A'", grown: "B" }]);
    expect(result.profile.summary).toBe("B");
  });

  it("뒤의 set이 현재 원본을 base로 가지면 충돌이 아니다", () => {
    const changed = { ...loadProfile(), summary: "A'" };
    const file = fileWith(set("g-1", [setSummary("A", "B", "A")]), set("g-2", [setSummary("B", "C", "A'")]));
    const result = projectProfile(changed, file);
    expect(result.conflicts).toEqual([]);
    expect(result.profile.summary).toBe("C");
  });

  it("되돌린 묶음의 set은 충돌 판정에서도 빠진다", () => {
    const changed = { ...loadProfile(), summary: "A'" };
    const file = fileWith(set("g-1", [setSummary("A", "B", "A")], "2026-12-16T00:00:00.000Z"));
    const result = projectProfile(changed, file);
    expect(result.conflicts).toEqual([]);
    expect(result.profile.summary).toBe("A'");
  });

  it("투사 결과가 검증을 통과하지 못하면 원본을 그대로 돌려준다", () => {
    const original = loadProfile();
    const broken = { ...original, directions: { ...original.directions } } as Record<string, unknown>;
    const directions = broken.directions as Record<string, unknown>;
    delete directions.hot;
    const brokenProfile = broken as unknown as PersonaProfile;
    const file = fileWith(set("g-1", [setSummary(original.summary, "B", original.summary)]));
    const result = projectProfile(brokenProfile, file);
    expect(result.valid).toBe(false);
    expect(result.profile).toBe(brokenProfile);
    expect(result.conflicts).toEqual([]);
  });

  it("묶음이 없으면 같은 내용의 프로필", () => {
    const original = loadProfile();
    const result = projectProfile(original, emptyGrowthFile());
    expect(result.valid).toBe(true);
    expect(readText(result.profile, "summary")).toBe(original.summary);
    expect(profileFingerprint(result.profile)).toBe(profileFingerprint(original));
  });
});

describe("profileFingerprint", () => {
  it("키 순서만 다르면 같고 값이 다르면 다르다", () => {
    const profile = loadProfile();
    const reordered = Object.fromEntries(Object.entries(profile).reverse()) as unknown as PersonaProfile;
    expect(profileFingerprint(reordered)).toBe(profileFingerprint(profile));
    expect(profileFingerprint({ ...profile, summary: `${profile.summary}!` })).not.toBe(profileFingerprint(profile));
    expect(profileFingerprint(profile)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("needsProjectionWrite", () => {
  it("projection이 없거나 지문·revision이 다르면 true", () => {
    const original = loadProfile();
    const fingerprint = profileFingerprint(original);
    const file = emptyGrowthFile();
    expect(needsProjectionWrite(original, file)).toBe(true);
    const same = { ...file, projection: { baseFingerprint: fingerprint, revision: 0 } };
    expect(needsProjectionWrite(original, same)).toBe(false);
    expect(needsProjectionWrite(original, { ...same, revision: 1 })).toBe(true);
    expect(needsProjectionWrite(original, { ...same, projection: { baseFingerprint: "x", revision: 0 } })).toBe(true);
  });
});
