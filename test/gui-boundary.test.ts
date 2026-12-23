import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../src/gui/main/csp.js";

const SRC_DIR = resolve(import.meta.dirname, "..", "src");
const RENDERER_DIR = join(SRC_DIR, "gui", "renderer");
const SHARED_DIR = join(SRC_DIR, "gui", "shared");

/** 화면이 값으로 import해도 되는 순수 모듈(I/O 없음) */
const ALLOWED_FILES = [
  "permissionModes.ts",
  "harness/toolSummary.ts",
  "harness/carryOver.ts",
  "harness/guards.ts",
  "harness/config/skillDocument.ts",
  "harness/record/types.ts",
  "historyFilter.ts",
  "diffModel.ts",
].map((name) => join(SRC_DIR, name));

/** 화면이 (직접이든 거쳐서든) import하면 안 되는 패키지 */
const FORBIDDEN_PACKAGES = [/^node:/, /^electron(\/|$)/, /^@anthropic-ai\//, /^@modelcontextprotocol\//];
const NODE_BUILTINS = new Set(builtinModules);

async function sourceFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return Promise.resolve(/\.tsx?$/.test(entry.name) ? [path] : []);
    }),
  );
  return nested.flat();
}

/** 값으로 가져오는 import·re-export·동적 import의 지정자(`import type`·`export type`은 뺀다) */
function valueImportSpecifiers(source: string): string[] {
  const pattern =
    /(?:\b(?:import|export)\s+(type\s+)?(?:[^'";]*?\bfrom\s*|(?=["']))|\bimport\s*\(\s*)["']([^"']+)["']/g;
  return Array.from(source.matchAll(pattern))
    .filter((match) => match[1] === undefined)
    .map((match) => match[2] ?? "");
}

/** 상대 import(`./x.js`)를 실제 소스 파일(.ts·.tsx)로 */
function resolveRelative(fromFile: string, spec: string): string | undefined {
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, "");
  return [".ts", ".tsx"].map((ext) => base + ext).find((path) => existsSync(path));
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

function isAllowed(path: string, rendererDir: string): boolean {
  return isInside(path, rendererDir) || isInside(path, SHARED_DIR) || ALLOWED_FILES.includes(path);
}

function isForbiddenPackage(spec: string): boolean {
  return FORBIDDEN_PACKAGES.some((rule) => rule.test(spec)) || NODE_BUILTINS.has(spec);
}

/** src/gui/renderer/**에서 값 import로 닿는 모든 모듈을 훑어 금지된 의존을 모은다 */
async function rendererViolations(rendererDir: string): Promise<string[]> {
  const violations: string[] = [];
  const seen = new Set<string>();
  const queue = await sourceFiles(rendererDir);
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const where = relative(dirname(rendererDir), file);
    for (const spec of valueImportSpecifiers(await readFile(file, "utf8"))) {
      if (!spec.startsWith(".")) {
        if (isForbiddenPackage(spec)) violations.push(`${where}: ${spec}`);
        continue;
      }
      const target = resolveRelative(file, spec);
      if (target === undefined) {
        violations.push(`${where}: 풀지 못한 import ${spec}`);
        continue;
      }
      if (!isAllowed(target, rendererDir)) {
        violations.push(`${where}: ${spec}`);
        continue;
      }
      queue.push(target);
    }
  }
  return violations;
}

describe("화면 import 경계", () => {
  it("검사 패턴이 값 import만 잡는다", () => {
    const source = [
      'import { a } from "../../permissionModes.js";',
      'import type { B } from "node:fs";',
      'export type { C } from "electron";',
      'export { d } from "./d.js";',
      'import "./side.js";',
      'const m = await import("@anthropic-ai/sdk");',
      "import {",
      "  e,",
      '} from "node:path";',
    ].join("\n");
    expect(valueImportSpecifiers(source)).toEqual([
      "../../permissionModes.js",
      "./d.js",
      "./side.js",
      "@anthropic-ai/sdk",
      "node:path",
    ]);
  });

  it("src/gui/renderer/**와 거기서 닿는 모듈은 node·electron·SDK와 허용 목록 밖의 src 모듈을 import하지 않는다", async () => {
    expect(await rendererViolations(RENDERER_DIR)).toEqual([]);
  });

  it("임시 폴더의 직접·간접 금지 import와 풀지 못한 import를 잡는다", async () => {
    const root = await mkdtemp(join(tmpdir(), "gui-boundary-"));
    try {
      const rendererDir = join(root, "renderer");
      await mkdir(rendererDir);
      await writeFile(
        join(rendererDir, "a.ts"),
        'import "node:fs";\nimport "./b.js";\nimport "./missing.js";\nimport type { T } from "electron";\n',
      );
      await writeFile(join(rendererDir, "b.ts"), 'import "@anthropic-ai/sdk";\n');
      expect((await rendererViolations(rendererDir)).sort()).toEqual([
        "renderer/a.ts: node:fs",
        "renderer/a.ts: 풀지 못한 import ./missing.js",
        "renderer/b.ts: @anthropic-ai/sdk",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("CSP는 main과 html meta에서 같은 값이다", async () => {
    const html = await readFile(join(RENDERER_DIR, "index.html"), "utf8");
    const match = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    expect(match?.[1]).toBe(CONTENT_SECURITY_POLICY);
  });

  it("main 창은 보안 옵션을 켜고 창 안 이동·새 창을 막는다", async () => {
    // 창은 windows.ts 한 곳에서 만든다
    const source = await readFile(join(SRC_DIR, "gui", "main", "windows.ts"), "utf8");
    expect(source).toContain("contextIsolation: true");
    expect(source).toContain("sandbox: true");
    expect(source).toContain("nodeIntegration: false");
    expect(source).toContain('"will-navigate"');
    expect(source).toContain('action: "deny"');
    const index = await readFile(join(SRC_DIR, "gui", "main", "index.ts"), "utf8");
    expect(index).not.toContain("new BrowserWindow(");
  });

  it("main 창은 html <title>로 창 제목을 덮지 않게 page-title-updated를 막는다", async () => {
    const source = await readFile(join(SRC_DIR, "gui", "main", "windows.ts"), "utf8");
    expect(source).toMatch(/"page-title-updated",\s*\(event\)\s*=>\s*event\.preventDefault\(\)/);
  });
});
