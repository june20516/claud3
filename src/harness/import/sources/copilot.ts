/** Copilot CLI(`$COPILOT_HOME`, 없으면 `~/.copilot`) 가져오기 어댑터 */
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import {
  createScannedSource,
  envValue,
  scanRulebook,
  scanSkills,
  scanUnsupportedFiles,
  type OtherSourceOptions,
} from "./shared.js";

export function createCopilotSource(options: OtherSourceOptions): ImportSource {
  const configDir = envValue(options.env, "COPILOT_HOME") ?? join(options.homeDir, ".copilot");
  return createScannedSource({
    id: "copilot",
    label: "Copilot CLI",
    configDir,
    onWarning: options.onWarning,
    async scan(warnings) {
      return [
        ...(await scanRulebook({
          configDir,
          homeDir: options.homeDir,
          names: ["copilot-instructions.md"],
          followImports: false,
          warnings,
        })),
        ...(await scanSkills(join(configDir, "skills"), "copilot")),
        ...(await scanUnsupportedFiles(configDir, ["config.json"])),
      ];
    },
  });
}
