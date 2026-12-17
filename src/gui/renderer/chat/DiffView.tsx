import type { EditDiff } from "../../../diffModel.js";

const MARKS = { add: "+", remove: "−", context: " " } as const;

/** Edit·Write의 줄 차이. 줄 번호와 +/− 표시, 종류별 클래스 */
export function DiffView({ diff }: { diff: EditDiff }) {
  return (
    <div className="diff-view">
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
