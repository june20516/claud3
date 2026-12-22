// 관리 창 전용 IPC 호출의 창 확인. Electron을 모른다.

function isManage<E extends { kind: string }>(entry: E): entry is E & { kind: "manage" } {
  return entry.kind === "manage";
}

/** 관리 창에서 온 호출만 받는다. 아니면 던진다 */
export function manageOnly<E extends { kind: string }>(entry: E, name: string): E & { kind: "manage" } {
  if (!isManage(entry)) throw new Error(`관리 창에서만 부를 수 있습니다: ${name}`);
  return entry;
}
