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
  inputPlaceholder: "메시지를 입력하세요",
  send: "보내기",
  stop: "중단",
  queuedLabel: "대기 중",
  cancelQueued: "대기 취소",
  removeFile: "첨부 빼기",
  needMessage: "메시지를 함께 써 주세요",
  imageNotYet: "이미지 첨부는 아직 지원하지 않아요",
  answerToQuestion: "질문에 대한 답으로 보내집니다",
  answerToPermission: "거절하고 지시로 보내집니다",
  cardQueue: "요청 {index}/{total}",
  cardBack: "뒤로",
  cardConfirm: "확인",
  permTitle: "{tool}({summary}) 허용할까요?",
  permAllow: "이번만 허용",
  permAlways: "항상 허용",
  permDeny: "거절",
  permDetail: "자세히",
  planTitle: "계획을 승인할까요?",
  planApprove: "승인",
  planApproveEdits: "승인하고 편집 자동 허용",
  planKeep: "계속 계획",
  planExpand: "펼치기",
  planCollapse: "접기",
  voiceNotReady: "음성은 준비 중이에요",
  panelResize: "패널 폭 조절",
  costTitle: "이 대화 {session} · 누적 {total}",
  modelNone: "모델 선택",
  modelLoading: "불러오는 중",
  modeLabel: "권한 모드",
  answerToPlan: "거절하고 계획 수정 요청으로 보내집니다",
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
