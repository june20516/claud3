// 관리 창의 저장 안 한 편집 지키기(spec 3c-2a): 창 닫기·앱 종료를 막고 화면에 묻는다. Electron을 모른다.

export interface ManageCloseGuardDeps {
  /** 화면에 `manage:closeRequested`를 보낸다 */
  requestClose(): void;
  /** 관리 창을 닫는다(이때는 막지 않는다) */
  closeWindow(): void;
  /** 앱 종료를 다시 시작한다 */
  quit(): void;
}

export interface ManageCloseGuard {
  /** 화면이 알린 저장 안 한 편집 여부 */
  setDirty(dirty: boolean): void;
  /** 창 닫기 시도. 막았으면 true */
  onClose(): boolean;
  /** 앱 종료 시도. 막았으면 true */
  onQuit(): boolean;
  /** 화면이 응답할 수 없게 됐다(다시 불러오기·멈춤·창 닫힘): 더는 막지 않는다 */
  reset(): void;
  /** 화면이 저장·버리기를 마치고 닫기를 청했다. 종료를 막았던 것이면 종료를 이어 간다 */
  closeManage(): void;
}

export function createManageCloseGuard(deps: ManageCloseGuardDeps): ManageCloseGuard {
  let dirty = false;
  /** 마지막으로 막은 것이 앱 종료였는지. 막을 때마다 다시 정해 취소된 종료가 나중 닫기에 남지 않게 한다 */
  let quitPending = false;

  const block = (quit: boolean): boolean => {
    if (!dirty) return false;
    quitPending = quit;
    deps.requestClose();
    return true;
  };

  return {
    setDirty(next) {
      dirty = next;
    },
    onClose: () => block(false),
    onQuit: () => block(true),
    reset() {
      dirty = false;
      quitPending = false;
    },
    closeManage() {
      const quit = quitPending;
      dirty = false;
      quitPending = false;
      deps.closeWindow();
      if (quit) deps.quit();
    },
  };
}
