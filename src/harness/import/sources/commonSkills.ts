/** 공통 위치(`~/.agents/skills`) 가져오기 어댑터. 여러 도구가 함께 읽는 스킬은 여기에만 둔다(다른 소스에 섞지 않음) */
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import { createScannedSource, scanSkills, type OtherSourceOptions } from "./shared.js";

export function createCommonSkillsSource(options: OtherSourceOptions): ImportSource {
  const skillsDir = join(options.homeDir, ".agents", "skills");
  return createScannedSource({
    id: "agents-skills",
    label: "공통 위치(~/.agents/skills)",
    configDir: skillsDir,
    onWarning: options.onWarning,
    scan: () => scanSkills(skillsDir, "agents-skills"),
  });
}
