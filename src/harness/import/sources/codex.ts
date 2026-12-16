/** Codex(`$CODEX_HOME`, 없으면 `~/.codex`) 가져오기 어댑터. 스킬은 공통 위치 소스가 맡는다 */
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import { createScannedSource, envValue, scanRulebook, scanUnsupportedFiles, type OtherSourceOptions } from "./shared.js";

export function createCodexSource(options: OtherSourceOptions): ImportSource {
  const configDir = envValue(options.env, "CODEX_HOME") ?? join(options.homeDir, ".codex");
  return createScannedSource({
    id: "codex",
    label: "Codex",
    configDir,
    onWarning: options.onWarning,
    async scan(warnings) {
      return [
        ...(await scanRulebook({
          configDir,
          homeDir: options.homeDir,
          names: ["AGENTS.override.md", "AGENTS.md"],
          displayName: "AGENTS.md",
          followImports: false,
          warnings,
        })),
        ...(await scanUnsupportedFiles(configDir, ["config.toml"])),
      ];
    },
  });
}
