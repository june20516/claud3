import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const HARNESS_DIR = join(import.meta.dirname, "..", "src", "harness");

/** 하네스가 import하면 안 되는 대상: 인격 코드, Agent SDK, MCP SDK */
const FORBIDDEN = [/(^|\/)persona(\/|\.js$)/, /^@anthropic-ai\/claude-agent-sdk/, /^@modelcontextprotocol\//];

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

describe("하네스 경계", () => {
  it("검사 패턴이 금지 대상을 잡는다", () => {
    const source = [
      'import { isRecord } from "../../persona/guards.js";',
      'import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";',
      'const m = await import("@modelcontextprotocol/sdk/server/mcp.js");',
    ].join("\n");
    const found = importSpecifiers(source).filter((spec) => FORBIDDEN.some((rule) => rule.test(spec)));
    expect(found).toHaveLength(3);
  });

  it("src/harness/**는 인격·Agent SDK·MCP SDK를 import하지 않는다", async () => {
    const violations: string[] = [];
    for (const file of await sourceFiles(HARNESS_DIR)) {
      const source = await readFile(file, "utf8");
      for (const spec of importSpecifiers(source)) {
        if (FORBIDDEN.some((rule) => rule.test(spec))) {
          violations.push(`${file.slice(HARNESS_DIR.length + 1)}: ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
