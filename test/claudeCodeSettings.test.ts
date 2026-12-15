import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readClaudeCodeDefaultMode } from "../src/claudeCodeSettings.js";

let root: string;
let home: string;
let cwd: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cc-settings-"));
  home = join(root, "home");
  cwd = join(root, "project");
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(join(cwd, ".claude"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeSettings(path: string, defaultMode: unknown): Promise<void> {
  await writeFile(path, JSON.stringify({ permissions: { defaultMode } }), "utf8");
}

const userPath = () => join(home, ".claude", "settings.json");
const projectPath = () => join(cwd, ".claude", "settings.json");
const localPath = () => join(cwd, ".claude", "settings.local.json");

describe("readClaudeCodeDefaultMode", () => {
  it("파일이 없으면 모드도 경고도 없다", async () => {
    expect(await readClaudeCodeDefaultMode({ homeDir: home, cwd })).toEqual({ warnings: [] });
  });

  it("사용자 → 프로젝트 → 로컬 순서로 뒤가 앞을 덮는다", async () => {
    await writeSettings(userPath(), "plan");
    expect(await readClaudeCodeDefaultMode({ homeDir: home, cwd })).toEqual({ mode: "plan", warnings: [] });
    await writeSettings(projectPath(), "acceptEdits");
    expect((await readClaudeCodeDefaultMode({ homeDir: home, cwd })).mode).toBe("acceptEdits");
    await writeSettings(localPath(), "auto");
    expect((await readClaudeCodeDefaultMode({ homeDir: home, cwd })).mode).toBe("auto");
  });

  it("defaultMode가 없는 파일은 앞 값을 덮지 않는다", async () => {
    await writeSettings(userPath(), "plan");
    await writeFile(projectPath(), JSON.stringify({ permissions: { allow: ["Bash"] } }), "utf8");
    expect((await readClaudeCodeDefaultMode({ homeDir: home, cwd })).mode).toBe("plan");
  });

  it("하네스 모드에 없는 값(bypassPermissions 등)은 경고하고 모드 없이 돌려준다", async () => {
    await writeSettings(userPath(), "plan");
    await writeSettings(localPath(), "bypassPermissions");
    const result = await readClaudeCodeDefaultMode({ homeDir: home, cwd });
    expect(result.mode).toBeUndefined();
    expect(result.warnings).toEqual([
      `Claude Code 설정의 permissions.defaultMode "bypassPermissions"는 쓸 수 없는 권한 모드입니다 (${localPath()})`,
    ]);
  });

  it("JSON이 깨진 파일은 경고하고 건너뛴다", async () => {
    await writeSettings(userPath(), "plan");
    await writeFile(projectPath(), "{ 깨짐", "utf8");
    const result = await readClaudeCodeDefaultMode({ homeDir: home, cwd });
    expect(result.mode).toBe("plan");
    expect(result.warnings).toEqual([`Claude Code 설정을 읽지 못했습니다 (${projectPath()})`]);
  });
});
