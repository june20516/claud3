import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { withFileLock } from "../fileLock.js";
import { projectKey } from "../record/types.js";
import { isMissingFile, readJsonFile, writeFileAtomic, type JsonReadResult, type Validated } from "./jsonFile.js";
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

/**
 * 프로젝트별 설정 파일(`projects/<키>.json`)의 키. 세션 기록의 `projectKey`는 영숫자가 아닌 글자를 모두 `-`로 바꿔
 * `/a/b-c`와 `/a/b/c`가 같아지므로, 신뢰·규칙이 섞이지 않게 루트 절대 경로의 sha256 앞 8자를 붙인다(R98).
 * 프로젝트 설정을 읽고 쓰는 곳은 모두 이 저장소의 `readProject`·`writeProject`·`updateProject`를 거쳐 이 키를 쓴다
 */
export function projectSettingsKey(projectRoot: string): string {
  const hash = createHash("sha256").update(projectRoot).digest("hex").slice(0, 8);
  return `${projectKey(projectRoot)}-${hash}`;
}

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
  /** 잠금 안에서 디스크를 다시 읽고 바꿔 쓴다. 파일이 깨져 있으면 덮어쓰지 않고 던진다 */
  updateMcp(update: (previous: McpFile) => McpFile): Promise<McpFile>;
  readHooks(): Promise<HooksFile>;
  writeHooks(file: HooksFile): Promise<void>;
  /** 잠금 안에서 디스크를 다시 읽고 바꿔 쓴다. 파일이 깨져 있으면 덮어쓰지 않고 던진다 */
  updateHooks(update: (previous: HooksFile) => HooksFile): Promise<HooksFile>;
  readPermissions(): Promise<PermissionsFile>;
  writePermissions(file: PermissionsFile): Promise<void>;
  /** 잠금 안에서 디스크를 다시 읽고 바꿔 쓴다. 파일이 깨져 있으면 덮어쓰지 않고 던진다 */
  updatePermissions(update: (previous: PermissionsFile) => PermissionsFile): Promise<PermissionsFile>;
  readSources(): Promise<SourcesFile>;
  writeSources(file: SourcesFile): Promise<void>;
  /** 잠금 안에서 디스크를 다시 읽고 바꿔 쓴다 */
  updateSources(update: (previous: SourcesFile) => SourcesFile): Promise<SourcesFile>;
  readProject(projectRoot: string): Promise<ProjectSettings>;
  writeProject(projectRoot: string, settings: ProjectSettings): Promise<void>;
  updateProject(projectRoot: string, update: (previous: ProjectSettings) => ProjectSettings): Promise<ProjectSettings>;
  /** 룰북이 비었고 skills·mcp·hooks가 비었고 `sources.json`이 없으면 참 */
  isEmpty(): Promise<boolean>;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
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

  async function readResult<T>(
    path: string,
    validate: (value: unknown) => Validated<T> | undefined,
    empty: T,
  ): Promise<JsonReadResult<T>> {
    const result = await readJsonFile(path, validate, empty);
    if (result.warnings.length > 0 && !warned.has(path)) {
      warned.add(path);
      for (const message of result.warnings) onWarning(message);
    }
    // 파일이 없으면 `empty` 상수 자체가 오므로, 부르는 쪽이 고쳐도 상수가 바뀌지 않게 복사해 준다
    return { ...result, value: structuredClone(result.value) };
  }

  async function read<T>(
    path: string,
    validate: (value: unknown) => Validated<T> | undefined,
    empty: T,
  ): Promise<T> {
    return (await readResult(path, validate, empty)).value;
  }

  /** 같은 파일 쓰기는 잠그고 한다 */
  function write(path: string, value: unknown): Promise<void> {
    return withFileLock(path, () => writeFileAtomic(path, json(value)), path);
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
        // 깨진 파일은 비어 있는 것으로 보고 덮어쓰면 손으로 고칠 기회를 잃으므로 던진다
        const current = await readResult(path, validate, empty);
        if (current.failure !== undefined) {
          throw new Error(`${basename(path)}이 깨져 있어 저장하지 않았습니다: ${current.failure}`);
        }
        const next = change(current.value);
        await writeFileAtomic(path, json(next));
        return next;
      },
      path,
    );
  }

  const projectFile = (projectRoot: string) => join(paths.projectsDir, `${projectSettingsKey(projectRoot)}.json`);
  const readProject = (projectRoot: string) => read(projectFile(projectRoot), validateProjectSettings, EMPTY_PROJECT);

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
      // .DS_Store 같은 숨김 파일은 항목으로 세지 않는다
      return (await readdir(dir)).some((name) => !name.startsWith("."));
    } catch (error) {
      if (isMissingFile(error)) return false;
      throw error;
    }
  }

  return {
    paths,
    readRulebook,
    async writeRulebook(text) {
      await withFileLock(paths.rulebook, () => writeFileAtomic(paths.rulebook, text), paths.rulebook);
    },
    readMcp: () => read(paths.mcp, validateMcpFile, EMPTY_MCP),
    writeMcp: (file) => write(paths.mcp, file),
    updateMcp: (change) => update(paths.mcp, validateMcpFile, EMPTY_MCP, change),
    readHooks: () => read(paths.hooks, validateHooksFile, EMPTY_HOOKS),
    writeHooks: (file) => write(paths.hooks, file),
    updateHooks: (change) => update(paths.hooks, validateHooksFile, EMPTY_HOOKS, change),
    readPermissions: () => read(paths.permissions, validatePermissionsFile, EMPTY_PERMISSIONS),
    writePermissions: (file) => write(paths.permissions, file),
    updatePermissions: (change) => update(paths.permissions, validatePermissionsFile, EMPTY_PERMISSIONS, change),
    readSources: () => read(paths.sources, validateSourcesFile, EMPTY_SOURCES),
    writeSources: (file) => write(paths.sources, file),
    updateSources: (change) => update(paths.sources, validateSourcesFile, EMPTY_SOURCES, change),
    readProject,
    async writeProject(projectRoot, settings) {
      await write(projectFile(projectRoot), settings);
    },
    updateProject: (projectRoot, change) => update(projectFile(projectRoot), validateProjectSettings, EMPTY_PROJECT, change),
    async isEmpty() {
      if ((await readRulebook()).trim() !== "") return false;
      if (await dirHasEntries(paths.skillsDir)) return false;
      if (Object.keys((await read(paths.mcp, validateMcpFile, EMPTY_MCP)).mcpServers).length > 0) return false;
      if (Object.keys((await read(paths.hooks, validateHooksFile, EMPTY_HOOKS)).hooks).length > 0) return false;
      return !(await exists(paths.sources));
    },
  };
}
