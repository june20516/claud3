// 관리 창의 저장 안 한 편집 지키기(spec 3c-2a): 창 닫기·앱 종료를 막고 화면에 묻는다. Electron을 모른다.

export interface ManageCloseGuardDeps {
  /** 화면에 `manage:closeRequested`를 보낸다 */
  requestClose(): void;
  /** 관리 창을 닫는다(이때는 막지 않는다) */
  closeWindow(): void;
  /** 앱 종료를 다시 시작한다 */
  quit(): void;
  /** 지금 시각(ms). 시험은 주입한다 */
  now?(): number;
  /** 막은 뒤 화면 답을 기다리는 시간. 넘으면 다음 닫기는 막지 않는다(화면이 멈췄는데 `unresponsive`가 아직 안 온 경우) */
  answerTimeoutMs?: number;
}

/** 화면 답을 기다리는 기본 시간 */
export const MANAGE_ANSWER_TIMEOUT_MS = 3000;

export interface ManageCloseGuard {
  /** 화면이 알린 저장 안 한 편집 여부. 닫기 요청에 대한 화면의 답으로도 쓴다 */
  setDirty(dirty: boolean): void;
  /** 화면이 멈췄다(`unresponsive`)·되살아났다(`responsive`). 멈춘 동안은 막지 않되 편집 표시는 지우지 않는다 */
  setUnresponsive(unresponsive: boolean): void;
  /** 창 닫기 시도. 막았으면 true */
  onClose(): boolean;
  /** 앱 종료 시도. 막았으면 true */
  onQuit(): boolean;
  /** 화면의 편집이 사라졌다(다시 불러오기·화면 프로세스 종료·창 닫힘): 더는 막지 않는다 */
  reset(): void;
  /** 화면이 저장·버리기를 마치고 닫기를 청했다. 종료를 막았던 것이면 종료를 이어 간다 */
  closeManage(): void;
}

export function createManageCloseGuard(deps: ManageCloseGuardDeps): ManageCloseGuard {
  const now = deps.now ?? (() => Date.now());
  const timeoutMs = deps.answerTimeoutMs ?? MANAGE_ANSWER_TIMEOUT_MS;
  let dirty = false;
  let unresponsive = false;
  /** 마지막으로 막은 것이 앱 종료였는지. 막을 때마다 다시 정해 취소된 종료가 나중 닫기에 남지 않게 한다 */
  let quitPending = false;
  /** 막고 화면 답을 기다리기 시작한 시각. 화면이 답하면(setDirty·closeManage) 지운다 */
  let awaitingSince: number | undefined;

  const block = (quit: boolean): boolean => {
    if (!dirty || unresponsive) return false;
    // 화면이 묻는 시트를 띄우지 못한 채 시간이 지났으면 붙잡지 않는다
    if (awaitingSince !== undefined && now() - awaitingSince >= timeoutMs) {
      awaitingSince = undefined;
      return false;
    }
    quitPending = quit;
    awaitingSince ??= now();
    deps.requestClose();
    return true;
  };

  return {
    setDirty(next) {
      dirty = next;
      awaitingSince = undefined;
    },
    setUnresponsive(next) {
      unresponsive = next;
      awaitingSince = undefined;
    },
    onClose: () => block(false),
    onQuit: () => block(true),
    reset() {
      dirty = false;
      unresponsive = false;
      quitPending = false;
      awaitingSince = undefined;
    },
    closeManage() {
      const quit = quitPending;
      dirty = false;
      quitPending = false;
      awaitingSince = undefined;
      deps.closeWindow();
      if (quit) deps.quit();
    },
  };
}
