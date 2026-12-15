import { describe, expect, it } from "vitest";
import { stripUnsupportedSchemaKeywords } from "../src/harness/model/anthropic.js";
import { isRecord } from "../src/persona/guards.js";
import { CONDITION_SHEET_PART_SCHEMAS } from "../src/persona/condition/sheet.js";
import { GROWTH_DRAFT_SCHEMA } from "../src/persona/growth/draft.js";
import { GENERATION_PARTS } from "../src/persona/create.js";
import { REACTION_SCHEMA, toneSchema } from "../src/persona/actions.js";
import { RECORD_SCHEMA } from "../src/persona/memory/recordPrompt.js";
import { STAGE_PROPOSAL_SCHEMA } from "../src/persona/relationship/proposal.js";

/** 실제 API probe에서 400이 난 조건: 빈 schema `{}`, 선택 속성 24개 초과(Messages API 구조화 출력 제한) */
const OPTIONAL_PROPERTY_LIMIT = 24;

const SCHEMA_MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "definitions"];
const SCHEMA_LIST_KEYWORDS = ["anyOf", "oneOf", "allOf", "prefixItems"];
const SCHEMA_KEYWORDS = ["items", "additionalProperties", "not", "if", "then", "else"];

/** schema 안의 빈 schema(`{}`) 위치. 하위 schema를 담는 키워드만 따라간다(enum·const 같은 데이터는 건너뜀). */
function emptySchemaPaths(node: unknown, path = "$"): string[] {
  if (!isRecord(node)) return [];
  const found: string[] = [];
  const visit = (child: unknown, childPath: string): void => {
    if (!isRecord(child)) return;
    if (Object.keys(child).length === 0) found.push(childPath);
    found.push(...emptySchemaPaths(child, childPath));
  };
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const map = node[keyword];
    if (isRecord(map)) for (const [name, child] of Object.entries(map)) visit(child, `${path}.${keyword}.${name}`);
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const list = node[keyword];
    if (Array.isArray(list)) list.forEach((child, index) => visit(child, `${path}.${keyword}[${index}]`));
  }
  for (const keyword of SCHEMA_KEYWORDS) visit(node[keyword], `${path}.${keyword}`);
  return found;
}

/** 선택 속성 수. 하위 schema를 담는 키워드를 모두 따라간다. */
function optionalPropertyCount(node: unknown): number {
  if (!isRecord(node)) return 0;
  let count = 0;
  if (isRecord(node.properties)) {
    const required = Array.isArray(node.required) ? node.required : [];
    count += Object.keys(node.properties).filter((name) => !required.includes(name)).length;
  }
  const children: unknown[] = [];
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const map = node[keyword];
    if (isRecord(map)) children.push(...Object.values(map));
  }
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    const list = node[keyword];
    if (Array.isArray(list)) children.push(...list);
  }
  for (const keyword of SCHEMA_KEYWORDS) children.push(node[keyword]);
  return count + children.reduce<number>((sum, child) => sum + optionalPropertyCount(child), 0);
}

describe("emptySchemaPaths", () => {
  it("properties·items·anyOf·additionalProperties·$defs 안의 빈 schema를 찾는다", () => {
    expect(emptySchemaPaths({ type: "object", properties: { a: {} } })).toEqual(["$.properties.a"]);
    expect(emptySchemaPaths({ type: "array", items: {} })).toEqual(["$.items"]);
    expect(emptySchemaPaths({ anyOf: [{ type: "string" }, {}] })).toEqual(["$.anyOf[1]"]);
    expect(emptySchemaPaths({ type: "object", additionalProperties: {} })).toEqual(["$.additionalProperties"]);
    expect(emptySchemaPaths({ $defs: { x: {} } })).toEqual(["$.$defs.x"]);
  });

  it("깊은 곳도 찾고, additionalProperties: false·enum 값은 빈 schema로 보지 않는다", () => {
    expect(emptySchemaPaths({ type: "object", properties: { list: { type: "array", items: { anyOf: [{}] } } } })).toEqual([
      "$.properties.list.items.anyOf[0]",
    ]);
    expect(emptySchemaPaths({ type: "object", additionalProperties: false, properties: { e: { enum: [{}] } } })).toEqual([]);
  });
});

const SCHEMAS: Record<string, Record<string, unknown>> = {
  record: RECORD_SCHEMA,
  stageProposal: STAGE_PROPOSAL_SCHEMA,
  growthDraft: GROWTH_DRAFT_SCHEMA,
  reaction: REACTION_SCHEMA,
  toneBoth: toneSchema({ praise: ["최고"], insult: ["멍청"] }),
  toneOne: toneSchema({ praise: [], insult: ["멍청"] }),
  generationDirections: GENERATION_PARTS.directions.schema,
  generationReactions: GENERATION_PARTS.reactions.schema,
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
