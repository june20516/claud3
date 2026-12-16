/** Gemini CLI(`$GEMINI_CLI_HOME/.gemini`, 없으면 `~/.gemini`) 가져오기 어댑터 */
import { join } from "node:path";
import { isRecord } from "../../guards.js";
import type { ImportSource } from "../types.js";
import {
  createScannedSource,
  envValue,
  readSettingsFile,
  scanRulebook,
  scanSkills,
  unsupportedConfigItem,
  type OtherSourceOptions,
  type ScannedItem,
} from "./shared.js";

const DEFAULT_RULEBOOK_NAME = "GEMINI.md";

/** `settings.json`의 `context.fileName`(문자열 또는 배열). 쓸 수 있는 값이 없으면 기본 이름. 배열이면 있는 파일을 모두 이어 쓴다 */
function rulebookNames(settings: Record<string, unknown> | undefined): string[] {
  const context = settings?.context;
  const fileName = isRecord(context) ? context.fileName : undefined;
  const names = (Array.isArray(fileName) ? fileName : [fileName]).filter(
    (name): name is string => typeof name === "string" && name !== "",
  );
  return names.length > 0 ? names : [DEFAULT_RULEBOOK_NAME];
}

export function createGeminiSource(options: OtherSourceOptions): ImportSource {
  const base = envValue(options.env, "GEMINI_CLI_HOME") ?? options.homeDir;
  const configDir = join(base, ".gemini");
  return createScannedSource({
    id: "gemini",
    label: "Gemini CLI",
    configDir,
    onWarning: options.onWarning,
    async scan(warnings) {
      const settings = await readSettingsFile(join(configDir, "settings.json"));
      const scanned: ScannedItem[] = [
        // Gemini의 GEMINI.md는 `@파일.md`로 다른 파일을 가져온다
        ...(await scanRulebook({
          configDir,
          homeDir: options.homeDir,
          names: rulebookNames(settings),
          followImports: true,
          joinAll: true,
          warnings,
        })),
        ...(await scanSkills(join(configDir, "skills"), "gemini")),
      ];
      const mcpServers = settings?.mcpServers;
      if (isRecord(mcpServers) && Object.keys(mcpServers).length > 0) {
        scanned.push(unsupportedConfigItem("settings.json", mcpServers));
      }
      return scanned;
    },
  });
}
