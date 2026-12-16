/** Pi(`$PI_CODING_AGENT_DIR`, 없으면 `~/.pi/agent`) 가져오기 어댑터 */
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import { createScannedSource, envValue, scanRulebook, scanSkills, type OtherSourceOptions } from "./shared.js";

/** 처음 있는 것을 쓴다 */
const RULEBOOK_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export function createPiSource(options: OtherSourceOptions): ImportSource {
  const configDir = envValue(options.env, "PI_CODING_AGENT_DIR") ?? join(options.homeDir, ".pi", "agent");
  return createScannedSource({
    id: "pi",
    label: "Pi",
    configDir,
    onWarning: options.onWarning,
    async scan(warnings) {
      return [
        ...(await scanRulebook({
          configDir,
          homeDir: options.homeDir,
          names: RULEBOOK_NAMES,
          displayName: "AGENTS.md",
          followImports: false,
          warnings,
        })),
        ...(await scanSkills(join(configDir, "skills"), "pi")),
      ];
    },
  });
}
