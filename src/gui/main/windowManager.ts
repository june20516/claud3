// 창 관리자: 열린 창을 기억하고, 같은 인격은 한 창에서만 쓰게 잠근다. Electron을 모른다.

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
  /** 창의 persona가 있으면 그 인격도 잡는다. 이미 다른 창이 잡았으면 던진다 */
  add(window: ManagedWindow): void;
  remove(id: number): void;
  get(id: number): ManagedWindow | undefined;
  chatWindows(): ManagedWindow[];
  /** 인격을 잡는다. 다른 창이 잡고 있으면 그 창을 돌려주고 잡지 않는다 */
  claimPersona(id: number, persona: string): ClaimResult;
  /** 창은 두고 잡은 인격만 놓는다(인격을 열지 못한 창, spec 12절). 없는 창이면 무시한다 */
  releasePersona(id: number): void;
  holderOfPersona(persona: string): ManagedWindow | undefined;
  holderOfSession(sessionId: string): ManagedWindow | undefined;
  setSession(id: number, sessionId: string | undefined): void;
  /** 이미 열린 창이 있으면 focus()하고 true */
  focusIfOpen(target: { persona?: string; sessionId?: string }, exceptId?: number): boolean;
}

export function createWindowManager(): WindowManager {
  const windows = new Map<number, ManagedWindow>();

  const find = (
    match: (window: ManagedWindow) => boolean,
    exceptId?: number,
  ): ManagedWindow | undefined =>
    [...windows.values()].find((window) => window.id !== exceptId && match(window));

  const getOrThrow = (id: number): ManagedWindow => {
    const window = windows.get(id);
    if (!window) throw new Error(`알 수 없는 창입니다: ${id}`);
    return window;
  };

  return {
    add(window) {
      if (windows.has(window.id)) throw new Error(`이미 등록된 창입니다: ${window.id}`);
      if (window.persona !== undefined) {
        const holder = find((other) => other.persona === window.persona);
        if (holder) throw new Error(`인격 ${window.persona}은(는) 다른 창이 쓰고 있습니다`);
      }
      windows.set(window.id, window);
    },
    remove(id) {
      windows.delete(id);
    },
    get: (id) => windows.get(id),
    chatWindows: () => [...windows.values()].filter((window) => window.kind === "chat"),
    claimPersona(id, persona) {
      const window = getOrThrow(id);
      const holder = find((other) => other.persona === persona, id);
      if (holder) return { ok: false, holder };
      window.persona = persona;
      return { ok: true };
    },
    releasePersona(id) {
      const window = windows.get(id);
      if (window) delete window.persona;
    },
    holderOfPersona: (persona) => find((window) => window.persona === persona),
    holderOfSession: (sessionId) => find((window) => window.sessionId === sessionId),
    setSession(id, sessionId) {
      getOrThrow(id).sessionId = sessionId;
    },
    focusIfOpen(target, exceptId) {
      const found =
        (target.sessionId !== undefined
          ? find((window) => window.sessionId === target.sessionId, exceptId)
          : undefined) ??
        (target.persona !== undefined
          ? find((window) => window.persona === target.persona, exceptId)
          : undefined);
      if (!found) return false;
      found.focus();
      return true;
    },
  };
}
