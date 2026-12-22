import { useEffect, useRef, useState } from "react";

import type { ModelPrice } from "../../../harness/pricing.js";
import { MODEL_NAME_PATTERN, type AppApi, type ManageState, type SettingsResult } from "../../shared/ipc.js";
import { isComposing } from "../sheets/keys.js";
import { t, type MessageKey } from "../messages.js";
import { ConfirmSheet } from "./ConfirmSheet.js";

type PriceField = keyof ModelPrice;
type PriceRow = ManageState["prices"][number];

/** 표의 칸 순서(시안): 입력·출력·캐시 쓰기·캐시 읽기 */
const FIELDS: readonly { field: PriceField; label: MessageKey }[] = [
  { field: "input", label: "priceInput" },
  { field: "output", label: "priceOutput" },
  { field: "cacheWrite", label: "priceCacheWrite" },
  { field: "cacheRead", label: "priceCacheRead" },
];

const PRICE_MAX = 1000;
/** 십진수(지수 표기 포함). 16진수·쉼표 등은 받지 않는다 */
const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export type ParsedPrice = { kind: "empty" } | { kind: "invalid" } | { kind: "ok"; value: number };

/** 가격 칸 글을 읽는다: 앞뒤 공백은 자르고, 빈 글은 empty, 0~1000 유한수만 받고 -0은 0 */
export function parsePrice(text: string): ParsedPrice {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  if (!NUMBER_PATTERN.test(trimmed)) return { kind: "invalid" };
  const value = Number(trimmed) + 0;
  if (!Number.isFinite(value) || value < 0 || value > PRICE_MAX) return { kind: "invalid" };
  return { kind: "ok", value };
}

/** 소수 둘째 자리까지는 두 자리로(4 → "4.00"), 더 긴 것은 그대로(0.125) */
export function formatPrice(value: number): string {
  const decimals = String(value).split(".")[1]?.length ?? 0;
  return decimals <= 2 ? value.toFixed(2) : String(value);
}

interface PriceCellProps {
  label: string;
  value: number;
  changed: boolean;
  /** 저장했으면 true */
  onCommit(value: number): Promise<boolean>;
}

/** 단가 칸 하나: 포커스를 떠나거나 Enter면 저장. 빈 글은 원래 값으로, 틀린 값은 칸 아래 오류 */
function PriceCell({ label, value, changed, onCommit }: PriceCellProps) {
  const [text, setText] = useState(formatPrice(value));
  const [invalid, setInvalid] = useState(false);
  /** 마지막으로 보낸 값(Enter 뒤 blur가 다시 보내지 않게) */
  const sent = useRef(value);

  useEffect(() => {
    sent.current = value;
    setText(formatPrice(value));
    setInvalid(false);
  }, [value]);

  const revert = (): void => {
    sent.current = value;
    setText(formatPrice(value));
  };

  const commit = async (): Promise<void> => {
    const parsed = parsePrice(text);
    if (parsed.kind === "empty") {
      setInvalid(false);
      revert();
      return;
    }
    if (parsed.kind === "invalid") {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText(formatPrice(parsed.value));
    if (parsed.value === sent.current) return;
    sent.current = parsed.value;
    if (!(await onCommit(parsed.value))) revert();
  };

  return (
    <>
      <input type="text" inputMode="decimal" aria-label={label} aria-invalid={invalid} value={text}
        className={`manage-price-input${changed ? " changed" : ""}`}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => { if (!isComposing(event) && event.key === "Enter") void commit(); }} />
      {invalid && <div className="manage-error" role="status">{t("priceInvalid")}</div>}
    </>
  );
}

interface DraftRow {
  name: string;
  cells: Record<PriceField, string>;
}

const EMPTY_DRAFT: DraftRow = { name: "", cells: { input: "", output: "", cacheWrite: "", cacheRead: "" } };

function resultError(result: SettingsResult): MessageKey | undefined {
  if (result.ok) return undefined;
  return result.reason === "configBroken" ? "configBroken" : "settingsInvalid";
}

