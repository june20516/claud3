import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), "utf8");
const productName = (JSON.parse(read("package.json")) as { productName: string }).productName;

const FAIL_MESSAGE = "앱(.app)을 만들지 못했습니다";
const NO_PACKAGE_MESSAGE = "이 안정판에는 GUI 패키징(gui:package)이 없어 앱(.app)을 만들지 않았습니다";
const STAGE_NOTE: Record<string, string> = {
  "scripts/promote.sh": "터미널 안정판은 승격됐습니다",
  "scripts/rollback.sh": "터미널 안정판은 되돌렸습니다",
};

describe("electron-builder 설정", () => {
  it("제품 이름은 package.json과 같고 SDK 실행 파일 패키지는 asar 밖에 둔다", async () => {
    const { default: config } = (await import(
      new URL("electron-builder.config.mjs", root).href
    )) as { default: Record<string, unknown> };
    expect(config.productName).toBe(productName);
    expect(config.asarUnpack).toContain("node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**");
    expect((config.directories as { output: string }).output).toBe("release");
    expect(config.files).toContain("out/**");
    expect(config.appId).not.toMatch(/[^a-z0-9.]/);
    expect(config.appId).toContain(productName.toLowerCase().replace(/[^a-z0-9]/g, ""));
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

describe("scripts/build-app.sh", () => {
  const source = read("scripts/build-app.sh");

  it("gui:package로 만들고 ~/Applications에 임시 이름으로 복사한 뒤 mv로 바꾼다", () => {
    expect(source).toContain("npm run gui:package");
    expect(source).toContain("$HOME/Applications");
    expect(source).toContain("release/mac-arm64");
    expect(source).toContain("mv ");
    expect(source.indexOf("cp -R")).toBeLessThan(source.indexOf('rm -rf "$app_dst"'));
    for (const line of source.split("\n").filter((l) => /^\s*(mkdir|rm|cp|mv) /.test(l))) {
      expect(line).toContain("|| return 1");
    }
  });

  it("실패 문구 뒤에 부르는 쪽이 넘긴 안내를 붙이고, 승격 문구를 고정해 두지 않는다", () => {
    expect(source).toContain(FAIL_MESSAGE);
    expect(source).toContain('${1:-}');
    expect(source).not.toContain("승격됐습니다");
  });

  it("그 안정판에 gui:package 스크립트가 없으면 그렇다고 안내하고 만들지 않는다", () => {
    expect(source).toContain("gui:package");
    expect(source).toContain(NO_PACKAGE_MESSAGE);
    expect(source.indexOf(NO_PACKAGE_MESSAGE)).toBeLessThan(source.indexOf("if ! build_app"));
  });
});

describe.each(["scripts/promote.sh", "scripts/rollback.sh"])("%s", (path) => {
  const source = read(path);

  it("build-app.sh를 부르고 실패해도 죽지 않는다", () => {
    expect(source).toContain("build-app.sh");
    expect(source).not.toContain("build_app()");
    expect(source).toMatch(/build-app\.sh.*\|\| true/);
  });

  it("build-app.sh에 자기 단계의 안내 문구를 넘긴다", () => {
    expect(source).toContain(`build-app.sh" "${STAGE_NOTE[path]}"`);
  });
});
