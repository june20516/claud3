import { describe, expect, it } from "vitest";
import { isSkillOff, withSkillDeleted, withSkillEnabled, withSkillRenamed } from "../src/harness/config/skillRecords.js";
import type { SourceRecord, SourcesFile } from "../src/harness/store/types.js";

function record(name: string, over: Partial<SourceRecord> = {}): SourceRecord {
  return {
    kind: "skill",
    name,
    source: "claude-code",
    sourcePath: `/s/${name}`,
    importedFingerprint: `fp-${name}`,
    appFingerprint: `fp-${name}`,
    ...over,
  };
}

function appRecord(name: string): SourceRecord {
  return record(name, { source: "app", sourcePath: "", importedFingerprint: "", appFingerprint: "", disabled: true });
}

const file = (items: Record<string, SourceRecord>): SourcesFile => ({ items });

describe("withSkillEnabled", () => {
  it("기록이 없으면 앱 기록을 새로 만들어 끄고, 켜면 그 기록을 지운다", () => {
    const off = withSkillEnabled(file({}), { origin: "app", name: "mine" }, false);
    expect(off).toEqual(file({ "app:skill:mine": appRecord("mine") }));
    expect(isSkillOff(off, { origin: "app", name: "mine" })).toBe(true);
    expect(withSkillEnabled(off, { origin: "app", name: "mine" }, true)).toEqual(file({}));
  });

  it("맞는 기록이 있으면 그 기록 모두에 disabled를 쓰고, 켜면 disabled만 지운다", () => {
    const before = file({ "a:x": record("x"), "b:x": record("x", { source: "codex" }), "a:y": record("y") });
    const off = withSkillEnabled(before, { origin: "app", name: "x" }, false);
    expect(off).toEqual(
      file({
        "a:x": record("x", { disabled: true }),
        "b:x": record("x", { source: "codex", disabled: true }),
        "a:y": record("y"),
      }),
    );
    expect(withSkillEnabled(off, { origin: "app", name: "x" }, true)).toEqual(before);
  });

  it("플러그인 스킬은 플러그인 항목 이름으로 끄고, 같은 이름의 앱 스킬·다른 종류는 건드리지 않는다", () => {
    const mcp = record("tdd", { kind: "mcp" });
    const off = withSkillEnabled(file({ "a:tdd": mcp }), { origin: "plugin:super", name: "tdd" }, false);
    expect(off.items["app:skill:plugin:super:tdd"]).toEqual(appRecord("plugin:super:tdd"));
    expect(off.items["a:tdd"]).toEqual(mcp);
    expect(isSkillOff(off, { origin: "plugin:super", name: "tdd" })).toBe(true);
    expect(isSkillOff(off, { origin: "app", name: "tdd" })).toBe(false);
  });
});

describe("withSkillRenamed", () => {
  it("꺼져 있었으면 새 이름도 끄고, 옛 이름을 쓰는 다른 앱 스킬이 없으면 옛 끄기를 지운다", () => {
    const before = file({ "app:skill:old": appRecord("old") });
    expect(withSkillRenamed(before, "old", "new", [])).toEqual(file({ "app:skill:new": appRecord("new") }));
  });

  it("옛 이름을 쓰는 다른 앱 스킬이 있으면 옛 끄기도 둔다", () => {
    const before = file({ "app:skill:old": appRecord("old") });
    expect(withSkillRenamed(before, "old", "new", ["old"])).toEqual(
      file({ "app:skill:old": appRecord("old"), "app:skill:new": appRecord("new") }),
    );
  });

  it("켜져 있었으면 새 이름에 남은 끄기를 지운다. 새 이름을 쓰는 다른 앱 스킬이 있으면 둔다", () => {
    const leftover = file({ "app:skill:new": appRecord("new"), "a:old": record("old") });
    expect(withSkillRenamed(leftover, "old", "new", [])).toEqual(file({ "a:old": record("old") }));
    expect(withSkillRenamed(leftover, "old", "new", ["new"])).toEqual(leftover);
  });

  it("남은 끄기가 없이 켜져 있었거나 이름이 그대로면 바꾸지 않는다", () => {
    const before = file({ "a:old": record("old") });
    expect(withSkillRenamed(before, "old", "new", [])).toEqual(before);
    const off = file({ "app:skill:old": appRecord("old") });
    expect(withSkillRenamed(off, "old", "old", [])).toEqual(off);
  });
});

describe("withSkillDeleted", () => {
  it("앱 기록은 지우고, 가져온 기록은 마지막으로 가져온 지문으로 다시 묻지 않기가 된다", () => {
    const before = file({
      "app:skill:x": appRecord("x"),
      "claude-code:skill:x": record("x", { disabled: true }),
      "claude-code:skill:y": record("y"),
    });
    expect(withSkillDeleted(before, { folder: "x", name: "x" }, [])).toEqual(
      file({
        "claude-code:skill:x": record("x", { importedFingerprint: "", appFingerprint: "", ignored: { fingerprint: "fp-x" } }),
        "claude-code:skill:y": record("y"),
      }),
    );
  });

  it("앞머리 이름이 폴더와 다르면 앱 기록은 이름으로, 가져온 기록은 폴더로 찾는다", () => {
    const before = file({ "app:skill:title": appRecord("title"), "claude-code:skill:dir": record("dir") });
    const after = withSkillDeleted(before, { folder: "dir", name: "title" }, []);
    expect(Object.keys(after.items)).toEqual(["claude-code:skill:dir"]);
    expect(after.items["claude-code:skill:dir"]?.ignored).toEqual({ fingerprint: "fp-dir" });
  });

  it("가져온 적 없는 기록(다시 묻지 않기)의 지문은 그대로 둔다", () => {
    const ignored = record("x", { importedFingerprint: "", appFingerprint: "", ignored: { fingerprint: "seen" } });
    expect(withSkillDeleted(file({ k: ignored }), { folder: "x", name: "x" }, [])).toEqual(file({ k: ignored }));
  });

  it("가져온 뒤 다시 묻지 않기를 고른 기록은 그 지문을 두고, 빈 지문이면 마지막으로 가져온 지문을 쓴다", () => {
    const after = (ignored: string) =>
      withSkillDeleted(file({ k: record("x", { ignored: { fingerprint: ignored } }) }), { folder: "x", name: "x" }, []);
    const forgotten = { importedFingerprint: "", appFingerprint: "" };
    expect(after("newer").items.k).toEqual(record("x", { ...forgotten, ignored: { fingerprint: "newer" } }));
    expect(after("").items.k).toEqual(record("x", { ...forgotten, ignored: { fingerprint: "fp-x" } }));
  });

  it("같은 이름을 쓰는 다른 앱 스킬이 꺼져 있었으면 지운 뒤에도 꺼져 있다", () => {
    const own = withSkillDeleted(file({ "app:skill:x": appRecord("x") }), { folder: "a", name: "x" }, ["x"]);
    expect(isSkillOff(own, { origin: "app", name: "x" })).toBe(true);
    const imported = file({ "claude-code:skill:x": record("x", { disabled: true }) });
    const after = withSkillDeleted(imported, { folder: "x", name: "x" }, ["x"]);
    expect(isSkillOff(after, { origin: "app", name: "x" })).toBe(true);
    expect(after.items["claude-code:skill:x"]?.ignored).toEqual({ fingerprint: "fp-x" });
  });

  it("플러그인 항목 기록은 건드리지 않는다", () => {
    const before = file({ "a:p": record("plugin:p:x", { disabled: true }) });
    expect(withSkillDeleted(before, { folder: "x", name: "x" }, [])).toEqual(before);
  });
});
