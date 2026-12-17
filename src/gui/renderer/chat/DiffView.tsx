import type { EditDiff } from "../../../diffModel.js";

const MARKS = { add: "+", remove: "−", context: " " } as const;

/** Edit·Write의 줄 차이. 줄 번호와 +/− 표시, 종류별 클래스. 경로는 data-path로 넘겨 CSS 머리 줄이 보인다 */
export function DiffView({ diff }: { diff: EditDiff }) {
  return (
    <div className="diff-view" data-path={diff.path}>
      {diff.lines.map((line, index) => (
        <div key={index} className={`diff-line ${line.kind}`}>
          <span className="diff-no">{line.oldNo ?? ""}</span>
          <span className="diff-no">{line.newNo ?? ""}</span>
          <span className="diff-mark">{MARKS[line.kind]}</span>
          <span className="diff-text">{line.text}</span>
        </div>
      ))}
    </div>
  );
}
