import { Markdown } from "../markdown/Markdown.js";
import { t } from "../messages.js";
import type { SidePanelState } from "./state.js";

/** 계획 탭: 이 세션의 마지막 계획 전문. 승인 버튼은 카드에만 있다 */
export function PlanTab({ state }: { state: SidePanelState }) {
  if (state.plan === undefined || state.plan === "") return <p className="side-empty">{t("sideEmpty")}</p>;
  return <div className="side-plan"><Markdown text={state.plan} /></div>;
}
