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

/** 색 리터럴: hex, rgb()/rgba(), hsl()/hsla(), 시스템 색 Canvas·Highlight(…Text 포함) */
const COLOR_LITERALS = [/#[0-9a-fA-F]{3,8}\b/, /\b(?:rgba?|hsla?)\(/, /\bCanvas\w*\b/, /\bHighlight\w*\b/];

function colorLiterals(text: string): string[] {
  return COLOR_LITERALS.flatMap((pattern) => {
    const match = new RegExp(pattern.source, "g");
    return [...text.matchAll(match)].map((m) => m[0]);
  });
}

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function definedNames(block: string): Set<string> {
  return new Set([...block.matchAll(/(--c-[\w-]+)\s*:/g)].map((m) => m[1] ?? ""));
}

/** 밝은 블록(media 밖 :root)과 어두운 블록(prefers-color-scheme: dark 안 :root) */
function paletteBlocks(css: string): { light: string; dark: string } {
  const source = withoutComments(css);
  const media = /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/.exec(source);
  const outside = media === null ? source : source.replace(media[0], "");
  const light = /:root\s*\{([^}]*)\}/.exec(outside);
  return { light: light?.[1] ?? "", dark: media?.[1] ?? "" };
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

describe("화면 색은 팔레트 변수로만 쓴다", () => {
  it("styles.css는 @import 줄 밖에 색 리터럴이 없다", async () => {
    const css = await readFile(STYLES_PATH, "utf8");
    const body = withoutComments(css)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("@import"))
      .join("\n");
    expect(colorLiterals(body)).toEqual([]);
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

  it("styles.css가 쓰는 var(--c-…)는 모두 팔레트에 있다", async () => {
    const css = await readFile(STYLES_PATH, "utf8");
    const { light } = paletteBlocks(await readFile(PALETTE_PATH, "utf8"));
    const palette = definedNames(light);
    const used = new Set([...css.matchAll(/var\(\s*(--c-[\w-]+)/g)].map((m) => m[1] ?? ""));
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((name) => !palette.has(name))).toEqual([]);
  });

  it("렌더러 컴포넌트의 style={{…}}에 색 리터럴이 없다", async () => {
    const found: string[] = [];
    for (const file of await tsxFiles(RENDERER_DIR)) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/style=\{\{([\s\S]*?)\}\}/g)) {
        for (const literal of colorLiterals(match[1] ?? "")) found.push(`${file}: ${literal}`);
      }
    }
    expect(found).toEqual([]);
  });
});
