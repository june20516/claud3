import { useEffect, useRef, useState } from "react";
import type { UserQuestionAnswers } from "../../../harness/prompts.js";
import type { QuestionCardRequest } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { focusUnlessTyping, isComposing } from "../sheets/keys.js";

/** 복수 선택한 label을 잇는 구분자(`src/userQuestions.ts`의 joinLabels와 같다. 시험이 비교) */
const LABEL_SEPARATOR = ", ";

export interface QuestionCardProps {
  request: QuestionCardRequest;
  position: { index: number; total: number };
  variant: "card" | "sheet";
  onAnswer(answers: UserQuestionAnswers | undefined): void;
  /** 입력창에서 보낸 직접 쓴 답 */
  typedAnswer?: string;
}

export function QuestionCard({ request, position, variant, onAnswer, typedAnswer }: QuestionCardProps) {
  const { questions } = request;
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<UserQuestionAnswers>({});
  const [checked, setChecked] = useState<number[]>([]);
  /** 시트 모양의 카드 안 입력칸(입력창이 잠긴 시작 질문용) */
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const current = questions[step];

  useEffect(() => { focusUnlessTyping(ref.current); }, [step]);

  const record = (answer: string): void => {
    if (current === undefined) return;
    const next = { ...answers, [current.question]: answer };
    setChecked([]);
    if (step + 1 >= questions.length) {
      onAnswer(next);
      return;
    }
    setAnswers(next);
    setStep(step + 1);
  };

  // 입력창에서 온 직접 쓴 답은 지금 질문의 답이 된다
  const lastTyped = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (typedAnswer === undefined) {
      lastTyped.current = undefined;
      return;
    }
    if (typedAnswer === lastTyped.current) return;
    lastTyped.current = typedAnswer;
    record(typedAnswer);
  });

  const confirm = (): void => {
    if (current === undefined || checked.length === 0) return;
    const labels = [...checked].sort((a, b) => a - b).map((i) => current.options[i]?.label ?? "");
    record(labels.join(LABEL_SEPARATOR));
  };

  const pick = (index: number): void => {
    const option = current?.options[index];
    if (current === undefined || option === undefined) return;
    if (current.multiSelect) {
      setChecked((list) => (list.includes(index) ? list.filter((i) => i !== index) : [...list, index]));
    } else {
      record(option.label);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    // 한글 조합을 끝내는 Esc는 카드를 닫지 않는다
    if (isComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onAnswer(undefined);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // 입력칸에 쓰는 숫자는 선택지 키가 아니다
    if (event.target instanceof HTMLInputElement) return;
    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault();
      pick(Number(event.key) - 1);
    }
  };

  const onDraftKeyDown = (event: React.KeyboardEvent): void => {
    if (isComposing(event) || event.key !== "Enter") return;
    event.preventDefault();
    if (draft.trim() === "") return;
    record(draft);
    setDraft("");
  };

  if (current === undefined) return null;
  return (
    <div ref={ref} tabIndex={-1} data-testid="card" className={`card question-card ${variant}`} onKeyDown={onKeyDown}>
      {position.total > 1 && <div className="card-queue">{t("cardQueue", { index: position.index + 1, total: position.total })}</div>}
      <div className="card-progress">{step + 1}/{questions.length}</div>
      {current.header !== "" && <div className="card-tag">{current.header}</div>}
      <div className="card-title">{current.question}</div>
      <ul className="card-options">
        {current.options.map((option, index) => (
          <li key={index}>
            <button type="button" className={checked.includes(index) ? "selected" : ""} onClick={() => pick(index)}>
              <span className="card-key">{index + 1}</span>
              <span className="card-label">{option.label}</span>
              {option.description !== "" && <span className="card-desc">{option.description}</span>}
            </button>
          </li>
        ))}
      </ul>
      {variant === "sheet" && (
        <input type="text" className="card-input" placeholder={t("questionTypeAnswer")} value={draft}
          onChange={(event) => setDraft(event.target.value)} onKeyDown={onDraftKeyDown} />
      )}
      <div className="card-actions">
        {step > 0 && <button type="button" onClick={() => { setChecked([]); setStep(step - 1); }}>{t("cardBack")}</button>}
        {current.multiSelect && <button type="button" className="primary" disabled={checked.length === 0} onClick={confirm}>{t("cardConfirm")}</button>}
      </div>
    </div>
  );
}
