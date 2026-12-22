// 창 관리자: 열린 창을 기억하고, 같은 인격은 한 창에서만 쓰게 잠근다. 관리 창(앱에 하나)은 따로 기억한다. Electron을 모른다.
// 창은 인격을 잡거나(지금 쓰는 인격) 예약한다(곧 바꿀 인격). 다른 창에게는 둘 다 쓰는 중이다.

export interface ManagedWindow {
  id: number;
  kind: "start" | "chat";
  cwd?: string;
  persona?: string;
  sessionId?: string;
  focus(): void;
}

export type ClaimResult = { ok: true } | { ok: false; holder: ManagedWindow };

export interface WindowManager {
  /** 창의 persona가 있으면 그 인격도 잡는다. 이미 다른 창이 잡았거나 예약했으면 던진다 */
  add(window: ManagedWindow): void;
  remove(id: number): void;
  get(id: number): ManagedWindow | undefined;
  chatWindows(): ManagedWindow[];
  /** 인격을 잡는다. 다른 창이 쓰는 중이면 그 창을 돌려주고 잡지 않는다. 자기가 예약한 인격이면 예약은 없어진다 */
  claimPersona(id: number, persona: string): ClaimResult;
  /** 창은 두고 잡은 인격만 놓는다(인격을 열지 못한 창, spec 12절). 없는 창이면 무시한다 */
  releasePersona(id: number): void;
  /**
   * 잡은 인격은 둔 채 다른 인격을 예약한다. 창마다 하나라 앞 예약은 바뀐다.
   * 다른 창이 쓰는 중이면 그 창을 돌려주고 예약하지 않는다. 이때 이 창의 앞 예약은 그대로 남는다
   */
  reservePersona(id: number, persona: string): ClaimResult;
  /** 없는 창이면 무시한다 */
  releaseReservation(id: number): void;
  holderOfPersona(persona: string): ManagedWindow | undefined;
  holderOfSession(sessionId: string): ManagedWindow | undefined;
  setSession(id: number, sessionId: string | undefined): void;
  /** 이미 열린 창이 있으면 focus()하고 true */
  focusIfOpen(target: { persona?: string; sessionId?: string }, exceptId?: number): boolean;
  /** 열린 관리 창. 인격 잠금·대화 창 목록과 상관없다 */
  manageWindowId(): number | undefined;
  setManageWindow(id: number | undefined): void;
}

export function createWindowManager(): WindowManager {
  const windows = new Map<number, ManagedWindow>();
  /** 창 id → 예약한 인격 */
  const reservations = new Map<number, string>();
  let manageId: number | undefined;

  const find = (
    match: (window: ManagedWindow) => boolean,
    exceptId?: number,
  ): ManagedWindow | undefined =>
    [...windows.values()].find((window) => window.id !== exceptId && match(window));

  /** 인격을 잡았거나 예약한 창 */
  const findUser = (persona: string, exceptId?: number): ManagedWindow | undefined =>
    find((window) => window.persona === persona || reservations.get(window.id) === persona, exceptId);

  const getOrThrow = (id: number): ManagedWindow => {
    const window = windows.get(id);
    if (!window) throw new Error(`알 수 없는 창입니다: ${id}`);
    return window;
  };

  return {
    add(window) {
      if (windows.has(window.id)) throw new Error(`이미 등록된 창입니다: ${window.id}`);
      if (window.persona !== undefined) {
        const holder = findUser(window.persona);
        if (holder) throw new Error(`인격 ${window.persona}은(는) 다른 창이 쓰고 있습니다`);
      }
      windows.set(window.id, window);
    },
    remove(id) {
      windows.delete(id);
      reservations.delete(id);
      if (manageId === id) manageId = undefined;
    },
    get: (id) => windows.get(id),
    chatWindows: () => [...windows.values()].filter((window) => window.kind === "chat"),
    claimPersona(id, persona) {
      const window = getOrThrow(id);
      const holder = findUser(persona, id);
      if (holder) return { ok: false, holder };
      window.persona = persona;
      if (reservations.get(id) === persona) reservations.delete(id);
      return { ok: true };
    },
    releasePersona(id) {
      const window = windows.get(id);
      if (window) delete window.persona;
    },
    reservePersona(id, persona) {
      const window = getOrThrow(id);
      const holder = findUser(persona, id);
      if (holder) return { ok: false, holder };
      if (window.persona === persona) reservations.delete(id);
      else reservations.set(id, persona);
      return { ok: true };
    },
    releaseReservation(id) {
      reservations.delete(id);
    },
    holderOfPersona: (persona) => findUser(persona),
    holderOfSession: (sessionId) => find((window) => window.sessionId === sessionId),
    setSession(id, sessionId) {
      getOrThrow(id).sessionId = sessionId;
    },
    focusIfOpen(target, exceptId) {
      const found =
        (target.sessionId !== undefined
          ? find((window) => window.sessionId === target.sessionId, exceptId)
          : undefined) ??
        (target.persona !== undefined ? findUser(target.persona, exceptId) : undefined);
      if (!found) return false;
      found.focus();
      return true;
    },
    manageWindowId: () => manageId,
    setManageWindow(id) {
      manageId = id;
    },
  };
}
