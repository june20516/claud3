// 호스트 시작 뒤처리. Electron을 모르는 모듈이라 따로 시험한다.

export interface HostStartParams {
  /** host.start()를 부른다 */
  start(): Promise<void>;
  /** 시작이 끝났을 때 그 호스트가 아직 창의 현재 호스트인지(같은 창에서 인격을 바꿨으면 거짓) */
  isCurrent(): boolean;
  /** 인격을 열지 못했는지(start가 끝난 뒤에 읽는다) */
  openFailed(): boolean;
  releasePersona(): void;
  sync(): void;
  notifyError(error: unknown): void;
}

/**
 * 시작하고, 인격을 열지 못했거나 시작이 던지면 인격 잠금을 놓는다(spec 12절). 다른 창이 그 인격을 열 수 있다.
 * 그사이 같은 창에서 인격을 바꿨으면 새 호스트의 잠금이므로 둔다. 대화를 열었으면 true
 */
export async function runHostStart(params: HostStartParams): Promise<boolean> {
  let failed = false;
  try {
    await params.start();
  } catch (error) {
    failed = true;
    params.notifyError(error);
  } finally {
    try {
      failed ||= params.openFailed();
      if (failed && params.isCurrent()) params.releasePersona();
    } catch (error) {
      // 잠금을 못 풀어도 세션 맞추기는 한다
      params.notifyError(error);
    }
    try {
      params.sync();
    } catch (error) {
      // void로 부르는 쪽에서 처리되지 않은 reject가 되지 않게 알림으로 넘긴다
      params.notifyError(error);
    }
  }
  return !failed;
}
