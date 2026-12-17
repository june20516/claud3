export interface SlashCommand {
  name: string;
  description: string;
}

/** 자동 완성에 보이는 명령. 설명은 터미널 도움말과 같은 뜻의 한 줄이다. */
export const SLASH_COMMANDS: SlashCommand[] = [
  { name: "cost", description: "이번 세션 비용, 전체 누적 비용, 남은 크레딧 추정" },
  { name: "model", description: "현재 모델과 쓸 수 있는 모델 목록, 모델 바꾸기" },
  { name: "mode", description: "현재 권한 모드와 선택지, 권한 모드 바꾸기" },
  { name: "clear", description: "새 대화 시작" },
  { name: "compact", description: "대화를 요약해 압축" },
  { name: "resume", description: "이 프로젝트의 세션 목록에서 골라 이동" },
  { name: "help", description: "도움말" },
  { name: "persona-create", description: "인격 만들기" },
  { name: "condition", description: "오늘 인격 컨디션" },
  { name: "condition-create", description: "인격 컨디션 시트 만들기" },
  { name: "relationship", description: "인격과의 관계 수치·단계" },
  { name: "growth", description: "인격이 자라 온 기록" },
  { name: "import", description: "다른 도구의 설정·대화 가져오기" },
  { name: "permissions", description: "지금 적용되는 권한 규칙 보기·지우기" },
  { name: "trust", description: "이 프로젝트의 설정 읽기 여부 보기·바꾸기" },
];

/** 입력이 "/이름 일부"(공백 없음)일 때만 이름이 그것으로 시작하는 명령을 돌려준다. */
export function slashSuggestions(text: string, commands: SlashCommand[]): SlashCommand[] {
  if (!/^\/[^\s]*$/.test(text)) return [];
  const prefix = text.slice(1).toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(prefix));
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|heic)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.test(path);
}
