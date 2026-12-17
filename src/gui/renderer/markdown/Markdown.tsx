import { isValidElement, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { t } from "../messages.js";
import { closeOpenMarkdown } from "./closeOpen.js";

/** 문단 전체가 괄호 한 줄이면 행동 줄 */
const ACTION_LINE_PATTERN = /^\s*\((.+)\)\s*$/;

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

function CodeBlock({ children }: ComponentPropsWithoutRef<"pre">) {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(textOf(children)).then(() => setCopied(true));
  };
  return (
    <pre>
      <button type="button" className="code-copy" onClick={copy}>
        {copied ? t("copiedCode") : t("copyCode")}
      </button>
      {children}
    </pre>
  );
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
          p: ({ node: _node, children, ...props }) =>
            ACTION_LINE_PATTERN.test(textOf(children)) ? (
              <p {...props}>
                <span className="action-line" style={personaColor === undefined ? undefined : { color: personaColor }}>
                  {children}
                </span>
              </p>
            ) : (
              <p {...props}>{children}</p>
            ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
