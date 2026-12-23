/**
 * 스킬 끄기·지우기를 `sources.json` 기록에 반영한다 (spec 3c-2b). 기록을 받아 새 기록을 돌려준다(I/O 없음).
 * 끄기는 구성 해석과 같은 규칙으로 (출처, 이름)에 맞춘다
 */
import { KEPT_AFTER_GONE, NEVER_IMPORTED, isPluginSubRecord, recordKey } from "../import/status.js";
import type { SourceRecord, SourcesFile } from "../store/types.js";
import { USER_RECORD_SOURCE, pluginItemRecordName, recordOrigin, skillDisabledBy, type SkillRef } from "./resolve.js";

function matches(record: SourceRecord, skill: SkillRef): boolean {
  if (record.kind !== "skill") return false;
  const { origin, name } = recordOrigin(record.name);
  return origin === skill.origin && name === skill.name;
}

/** 끄기 기록의 이름: 앱 스킬은 이름 그대로, 플러그인 스킬은 플러그인 항목 이름 */
function recordNameOf({ origin, name }: SkillRef): string {
  return origin === "app" ? name : pluginItemRecordName(origin.slice("plugin:".length), name);
}

function withoutDisabled(record: SourceRecord): SourceRecord {
  const { disabled: _disabled, ...rest } = record;
  return rest;
}

export function isSkillOff(file: SourcesFile, skill: SkillRef): boolean {
  return skillDisabledBy(Object.values(file.items))(skill);
}

function turnOff(file: SourcesFile, skill: SkillRef): SourcesFile {
  const items = { ...file.items };
  let found = false;
  for (const [key, record] of Object.entries(items)) {
    if (!matches(record, skill)) continue;
    found = true;
    items[key] = { ...record, disabled: true };
  }
  if (!found) {
    const name = recordNameOf(skill);
    items[recordKey(USER_RECORD_SOURCE, `skill:${name}`)] = {
      kind: "skill",
      name,
      source: USER_RECORD_SOURCE,
      sourcePath: "",
      importedFingerprint: NEVER_IMPORTED,
      appFingerprint: "",
      disabled: true,
    };
  }
  return { ...file, items };
}

function turnOn(file: SourcesFile, skill: SkillRef): SourcesFile {
  const items: Record<string, SourceRecord> = {};
  for (const [key, record] of Object.entries(file.items)) {
    if (!matches(record, skill)) {
      items[key] = record;
      continue;
    }
    // 끄기만 적으려고 만든 기록은 켜면 남길 것이 없다
    const onlyForOff = record.source === USER_RECORD_SOURCE && record.importedFingerprint === NEVER_IMPORTED;
    if (!onlyForOff) items[key] = withoutDisabled(record);
  }
  return { ...file, items };
}

/** 스킬을 켜거나 끈다 */
export function withSkillEnabled(file: SourcesFile, skill: SkillRef, enabled: boolean): SourcesFile {
  return enabled ? turnOn(file, skill) : turnOff(file, skill);
}

/**
 * 앱 스킬의 이름이 바뀌었다: 켜짐·꺼짐을 새 이름으로 이어 간다. `others`는 다른 앱 스킬들의 이름이고,
 * 그 스킬들이 쓰는 이름의 켜짐·꺼짐은 바꾸지 않는다(새 이름을 끄는 것은 예외)
 */
export function withSkillRenamed(file: SourcesFile, from: string, to: string, others: readonly string[]): SourcesFile {
  if (from === to) return file;
  if (!isSkillOff(file, { origin: "app", name: from })) {
    // 지워진 스킬이 남긴 끄기 때문에 켜진 스킬이 꺼지지 않게 한다
    return others.includes(to) ? file : turnOn(file, { origin: "app", name: to });
  }
  const next = turnOff(file, { origin: "app", name: to });
  return others.includes(from) ? next : turnOn(next, { origin: "app", name: from });
}

/**
 * 가져온 기록 → 다시 묻지 않기. 이미 다시 묻지 않기를 고른 소스 지문이 있으면 그것을, 없으면 마지막으로 가져온
 * 지문을 쓴다. 소스가 그 지문 그대로면 묻지 않고, 바뀌면 새 항목으로 묻는다
 */
function asIgnored(record: SourceRecord): SourceRecord {
  const kept = withoutDisabled(record);
  if (record.importedFingerprint === NEVER_IMPORTED) return kept;
  const chosen = record.ignored?.fingerprint ?? KEPT_AFTER_GONE;
  return {
    ...kept,
    importedFingerprint: NEVER_IMPORTED,
    appFingerprint: "",
    ignored: { fingerprint: chosen === KEPT_AFTER_GONE ? record.importedFingerprint : chosen },
  };
}

/**
 * 앱 스킬을 지웠다: 앱 기록(이름으로 찾음)은 지우고 가져온 기록(폴더 이름 = 기록 이름)은 다시 묻지 않기로 바꾼다.
 * `others`(남은 앱 스킬들의 이름) 중 꺼져 있던 것은 계속 꺼 둔다
 */
export function withSkillDeleted(
  file: SourcesFile,
  skill: { folder: string; name: string },
  others: readonly string[],
): SourcesFile {
  const items: Record<string, SourceRecord> = {};
  for (const [key, record] of Object.entries(file.items)) {
    const appSkill = record.kind === "skill" && !isPluginSubRecord(record);
    if (appSkill && record.source === USER_RECORD_SOURCE && record.name === skill.name) continue;
    const imported = appSkill && record.source !== USER_RECORD_SOURCE && record.name === skill.folder;
    items[key] = imported ? asIgnored(record) : record;
  }
  let next: SourcesFile = { ...file, items };
  for (const name of others) {
    const other = { origin: "app", name };
    if (isSkillOff(file, other) && !isSkillOff(next, other)) next = turnOff(next, other);
  }
  return next;
}
