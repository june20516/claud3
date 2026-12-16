/** 알림 종류. warning은 경고(Ink 오류 줄), info는 일반 안내(Ink 일반 줄) */
export type NoticeKind = "warning" | "info";

/** 화면 밖(main)에서 화면에 한 줄 알림을 보내는 통로. 구독이 없을 때 낸 알림은 모아 둔다. */
export interface NoticeSource {
  /** 모아 둔 알림을 바로 넘기고, 이후 알림도 넘긴다. 돌려준 함수로 구독을 끊는다. */
  subscribe(listener: (text: string, kind: NoticeKind) => void): () => void;
}

export interface NoticeChannel extends NoticeSource {
  /** 종류를 주지 않으면 경고다. */
  publish(text: string, kind?: NoticeKind): void;
  /** 아무 화면도 받지 못한 알림의 글을 꺼낸다(화면이 닫힌 뒤 터미널에 출력할 때). */
  drain(): string[];
}

interface Notice {
  text: string;
  kind: NoticeKind;
}

export function createNoticeChannel(): NoticeChannel {
  let listener: ((text: string, kind: NoticeKind) => void) | undefined;
  let pending: Notice[] = [];
  const take = (): Notice[] => {
    const taken = pending;
    pending = [];
    return taken;
  };
  return {
    publish(text, kind = "warning") {
      if (listener === undefined) pending.push({ text, kind });
      else listener(text, kind);
    },
    subscribe(next) {
      listener = next;
      for (const notice of take()) next(notice.text, notice.kind);
      return () => {
        if (listener === next) listener = undefined;
      };
    },
    drain: () => take().map((notice) => notice.text),
  };
}
