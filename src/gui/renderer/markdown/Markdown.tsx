import { Children, Fragment, isValidElement, useEffect, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { t } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";
import { closeOpenMarkdown } from "./closeOpen.js";

/** 한 줄 전체가 괄호이면 행동 줄. `src/persona/tuning.ts`의 같은 이름 패턴과 같아야 한다(시험이 비교) */
export const ACTION_LINE_PATTERN = /^\s*\((.+)\)\s*$/;

export interface MarkdownProps {
  text: string;
  /** 받는 중이면 덜 쓰인 코드 블록·표를 먼저 정리한다 */
  streaming?: boolean;
  /** 행동 줄 `(…)`의 글자 색 */
  personaColor?: string;
}

/** React 노드에서 글만 모은다(코드 복사·행동 줄 판단용) */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** 복사 결과 표시를 되돌리기까지의 시간 */
const COPY_NOTICE_MS = 2000;

function CodeBlock({ children }: ComponentPropsWithoutRef<"pre">) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return undefined;
    const timer = setTimeout(() => setState("idle"), COPY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = (): void => {
    navigator.clipboard.writeText(textOf(children)).then(
      () => setState("copied"),
      () => setState("failed"),
    );
  };
  const label = state === "copied" ? t("copiedCode") : state === "failed" ? t("copyFailed") : t("copyCode");
  return (
    <pre>
      <button type="button" className="code-copy" onClick={copy}>
        {label}
      </button>
      {children}
    </pre>
  );
}

/** 문단의 글 자식을 줄로 나눠 행동 줄만 인격 색 기울임으로 감싼다(색은 --persona-color로 넘기고 CSS가 섞는다) */
function styleActionLines(children: ReactNode, personaColor: string | undefined): ReactNode {
  return Children.map(children, (child, index) => {
    if (typeof child !== "string" || !child.split("\n").some((line) => ACTION_LINE_PATTERN.test(line))) return child;
    const lines = child.split("\n");
    return (
      <Fragment key={index}>
        {lines.map((line, i) => {
          const isAction = ACTION_LINE_PATTERN.test(line);
          const prevAction = i > 0 && ACTION_LINE_PATTERN.test(lines[i - 1] ?? "");
          // 행동 줄은 블록이라 앞뒤 줄바꿈 글자는 필요 없다
          const separator = i > 0 && !isAction && !prevAction ? "\n" : "";
          return (
            <Fragment key={i}>
              {separator}
              {isAction ? (
                <span className="action-line" style={personaColor === undefined ? undefined : personaColorStyle(personaColor)}>
                  {line}
                </span>
              ) : (
                line
              )}
            </Fragment>
          );
        })}
      </Fragment>
    );
  });
}

export function Markdown({ text, streaming = false, personaColor }: MarkdownProps) {
  const source = streaming ? closeOpenMarkdown(text) : text;
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          // 링크는 새 창으로 열고, main이 외부 브라우저로 보낸다
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
          p: ({ node: _node, children, ...props }) => <p {...props}>{styleActionLines(children, personaColor)}</p>,
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
