/** 가져오기 소스 어댑터 계약 (spec 2 4절). 어댑터는 소스 파일을 읽기만 한다 */
import type { SelectablePermissionMode } from "../../permissionModes.js";
import type { McpServerSpec } from "../runner.js";
import type { HookEventName, HookMatcherGroup, HooksFile, RuleLists } from "../store/types.js";

export type SourceItemKind = "rulebook" | "skill" | "mcp" | "hook" | "permission" | "plugin" | "session";

export interface DetectResult {
  installed: boolean;
  configDir?: string;
  note?: string;
}

export interface SourceItem {
  /** 소스 안에서 안정된 id */
  id: string;
  kind: SourceItemKind;
  name: string;
  /** sha256(플러그인은 `<이름>@<버전>`) */
  fingerprint: string;
  /** false면 reason */
  importable: boolean;
  reason?: string;
}

export type ImportPayload =
  | {
      kind: "rulebook";
      text: string;
      /**
       * 룰북이 `@경로`로 (깊이 5까지 거쳐) 부르는 파일 전부, 처음 나온 순서.
       * `relPath`는 `~/.claude` 안이면 그 기준 상대 경로, 홈 안이면 `~/…`, 그 밖은 절대 경로
       */
      files: { relPath: string; text: string }[];
    }
  | { kind: "skill"; name: string; dir: string }
  | { kind: "mcp"; name: string; server: McpServerSpec }
  | { kind: "hook"; event: HookEventName; group: HookMatcherGroup }
  | { kind: "permission"; lists: RuleLists; defaultMode?: SelectablePermissionMode }
  | {
      kind: "plugin";
      /** 마켓 이름을 뗀 플러그인 이름. 복사본 폴더는 `<name>@<version>` */
      name: string;
      version: string;
      /** 설치 폴더(복사 원본) */
      dir: string;
      /** 지원하는 command 훅만. `${CLAUDE_PLUGIN_ROOT}` 등은 바꾸지 않은 원문 */
      hooks?: HooksFile;
      mcpServers?: Record<string, McpServerSpec>;
      /** `SKILL.md`가 있는 스킬 폴더(설치 폴더 안 절대 경로) */
      skillDirs: string[];
    }
  | { kind: "session"; sessionId: string; file: string };

export interface ImportSource {
  readonly id: string;
  readonly label: string;
  detect(): Promise<DetectResult>;
  /** 가져올 수 있는 항목과 못 하는 항목. 세션은 넣지 않는다 */
  listItems(): Promise<SourceItem[]>;
  /** 없는 항목이나 가져올 수 없는 항목이면 던진다 */
  readItem(itemId: string): Promise<ImportPayload>;
  /** 그 cwd의 CLI 세션(세션을 들여올 수 있는 소스만) */
  listSessions?(cwd: string): Promise<SourceItem[]>;
}
