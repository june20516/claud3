import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = resolve(import.meta.dirname, "..", "src");
const HARNESS_DIR = join(SRC_DIR, "harness");
/** 실행기는 SDK를 쓰는 쪽이라 따라가지 않는다 */
const RUNNER_DIR = join(SRC_DIR, "runner");
const PERSONA_DIR = join(SRC_DIR, "persona");

/** 하네스가 (직접이든 거쳐서든) import하면 안 되는 패키지: Agent SDK, MCP SDK */
const FORBIDDEN_PACKAGES = [/^@anthropic-ai\/claude-agent-sdk/, /^@modelcontextprotocol\//];

async function sourceFiles(dir: string): Promise<string[]> {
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

/** `import … from "x"`, `export … from "x"`, `import "x"`, `import("x")`의 x */
function importSpecifiers(source: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
  return Array.from(source.matchAll(pattern), (match) => match[1] ?? "");
}

/** 상대 import(`./x.js`)를 실제 소스 파일(.ts·.tsx)로 */
function resolveRelative(fromFile: string, spec: string): string | undefined {
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, "");
  return [".ts", ".tsx"].map((ext) => base + ext).find((path) => existsSync(path));
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

/** src/harness/**에서 상대 import로 닿는 모든 모듈을 훑어 금지된 의존을 모은다 */
async function boundaryViolations(): Promise<string[]> {
  const violations: string[] = [];
  const seen = new Set<string>();
  const queue = await sourceFiles(HARNESS_DIR);
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const where = relative(SRC_DIR, file);
    for (const spec of importSpecifiers(await readFile(file, "utf8"))) {
      if (!spec.startsWith(".")) {
        if (FORBIDDEN_PACKAGES.some((rule) => rule.test(spec))) violations.push(`${where}: ${spec}`);
        continue;
      }
      const target = resolveRelative(file, spec);
      if (target === undefined || isInside(target, RUNNER_DIR)) continue;
      if (isInside(target, PERSONA_DIR)) {
        violations.push(`${where}: ${spec}`);
        continue;
      }
      queue.push(target);
    }
  }
  return violations;
}

describe("하네스 경계", () => {
  it("검사 패턴이 import 지정자를 잡는다", () => {
    const source = [
      'import { isRecord } from "../../persona/guards.js";',
      'import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";',
      'const m = await import("@modelcontextprotocol/sdk/server/mcp.js");',
      'export { x } from "./x.js";',
    ].join("\n");
    expect(importSpecifiers(source)).toEqual([
      "../../persona/guards.js",
      "@anthropic-ai/claude-agent-sdk",
      "@modelcontextprotocol/sdk/server/mcp.js",
      "./x.js",
    ]);
  });

  it("src/harness/**와 거기서 닿는 모듈(src/runner/** 제외)은 인격·Agent SDK·MCP SDK를 import하지 않는다", async () => {
    expect(await boundaryViolations()).toEqual([]);
  });
});
