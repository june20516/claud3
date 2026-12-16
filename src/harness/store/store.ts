import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "../fileLock.js";
import { projectKey } from "../record/types.js";
import { readJsonFile, writeFileAtomic, type Validated } from "./jsonFile.js";
import { harnessPaths, type HarnessPaths } from "./paths.js";
import {
  EMPTY_HOOKS,
  EMPTY_MCP,
  EMPTY_PERMISSIONS,
  EMPTY_PROJECT,
  EMPTY_SOURCES,
  validateHooksFile,
  validateMcpFile,
  validatePermissionsFile,
  validateProjectSettings,
  validateSourcesFile,
  type HooksFile,
  type McpFile,
  type PermissionsFile,
  type ProjectSettings,
  type SourcesFile,
} from "./types.js";

export interface HarnessStoreOptions {
  configDir: string;
  onWarning(message: string): void;
}

export interface HarnessStore {
  readonly paths: HarnessPaths;
  readRulebook(): Promise<string>;
  writeRulebook(text: string): Promise<void>;
  readMcp(): Promise<McpFile>;
  writeMcp(file: McpFile): Promise<void>;
  readHooks(): Promise<HooksFile>;
  writeHooks(file: HooksFile): Promise<void>;
  readPermissions(): Promise<PermissionsFile>;
  writePermissions(file: PermissionsFile): Promise<void>;
  readSources(): Promise<SourcesFile>;
  writeSources(file: SourcesFile): Promise<void>;
  /** 잠금 안에서 디스크를 다시 읽고 바꿔 쓴다 */
  updateSources(update: (previous: SourcesFile) => SourcesFile): Promise<SourcesFile>;
  readProject(cwd: string): Promise<ProjectSettings>;
  writeProject(cwd: string, settings: ProjectSettings): Promise<void>;
  updateProject(cwd: string, update: (previous: ProjectSettings) => ProjectSettings): Promise<ProjectSettings>;
  /** 룰북이 비었고 skills·mcp·hooks가 비었고 `sources.json`이 없으면 참 */
  isEmpty(): Promise<boolean>;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

export function createHarnessStore({ configDir, onWarning }: HarnessStoreOptions): HarnessStore {
  const paths = harnessPaths(configDir);
  /** 경고는 파일마다 한 번 */
  const warned = new Set<string>();

  async function read<T>(
    path: string,
    validate: (value: unknown) => Validated<T> | undefined,
    empty: T,
  ): Promise<T> {
    const result = await readJsonFile(path, validate, empty);
    if (result.warnings.length > 0 && !warned.has(path)) {
      warned.add(path);
      for (const message of result.warnings) onWarning(message);
    }
    return result.value;
  }

  async function update<T>(
    path: string,
    validate: (value: unknown) => Validated<T> | undefined,
    empty: T,
    change: (previous: T) => T,
  ): Promise<T> {
    return withFileLock(
      path,
      async () => {
        const next = change(await read(path, validate, empty));
        await writeFileAtomic(path, json(next));
        return next;
      },
      path,
    );
  }

  const projectFile = (cwd: string) => join(paths.projectsDir, `${projectKey(cwd)}.json`);
  const readProject = (cwd: string) => read(projectFile(cwd), validateProjectSettings, EMPTY_PROJECT);

  async function readRulebook(): Promise<string> {
    try {
      return await readFile(paths.rulebook, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return "";
      throw error;
    }
  }

  async function dirHasEntries(dir: string): Promise<boolean> {
    try {
      return (await readdir(dir)).length > 0;
    } catch (error) {
      if (isMissingFile(error)) return false;
      throw error;
    }
  }

  return {
    paths,
    readRulebook,
    async writeRulebook(text) {
      await writeFileAtomic(paths.rulebook, text);
    },
    readMcp: () => read(paths.mcp, validateMcpFile, EMPTY_MCP),
    writeMcp: (file) => writeFileAtomic(paths.mcp, json(file)),
    readHooks: () => read(paths.hooks, validateHooksFile, EMPTY_HOOKS),
    writeHooks: (file) => writeFileAtomic(paths.hooks, json(file)),
    readPermissions: () => read(paths.permissions, validatePermissionsFile, EMPTY_PERMISSIONS),
    writePermissions: (file) => writeFileAtomic(paths.permissions, json(file)),
    readSources: () => read(paths.sources, validateSourcesFile, EMPTY_SOURCES),
    writeSources: (file) => writeFileAtomic(paths.sources, json(file)),
    updateSources: (change) => update(paths.sources, validateSourcesFile, EMPTY_SOURCES, change),
    readProject,
    async writeProject(cwd, settings) {
      await mkdir(paths.projectsDir, { recursive: true });
      await writeFileAtomic(projectFile(cwd), json(settings));
    },
    updateProject: (cwd, change) => update(projectFile(cwd), validateProjectSettings, EMPTY_PROJECT, change),
    async isEmpty() {
      if ((await readRulebook()).trim() !== "") return false;
      if (await dirHasEntries(paths.skillsDir)) return false;
      if (Object.keys((await read(paths.mcp, validateMcpFile, EMPTY_MCP)).mcpServers).length > 0) return false;
      if (Object.keys((await read(paths.hooks, validateHooksFile, EMPTY_HOOKS)).hooks).length > 0) return false;
      return !(await exists(paths.sources));
    },
  };
}
