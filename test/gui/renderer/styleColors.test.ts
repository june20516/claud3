import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER_DIR = resolve(import.meta.dirname, "..", "..", "..", "src", "gui", "renderer");
const STYLES_PATH = join(RENDERER_DIR, "styles.css");
const PALETTE_PATH = join(RENDERER_DIR, "theme", "yuzu.css");

/** 모든 팔레트가 정의해야 하는 색 변수 */
const PALETTE_NAMES = [
  "--c-bg",
  "--c-surface",
  "--c-surface-2",
  "--c-surface-3",
  "--c-line",
  "--c-line-strong",
  "--c-text",
  "--c-text-2",
  "--c-text-3",
  "--c-brand",
  "--c-on-brand",
  "--c-brand-tint",
  "--c-warn",
  "--c-danger",
  "--c-danger-tint",
  "--c-add-bg",
  "--c-add-fg",
  "--c-del-bg",
  "--c-del-fg",
  "--c-overlay",
  "--c-action",
  "--c-monologue",
];

/** CSS 이름 색 148개 */
const NAMED_COLORS = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood " +
    "cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray " +
    "darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue " +
    "firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew " +
    "hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue " +
    "mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred " +
    "midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue " +
    "slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white " +
    "whitesmoke yellow yellowgreen"
  ).split(" "),
);

/** CSS 시스템 색(대소문자 무시로 비교) */
const SYSTEM_COLORS = new Set(
  [
    "AccentColor", "AccentColorText", "ActiveText", "ButtonBorder", "ButtonFace", "ButtonText", "Canvas", "CanvasText",
    "Field", "FieldText", "GrayText", "Highlight", "HighlightText", "LinkText", "Mark", "MarkText", "SelectedItem",
    "SelectedItemText", "VisitedText",
  ].map((name) => name.toLowerCase()),
);

/** 어디에 있든 색인 리터럴: hex와 색 함수 */
const COLOR_FUNCTION_LITERALS = [/#[0-9a-fA-F]{3,8}\b/, /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/];

/** 색을 값으로 받는 속성 */
const COLOR_PROPERTY =
  /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|accent-color|caret-color|fill|stroke|text-decoration(?:-color)?|box-shadow|text-shadow|column-rule(?:-color)?|scrollbar-color)$/;

/** 색 속성 값에서 var(…)를 뺀 뒤 남아도 되는 토큰 */
const ALLOWED_VALUE_WORDS = new Set([
  "transparent", "currentcolor", "inherit", "initial", "unset", "revert", "none",
  "solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "hidden",
  "thin", "medium", "thick", "auto", "!important",
  // var() 색끼리 섞는 함수
  "color-mix", "in", "oklab", "srgb",
]);
const NUMBER_OR_LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:px|em|rem|%|ch|vh|vw)?$/;

function functionLiterals(text: string): string[] {
  return COLOR_FUNCTION_LITERALS.flatMap((pattern) => [...text.matchAll(new RegExp(pattern.source, "g"))].map((m) => m[0]));
}

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * var(--이름)은 지우고, 대체값이 있으면(var(--이름, 대체값)) 대체값만 남긴다.
 * 대체값 안의 var()도 같은 규칙으로 풀어서 대체값까지 같은 허용 목록으로 검사한다.
 */
function withoutVars(value: string): string {
  let result = "";
  let index = 0;
  while (index < value.length) {
    if (!value.startsWith("var(", index)) {
      result += value[index];
      index++;
      continue;
    }
    // 짝이 맞는 닫는 괄호와, 그 안 맨 바깥의 첫 쉼표(대체값 시작)를 찾는다
    const open = index + 3;
    let depth = 0;
    let comma = -1;
    let close = value.length;
    for (let i = open; i < value.length; i++) {
      if (value[i] === "(") depth++;
      if (value[i] === ")" && --depth === 0) {
        close = i;
        break;
      }
      if (value[i] === "," && depth === 1 && comma < 0) comma = i;
    }
    if (comma >= 0) result += ` ${withoutVars(value.slice(comma + 1, close))} `;
    index = close + 1;
  }
  return result;
}

