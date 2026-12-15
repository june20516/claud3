import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { SelectablePermissionMode } from "./permissionModes.js";

export interface BaseOptionsParams {
  cwd: string;
  apiKey: string;
  model?: string;
  permissionMode?: SelectablePermissionMode;
  /**
   * --persona로 켠 인격. 시스템 프롬프트 끝에 붙일 소개와 SDK hooks, 성장 도구 허용 목록.
   * 성장 도구 MCP 서버는 연결마다 새 인스턴스가 필요해 여기 두지 않고 Session의 connectOptions로 넣는다.
   */
  persona?: {
    systemAppend: string;
    hooks: NonNullable<Options["hooks"]>;
    allowedTools?: string[];
  };
}

/**
 * Claude Code와 같은 환경으로 동작하도록 SDK 옵션을 만든다.
 * 플러그인은 settingSources의 enabledPlugins로 자동 로드되므로 따로 넘기지 않는다
 * (docs/suberpowers/notes/probe-results.md 3번).
 */
export function buildBaseOptions({ cwd, apiKey, model, permissionMode, persona }: BaseOptionsParams): Options {
  return {
    cwd,
    settingSources: ["user", "project", "local"],
    systemPrompt:
      persona === undefined
        ? { type: "preset", preset: "claude_code" }
        : { type: "preset", preset: "claude_code", append: persona.systemAppend },
    ...(persona === undefined ? {} : { hooks: persona.hooks }),
    ...(persona?.allowedTools === undefined ? {} : { allowedTools: persona.allowedTools }),
    includePartialMessages: true,
    env: { ...process.env, ANTHROPIC_API_KEY: apiKey },
    ...(model === undefined ? {} : { model }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
  };
}