/** 비용 › 가격표(spec 5.3). 칸을 고치면 그 모델 네 칸 전체를 저장한다 */
export function PriceTable({ api, prices }: { api: AppApi; prices: PriceRow[] }) {
  const [error, setError] = useState<MessageKey | undefined>(undefined);
  const [draft, setDraft] = useState<DraftRow | undefined>(undefined);
  const [draftError, setDraftError] = useState<MessageKey | undefined>(undefined);
  const [confirmingReset, setConfirmingReset] = useState(false);
  /**
   * 모델별 마지막으로 보낸 가격. main이 새 상태를 보내기 전에 같은 줄의 다른 칸을 고쳐도
   * 앞의 변경을 옛 값으로 덮지 않게 이것을 바탕으로 합친다. 새 가격표가 오면 비운다
   */
  const pending = useRef<Record<string, ModelPrice>>({});
  useEffect(() => { pending.current = {}; }, [prices]);

  const saveField = async (row: PriceRow, field: PriceField, value: number): Promise<boolean> => {
    const price = { ...(pending.current[row.model] ?? row.price), [field]: value };
    pending.current[row.model] = price;
    const saved = await save(row.model, price);
    if (!saved && pending.current[row.model] === price) delete pending.current[row.model];
    return saved;
  };

  const save = async (model: string, price: ModelPrice | null): Promise<boolean> => {
    let next: MessageKey | undefined;
    try {
      next = resultError(await api.setPrice(model, price));
    } catch {
      next = "manageFailed";
    }
    setError(next);
    return next === undefined;
  };

  const reset = async (): Promise<void> => {
    setConfirmingReset(false);
    try {
      setError(resultError(await api.resetPrices()));
    } catch {
      setError("manageFailed");
    }
  };

  const addDraft = async (): Promise<void> => {
    if (draft === undefined) return;
    const name = draft.name.trim();
    if (!MODEL_NAME_PATTERN.test(name)) return setDraftError("priceModelInvalid");
    if (prices.some((row) => row.model === name)) return setDraftError("priceModelExists");
    const values = FIELDS.map(({ field }) => [field, parsePrice(draft.cells[field])] as const);
    if (values.some(([, parsed]) => parsed.kind !== "ok")) return setDraftError("priceInvalid");
    const price = Object.fromEntries(
      values.map(([field, parsed]) => [field, parsed.kind === "ok" ? parsed.value : 0]),
    ) as Record<PriceField, number>;
    setDraftError(undefined);
    if (await save(name, price)) setDraft(undefined);
  };

  const action = (row: PriceRow) => {
    const defaults = row.defaultPrice;
    if (defaults === undefined) {
      return <button type="button" className="manage-small" onClick={() => void save(row.model, null)}>{t("priceRemove")}</button>;
    }
    if (row.isDefault) return <span className="manage-muted">{t("priceDefault")}</span>;
    const differing = FIELDS.filter(({ field }) => row.price[field] !== defaults[field]);
    const value = differing.map(({ field }) => formatPrice(defaults[field])).join(" / ");
    return (
      <button type="button" className="manage-small" onClick={() => void save(row.model, null)}>
        {value === "" ? t("priceDefault") : t("priceDefaultValue", { value })}
      </button>
    );
  };

  return (
    <section className="manage-card">
      <div className="manage-row">
        <div className="manage-row-text">
          <div className="manage-row-title">
            {t("priceTitle")} <span className="manage-optional">{t("priceUnit")}</span>
          </div>
          <div className="manage-row-desc">{t("priceDesc")}</div>
        </div>
        <button type="button" disabled={draft !== undefined} onClick={() => setDraft(EMPTY_DRAFT)}>{t("priceAddModel")}</button>
        <button type="button" onClick={() => setConfirmingReset(true)}>{t("resetToDefault")}</button>
      </div>
      <div className="manage-table-wrap">
        <table className="manage-price-table">
          <thead>
            <tr>
              <th className="model">{t("priceModel")}</th>
              {FIELDS.map(({ field, label }) => <th key={field}>{t(label)}</th>)}
              <th><span className="visually-hidden">{t("priceActions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {prices.map((row) => {
              const defaults = row.defaultPrice;
              const changedRow = !row.isDefault && defaults !== undefined;
              return (
                <tr key={row.model} className={changedRow ? "changed" : undefined}>
                  <td className="model">{row.model}</td>
                  {FIELDS.map(({ field, label }) => (
                    <td key={field}>
                      <PriceCell label={t("priceCellLabel", { model: row.model, field: t(label) })}
                        value={row.price[field]}
                        changed={defaults !== undefined && row.price[field] !== defaults[field]}
                        onCommit={(value) => saveField(row, field, value)} />
                    </td>
                  ))}
                  <td className="action">{action(row)}</td>
                </tr>
              );
            })}
            {draft !== undefined && (
              <tr className="draft">
                <td className="model">
                  <input type="text" aria-label={t("priceModelName")} placeholder={t("priceModelName")} value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                </td>
                {FIELDS.map(({ field, label }) => (
                  <td key={field}>
                    <input type="text" inputMode="decimal" className="manage-price-input" aria-label={t(label)}
                      value={draft.cells[field]}
                      onChange={(event) => setDraft({ ...draft, cells: { ...draft.cells, [field]: event.target.value } })}
                      onKeyDown={(event) => { if (!isComposing(event) && event.key === "Enter") void addDraft(); }} />
                  </td>
                ))}
                <td className="action">
                  <button type="button" className="manage-small" onClick={() => { setDraft(undefined); setDraftError(undefined); }}>
                    {t("manageCancel")}
                  </button>
                  <button type="button" className="manage-small primary" onClick={() => void addDraft()}>{t("manageSave")}</button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {draftError !== undefined && <p className="manage-error manage-pad" role="status">{t(draftError)}</p>}
      {error !== undefined && <p className="manage-error manage-pad" role="status">{t(error)}</p>}
      <div className="manage-card-foot">{t("priceFootnote")}</div>
      {confirmingReset && (
        <ConfirmSheet text={t("priceResetConfirm")} confirmLabel={t("resetToDefault")}
          onConfirm={() => void reset()} onCancel={() => setConfirmingReset(false)} />
      )}
    </section>
  );
}