/** CSS 글(@import 줄 제외)에서 색 리터럴과 허용 목록 밖의 색 속성 값을 찾는다 */
function cssColorViolations(css: string): string[] {
  const source = withoutComments(css)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("@import"))
    .join("\n");
  const found = functionLiterals(source);
  // 가장 안쪽 { } 블록이 선언 블록이다
  for (const block of source.matchAll(/\{([^{}]*)\}/g)) {
    for (const declaration of (block[1] ?? "").split(";")) {
      const colon = declaration.indexOf(":");
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      if (!COLOR_PROPERTY.test(property)) continue;
      const value = declaration.slice(colon + 1).trim();
      const tokens = withoutVars(value).replace(/[(),]/g, " ").split(/\s+/).filter((token) => token !== "");
      const bad = tokens.filter((token) => !ALLOWED_VALUE_WORDS.has(token.toLowerCase()) && !NUMBER_OR_LENGTH.test(token));
      if (bad.length > 0) found.push(`${property}: ${value}`);
    }
  }
  return found;
}

/** tsx 글에서 색 리터럴: hex·색 함수, 그리고 문자열 안의 이름 색·시스템 색 */
function tsxColorViolations(source: string): string[] {
  const found = functionLiterals(source);
  for (const literal of source.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
    const text = literal[1] ?? literal[2] ?? literal[3] ?? "";
    for (const word of text.split(/[\s,;:()]+/)) {
      const lower = word.toLowerCase();
      if (NAMED_COLORS.has(lower) || SYSTEM_COLORS.has(lower)) found.push(word);
    }
  }
  return found;
}

function definedNames(block: string): Set<string> {
  return new Set([...block.matchAll(/(--c-[\w-]+)\s*:/g)].map((m) => m[1] ?? ""));
}

/** 블록 안 모든 선언의 속성 이름 */
function declaredProperties(block: string): string[] {
  return block
    .split(";")
    .map((declaration) => declaration.split(":")[0]?.trim() ?? "")
    .filter((name) => name !== "");
}

/** 밝은 블록(media 밖 :root)과 어두운 블록(prefers-color-scheme: dark 안 :root), 그 밖에 남은 글 */
function paletteBlocks(css: string): { light: string; dark: string; rest: string } {
  const source = withoutComments(css);
  const media = /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/.exec(source);
  const outside = media === null ? source : source.replace(media[0], "");
  const light = /:root\s*\{([^}]*)\}/.exec(outside);
  const rest = light === null ? outside : outside.replace(light[0], "");
  return { light: light?.[1] ?? "", dark: media?.[1] ?? "", rest };
}

async function tsxFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return tsxFiles(path);
      return entry.name.endsWith(".tsx") ? [path] : [];
    }),
  );
  return nested.flat();
}

describe("색 검사기", () => {
  it("CSS의 이름 색·시스템 색·새 색 함수·hex를 잡는다", () => {
    const samples = [
      "a { color: white; }",
      "a { background: ButtonFace; }",
      "a { border-color: GrayText; }",
      "a { outline: 1px solid AccentColor; }",
      "a { border: 1px solid oklch(0.5 0.1 100); }",
      "a { color: lab(50% 10 10); }",
      "a { color: hwb(100 10% 10%); }",
      "a { outline-color: color(srgb 1 0 0); }",
      "a { box-shadow: 0 0 2px black; }",
      "a { caret-color: Highlight; }",
      "a { content: '#fff'; }",
      // var() 대체값도 같은 허용 목록으로 본다
      "a { color: var(--x, red); }",
      "a { background: var(--x, #fff); }",
      "a { border: 1px solid var(--x, var(--y, ButtonFace)); }",
    ];
    for (const sample of samples) expect(cssColorViolations(sample), sample).not.toEqual([]);
  });

  it("CSS의 var()·허용 키워드·길이·color-mix는 통과시킨다", () => {
    const css = [
      "@import \"highlight.js/styles/github.css\" (prefers-color-scheme: light);",
      "/* #fff 주석은 보지 않는다 */",
      "a { color: var(--c-text); border: 1px solid var(--c-line); background: none; outline: 0; }",
      "b { border-color: color-mix(in oklab, var(--persona-color, var(--c-line)) 60%, var(--c-text)); }",
      "c { background: transparent; color: currentColor; border-radius: 8px; border-collapse: collapse; }",
      "d { color: var(--x, var(--y)); border-color: var(--x, transparent); }",
    ].join("\n");
    expect(cssColorViolations(css)).toEqual([]);
  });

  it("tsx의 색 리터럴(인라인 스타일 밖도)을 잡고 클래스 이름은 통과시킨다", () => {
    expect(tsxColorViolations('<div style={{ color: "red" }} />')).toEqual(["red"]);
    expect(tsxColorViolations('const c = "ButtonFace";')).toEqual(["ButtonFace"]);
    expect(tsxColorViolations('const x = "#fff";')).toEqual(["#fff"]);
    expect(tsxColorViolations("const y = `oklch(0.5 0.1 100)`;")).toEqual(["oklch("]);
    expect(tsxColorViolations('<div className="tool-line error" data-testid="card" />')).toEqual([]);
  });
});

