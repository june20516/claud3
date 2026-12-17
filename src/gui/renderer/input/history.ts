/** 입력 기록 이동. entries는 터미널과 같이 최근 것부터(entries[0]이 가장 최근) 순서다. */
export function historyNavigator(entries: string[]): {
  up(current: string): string | undefined;
  down(current: string): string | undefined;
  reset(): void;
} {
  // -1은 "기록을 보는 중이 아님"(쓰던 글)을 뜻한다
  let index = -1;
  let draft = "";
  return {
    up(current) {
      if (index + 1 >= entries.length) return undefined;
      if (index === -1) draft = current;
      index += 1;
      return entries[index];
    },
    down() {
      if (index === -1) return undefined;
      index -= 1;
      return index === -1 ? draft : entries[index];
    },
    reset() {
      index = -1;
      draft = "";
    },
  };
}
