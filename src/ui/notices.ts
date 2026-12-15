/** 화면 밖(main)에서 화면에 한 줄 알림을 보내는 통로. 구독이 없을 때 낸 알림은 모아 둔다. */
export interface NoticeSource {
  /** 모아 둔 알림을 바로 넘기고, 이후 알림도 넘긴다. 돌려준 함수로 구독을 끊는다. */
  subscribe(listener: (text: string) => void): () => void;
}

export interface NoticeChannel extends NoticeSource {
  publish(text: string): void;
  /** 아무 화면도 받지 못한 알림을 꺼낸다(화면이 닫힌 뒤 터미널에 출력할 때). */
  drain(): string[];
}

export function createNoticeChannel(): NoticeChannel {
  let listener: ((text: string) => void) | undefined;
  let pending: string[] = [];
  const drain = (): string[] => {
    const taken = pending;
    pending = [];
    return taken;
  };
  return {
    publish(text) {
      if (listener === undefined) pending.push(text);
      else listener(text);
    },
    subscribe(next) {
      listener = next;
      for (const text of drain()) next(text);
      return () => {
        if (listener === next) listener = undefined;
      };
    },
    drain,
  };
}
