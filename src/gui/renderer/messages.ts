/** 화면에 보이는 GUI 문구 모음(D14). 문구는 이 파일에만 둔다. */
export const M = {
  copyCode: "복사",
  copiedCode: "복사됨",
  copyFailed: "복사하지 못했어요",
  groupRead: "파일 {count}개 읽음",
  groupSearch: "검색 {count}번",
  toolOk: "완료",
  toolError: "실패",
  toolRunning: "실행 중",
  toolInput: "입력",
  toolResult: "결과",
  toolNoResult: "(결과 없음)",
  diffAdded: "+{added} −{removed}",
  monologueExpand: "전체 펼치기",
  monologueCollapse: "접기",
  turnFailed: "응답을 마치지 못했어요",
} as const;

/** 문구 키로 글을 찾고 `{이름}` 자리를 값으로 바꾼다. */
export function t(key: keyof typeof M, vars?: Record<string, string | number>): string {
  const template: string = M[key];
  if (vars === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name];
    return value === undefined ? whole : String(value);
  });
}
