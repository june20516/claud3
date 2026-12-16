import { join } from "node:path";

/** 하네스 공통 저장소의 경로 모음 (spec 2절) */
export interface HarnessPaths {
  root: string;
  rulebook: string;
  rulesDir: string;
  importsDir: string;
  skillsDir: string;
  mcp: string;
  hooks: string;
  permissions: string;
  sources: string;
  vendorDir: string;
  pluginDataDir: string;
  /** 프로젝트별 설정(`<projectKey>.json`). spec 2절 트리에서 `harness/`와 같은 층 */
  projectsDir: string;
}

export function harnessPaths(configDir: string): HarnessPaths {
  const root = join(configDir, "harness");
  return {
    root,
    rulebook: join(root, "AGENTS.md"),
    rulesDir: join(root, "rules"),
    importsDir: join(root, "imports"),
    skillsDir: join(root, "skills"),
    mcp: join(root, "mcp.json"),
    hooks: join(root, "hooks.json"),
    permissions: join(root, "permissions.json"),
    sources: join(root, "sources.json"),
    vendorDir: join(root, "vendor"),
    pluginDataDir: join(root, "plugin-data"),
    projectsDir: join(configDir, "projects"),
  };
}
