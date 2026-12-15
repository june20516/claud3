import { describe, expect, it } from "vitest";
import { stripUnsupportedSchemaKeywords } from "../src/harness/model/anthropic.js";
import { isRecord } from "../src/persona/guards.js";
import { CONDITION_SHEET_PART_SCHEMAS } from "../src/persona/condition/sheet.js";
import { GROWTH_DRAFT_SCHEMA } from "../src/persona/growth/draft.js";
import { RECORD_SCHEMA } from "../src/persona/memory/recordPrompt.js";
import { STAGE_PROPOSAL_SCHEMA } from "../src/persona/relationship/proposal.js";

/** 실제 API probe에서 400이 난 조건: 빈 schema `{}`, 선택 속성 24개 초과(Messages API 구조화 출력 제한) */
const OPTIONAL_PROPERTY_LIMIT = 24;

function emptySchemaPaths(node: unknown, path = "$"): string[] {
  if (Array.isArray(node)) return node.flatMap((item, index) => emptySchemaPaths(item, `${path}[${index}]`));
  if (!isRecord(node)) return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && isRecord(value)) {
      for (const [name, schema] of Object.entries(value)) {
        if (isRecord(schema) && Object.keys(schema).length === 0) found.push(`${path}.${name}`);
        found.push(...emptySchemaPaths(schema, `${path}.${name}`));
      }
    } else if (key !== "enum" && key !== "const") {
      found.push(...emptySchemaPaths(value, `${path}.${key}`));
    }
  }
  return found;
}

function optionalPropertyCount(node: unknown): number {
  if (Array.isArray(node)) return node.reduce<number>((sum, item) => sum + optionalPropertyCount(item), 0);
  if (!isRecord(node)) return 0;
  let count = 0;
  if (isRecord(node.properties)) {
    const required = Array.isArray(node.required) ? node.required : [];
    count += Object.keys(node.properties).filter((name) => !required.includes(name)).length;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && isRecord(value)) {
      count += Object.values(value).reduce<number>((sum, schema) => sum + optionalPropertyCount(schema), 0);
    } else if (key !== "enum" && key !== "const") {
      count += optionalPropertyCount(value);
    }
  }
  return count;
}

const SCHEMAS: Record<string, Record<string, unknown>> = {
  record: RECORD_SCHEMA,
  stageProposal: STAGE_PROPOSAL_SCHEMA,
  growthDraft: GROWTH_DRAFT_SCHEMA,
  conditionSheetA: CONDITION_SHEET_PART_SCHEMAS[0].schema,
  conditionSheetB: CONDITION_SHEET_PART_SCHEMAS[1].schema,
};

describe.each(Object.entries(SCHEMAS))("%s schema의 API 호환", (_name, schema) => {
  it("빈 schema({})가 없다", () => {
    expect(emptySchemaPaths(stripUnsupportedSchemaKeywords(schema))).toEqual([]);
  });

  it(`선택 속성이 ${OPTIONAL_PROPERTY_LIMIT}개 이하다`, () => {
    expect(optionalPropertyCount(stripUnsupportedSchemaKeywords(schema))).toBeLessThanOrEqual(OPTIONAL_PROPERTY_LIMIT);
  });
});
