import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");
const productName = (JSON.parse(read("package.json")) as { productName: string }).productName;

const FAIL_MESSAGE = "앱(.app)을 만들지 못했습니다. 터미널 안정판은 승격됐습니다";

describe("electron-builder 설정", () => {
  it("제품 이름은 package.json과 같고 SDK 실행 파일 패키지는 asar 밖에 둔다", async () => {
    const { default: config } = (await import(
      new URL("electron-builder.config.mjs", root).href
    )) as { default: Record<string, unknown> };
    expect(config.productName).toBe(productName);
    expect(config.asarUnpack).toContain("node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**");
    expect((config.directories as { output: string }).output).toBe("release");
    expect(config.files).toEqual(["out/**", "package.json", "node_modules/**"]);
    const mac = config.mac as { target: string; identity: null };
    expect(mac.target).toBe("dir");
    expect(mac.identity).toBeNull();
  });

  it("gui:package는 gui:build 뒤 electron-builder를 부른다", () => {
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["gui:package"]).toBe(
      "npm run gui:build && electron-builder --config electron-builder.config.mjs",
    );
  });
});

describe.each(["scripts/promote.sh", "scripts/rollback.sh"])("%s", (path) => {
  const source = read(path);

  it(".app 만들기와 ~/Applications 대상, 실패 문구가 있다", () => {
    expect(source).toContain("npm run gui:package");
    expect(source).toContain("$HOME/Applications");
    expect(source).toContain("release/mac-arm64");
    expect(source).toContain(FAIL_MESSAGE);
  });

  it(".app 실패가 스크립트를 죽이지 않는다", () => {
    expect(source).toContain("if ! build_app");
  });
});
