/** 하네스가 사용자에게 묻는 권한·질문 계약. SDK를 import하지 않는다. */

export interface PermissionRequest {
  toolName: string;
  summary: string;
  /** 도구 입력 전문(권한 카드의 "자세히"용). 계획 승인 요청에는 없다 */
  input?: Record<string, unknown>;
  /** 규칙·훅이 확인을 요청해 묻는 경우 그 이유 한 줄. 일반 카드와 계획 승인 요청에는 없다 */
  askReason?: string;
  /** SDK가 이 권한 요청을 취소하면 abort된다. */
  signal?: AbortSignal;
  /** ExitPlanMode(계획 승인) 요청일 때만 설정된다. 필드가 없어도 빈 객체로 계획 질문임을 알린다. */
  plan?: { text?: string; filePath?: string };
  /** "항상 허용"으로 저장할 규칙의 문구. 없으면 화면은 "항상 허용"을 보이지 않는다 */
  alwaysAllow?: { label: string };
}

/** allowAcceptEdits는 계획 승인에서만 의미가 있다(승인하고 편집 자동 허용 모드로 전환). */
export type PermissionDecision = "allow" | "deny" | "always" | "allowAcceptEdits";

export type PermissionPrompter = (request: PermissionRequest) => Promise<PermissionDecision>;

/** AskUserQuestion 도구의 질문 하나. 선택지 외에 직접 쓴 답도 받는다. */
export interface UserQuestion {
  question: string;
  /** 짧은 꼬리표(최대 12자). */
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export interface UserQuestionRequest {
  questions: UserQuestion[];
  /** SDK가 이 질문을 취소하면 abort된다. */
  signal?: AbortSignal;
}

/** 질문 문장 → 답. 답은 고른 label(여러 개면 ", "로 이음)이거나 직접 쓴 글이다. */
export type UserQuestionAnswers = Record<string, string>;

/** 사용자가 답하지 않고 취소하면 undefined. */
export type UserQuestionPrompter = (request: UserQuestionRequest) => Promise<UserQuestionAnswers | undefined>;
