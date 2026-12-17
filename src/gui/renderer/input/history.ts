/** 입력 기록 이동. entries는 오래된 것부터 최근 것 순서다. */
export function historyNavigator(entries: string[]): {
  up(current: string): string | undefined;
  down(current: string): string | undefined;
  reset(): void;
} {
  // entries.length는 "기록을 보는 중이 아님"(쓰던 글)을 뜻한다
  let index = entries.length;
  let draft = "";
  return {
    up(current) {
      if (index === 0) return undefined;
      if (index === entries.length) draft = current;
      index -= 1;
      return entries[index];
    },
    down() {
      if (index >= entries.length) return undefined;
      index += 1;
      return index === entries.length ? draft : entries[index];
    },
    reset() {
      index = entries.length;
      draft = "";
    },
  };
}
