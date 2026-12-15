import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePermissionMode } from "./permissionModes.js";
import type { SelectablePermissionMode } from "./permissionModes.js";

export interface ClaudeCodeModeResult {
  /** 하네스 모드로 쓸 수 있는 값일 때만 */
  mode?: SelectablePermissionMode;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 파일의 permissions.defaultMode. 파일이 없거나 값이 없으면 undefined, JSON이 깨졌으면 "broken". */
async function readDefaultMode(path: string): Promise<string | undefined | "broken"> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return "broken";
  }
  const permissions = isRecord(value) ? value.permissions : undefined;
  const mode = isRecord(permissions) ? permissions.defaultMode : undefined;
  return typeof mode === "string" ? mode : undefined;
}

/**
 * Claude Code 설정의 `permissions.defaultMode`를 SDK `settingSources`와 같은 범위에서 읽는다.
 * 사용자(`~/.claude/settings.json`) → 프로젝트(`.claude/settings.json`) → 로컬(`.claude/settings.local.json`),
 * 뒤가 앞을 덮는다. 하네스 모드에 없는 값(bypassPermissions 등)은 경고하고 모드 없이 돌려준다.
 */
export async function readClaudeCodeDefaultMode({ homeDir, cwd }: { homeDir: string; cwd: string }): Promise<ClaudeCodeModeResult> {
  const paths = [
    join(homeDir, ".claude", "settings.json"),
    join(cwd, ".claude", "settings.json"),
    join(cwd, ".claude", "settings.local.json"),
  ];
  const warnings: string[] = [];
  let found: { value: string; path: string } | undefined;
  for (const path of paths) {
    const value = await readDefaultMode(path);
    if (value === "broken") {
      warnings.push(`Claude Code 설정을 읽지 못했습니다 (${path})`);
    } else if (value !== undefined) {
      found = { value, path };
    }
  }
  if (found === undefined) {
    return { warnings };
  }
  const mode = parsePermissionMode(found.value);
  if (mode === undefined) {
    warnings.push(`Claude Code 설정의 permissions.defaultMode "${found.value}"는 쓸 수 없는 권한 모드입니다 (${found.path})`);
    return { warnings };
  }
  return { mode, warnings };
}
