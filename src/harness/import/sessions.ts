/** Claude Code CLI 세션 들여오기 (spec 2 4절 "CLI 세션 가져오기"). 변환은 spec 1의 옮기기를 쓴다 */
import { importedSessionIds, migrateSelectedSessions, type MigrateResult } from "../record/migrate.js";
import type { RecordStore } from "../record/store.js";

const CLI_ENTRYPOINT = "cli";

export interface ImportCliSessionsParams {
  /** 고른 세션(소스의 `readItem`이 돌려준 session payload의 id와 파일) */
  items: { sessionId: string; file: string }[];
  records: RecordStore;
  configDir: string;
  onWarning: (message: string) => void;
  /** 옮기기 잠금을 기다리는 최대 시간. 테스트용 */
  lockWaitMs?: number;
}

/** 고른 CLI 세션을 하네스 기록으로 들여온다. 이미 들여온 세션은 그 뒤에 생긴 줄만 이어 붙인다 */
export function importCliSessions(params: ImportCliSessionsParams): Promise<MigrateResult> {
  return migrateSelectedSessions({
    files: params.items.map((item) => ({ sessionId: item.sessionId, path: item.file })),
    entrypoint: CLI_ENTRYPOINT,
    configDir: params.configDir,
    records: params.records,
    // CLI 세션은 인격과 함께 쓴 대화가 아니다
    findPersona: async () => undefined,
    onWarning: params.onWarning,
    ...(params.lockWaitMs === undefined ? {} : { lockWaitMs: params.lockWaitMs }),
  });
}

/** 이미 들여온 CLI 세션 id("이미 들여옴" 표시용) */
export function importedCliSessionIds(configDir: string): Promise<Set<string>> {
  return importedSessionIds(configDir, CLI_ENTRYPOINT);
}
