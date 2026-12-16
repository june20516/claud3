/** OpenCode(`~/.config/opencode`) 가져오기 어댑터 */
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import { createScannedSource, scanRulebook, scanSkills, scanUnsupportedFiles, type OtherSourceOptions } from "./shared.js";

export function createOpenCodeSource(options: OtherSourceOptions): ImportSource {
  const configDir = join(options.homeDir, ".config", "opencode");
  return createScannedSource({
    id: "opencode",
    label: "OpenCode",
    configDir,
    onWarning: options.onWarning,
    async scan(warnings) {
      return [
        ...(await scanRulebook({
          configDir,
          homeDir: options.homeDir,
          names: ["AGENTS.md"],
          followImports: false,
          warnings,
        })),
        ...(await scanSkills(join(configDir, "skills"), "opencode")),
        ...(await scanUnsupportedFiles(configDir, ["opencode.json", "opencode.jsonc"])),
      ];
    },
  });
}
