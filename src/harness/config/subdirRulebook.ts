/** 도구가 처음 들어간 하위 디렉터리의 룰북을 `PostToolUse` 맥락으로 더한다 (spec 2 3절) */
import { stat } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import type { HookHandlers, HookInput } from "../hooks.js";
import { dirsBetween, isInsideDir, readRulebookFiles, rulebookCandidates, type Warn } from "./rulebook.js";

export interface SubdirRulebookParams {
  projectRoot: string;
  cwd: string;
  names: readonly string[];
  homeDir: string;
  /** 읽지 못한 룰북 파일 경고 */
  onWarning?: Warn;
}

export interface SubdirRulebookHandler {
  /** 분배기에 넘길 처리기(`PostToolUse`만) */
  handlers: HookHandlers;
  /** 넣은 디렉터리 기억을 비운다(`/clear`·압축 뒤) */
  reset(): void;
}

const FILE_TOOLS: Readonly<Record<string, string>> = {
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
};
const SEARCH_TOOLS = new Set(["Grep", "Glob"]);

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** 도구 입력이 가리키는 디렉터리(cwd 기준 절대 경로). 경로가 없는 도구면 undefined */
async function targetDirOf(input: HookInput, cwd: string): Promise<string | undefined> {
  if (input.point !== "PostToolUse") return undefined;
  const fileField = FILE_TOOLS[input.toolName];
  if (fileField !== undefined) {
    const value = input.toolInput[fileField];
    return typeof value === "string" && value !== "" ? dirname(resolve(cwd, value)) : undefined;
  }
  if (SEARCH_TOOLS.has(input.toolName)) {
    const value = input.toolInput.path;
    if (typeof value !== "string" || value === "") return undefined;
    const target = resolve(cwd, value);
    return (await isDirectory(target)) ? target : dirname(target);
  }
  return undefined;
}

function heading(projectRoot: string, dir: string): string {
  const rel = relative(projectRoot, dir);
  return `이 디렉터리의 지침(${rel === "" ? "." : rel}):`;
}

export function createSubdirRulebookHandler(params: SubdirRulebookParams): SubdirRulebookHandler {
  /** 이미 본 디렉터리(룰북이 없던 곳도 다시 읽지 않는다) */
  const seen = new Set<string>();

  return {
    handlers: {
      PostToolUse: {
        async run(input) {
          const target = await targetDirOf(input, params.cwd);
          if (target === undefined || target === params.cwd || !isInsideDir(target, params.cwd)) return {};
          // cwd 자체는 시스템 append에 이미 있으므로 그 아래부터 본다
          const dirs = dirsBetween(params.cwd, target)
            .slice(1)
            .filter((dir) => !seen.has(dir));
          // 동시에 온 호출이 같은 디렉터리를 두 번 넣지 않도록 읽기 전에 표시한다
          for (const dir of dirs) seen.add(dir);

          const sections: string[] = [];
          for (const dir of dirs) {
            const pieces = await readRulebookFiles(rulebookCandidates(dir, params.names), params.homeDir, params.onWarning);
            if (pieces.length === 0) continue;
            sections.push(`${heading(params.projectRoot, dir)}\n${pieces.map((piece) => piece.text).join("\n\n")}`);
          }
          return sections.length > 0 ? { additionalContext: sections.join("\n\n") } : {};
        },
      },
    },
    reset() {
      seen.clear();
    },
  };
}
