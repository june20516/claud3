import { t } from "../messages.js";

/** 아직 만들지 않은 항목(인격·하네스): 제목과 "준비 중"만 */
export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className="manage-page">
      <header className="manage-page-head">
        <h1>{title}</h1>
      </header>
      <p className="manage-placeholder">{t("placeholder")}</p>
    </div>
  );
}