describe("화면 색은 팔레트 변수로만 쓴다", () => {
  it("styles.css는 @import 줄 밖에 색 리터럴이 없고 색 속성은 변수만 쓴다", async () => {
    expect(cssColorViolations(await readFile(STYLES_PATH, "utf8"))).toEqual([]);
  });

  it("유자 팔레트의 밝은 블록과 어두운 블록이 같은 변수 이름을 모두 정의한다", async () => {
    const { light, dark } = paletteBlocks(await readFile(PALETTE_PATH, "utf8"));
    const lightNames = definedNames(light);
    const darkNames = definedNames(dark);
    for (const name of PALETTE_NAMES) {
      expect(lightNames, `밝은 블록에 ${name}`).toContain(name);
      expect(darkNames, `어두운 블록에 ${name}`).toContain(name);
    }
    expect([...darkNames].sort()).toEqual([...lightNames].sort());
  });

  it("팔레트 파일에는 두 :root 블록의 --c-* 선언만 있다", async () => {
    const { light, dark, rest } = paletteBlocks(await readFile(PALETTE_PATH, "utf8"));
    const properties = [...declaredProperties(light), ...declaredProperties(dark)];
    expect(properties.length).toBeGreaterThan(0);
    expect(properties.filter((name) => !name.startsWith("--c-"))).toEqual([]);
    expect(rest.trim()).toBe("");
  });

  it("styles.css가 쓰는 var(--c-…)는 모두 팔레트에 있다", async () => {
    const css = await readFile(STYLES_PATH, "utf8");
    const { light } = paletteBlocks(await readFile(PALETTE_PATH, "utf8"));
    const palette = definedNames(light);
    const used = new Set([...css.matchAll(/var\(\s*(--c-[\w-]+)/g)].map((m) => m[1] ?? ""));
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((name) => !palette.has(name))).toEqual([]);
  });

  it("렌더러 .tsx 어디에도 색 리터럴이 없다", async () => {
    const found: string[] = [];
    for (const file of await tsxFiles(RENDERER_DIR)) {
      for (const literal of tsxColorViolations(await readFile(file, "utf8"))) found.push(`${file}: ${literal}`);
    }
    expect(found).toEqual([]);
  });

  it("인격 색은 인라인 color가 아니라 --persona-color 변수로만 넘긴다(CSS가 팔레트 글자색과 섞음)", async () => {
    const found: string[] = [];
    for (const file of await tsxFiles(RENDERER_DIR)) {
      const source = await readFile(file, "utf8");
      // style={…} 식 안의 color·borderColor 키(축약 { color } 포함). persona.color·--persona-color는 값·변수라 뺀다
      for (const match of source.matchAll(/style=\{(.*?)\}(?=\s*(?:>|\/>|\w+=|$))/gm)) {
        if (/(?<![-.\w])(?:color|borderColor)\b/.test(match[1] ?? "")) found.push(`${file}: ${match[0]}`);
      }
    }
    expect(found).toEqual([]);
  });
});
