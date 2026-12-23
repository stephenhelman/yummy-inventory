"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type { FormOptions } from "@/lib/admin/products";
import type { ProductFormState } from "@/lib/admin/form-state";
import { describeTarget } from "@/lib/admin/par";
import { CADENCES, ORDER_TYPES, parseDecimalText, type Issue, type IssueCode } from "@/lib/admin/product-rules";
import styles from "./form.module.css";

// The product fields, shared by Review mode and the product editor. It only shows and edits the fields:
// the screen around it (review bar, Save button) decides what to do with them.

interface Props {
  value: ProductFormState;
  onChange: (next: ProductFormState) => void;
  options: FormOptions;
  issues: Issue[];
  disabled?: boolean;
  /** Hide the Active switch (a new product is always active). */
  hideActive?: boolean;
}

export function ProductForm({ value, onChange, options, issues, disabled, hideActive }: Props) {
  const t = useTranslations("admin");
  const id = useId();
  const set = <K extends keyof ProductFormState>(key: K, v: ProductFormState[K]) => onChange({ ...value, [key]: v });

  const issueFor = (field: Issue["field"]): IssueCode[] => issues.filter((i) => i.field === field).map((i) => i.code);
  const Err = ({ field, params }: { field: Issue["field"]; params?: Record<string, string> }) => {
    const codes = issueFor(field);
    if (codes.length === 0) return null;
    return (
      <p className={styles.error} role="alert">
        {codes.map((c) => t(`issue.${c}`, params)).join(" ")}
      </p>
    );
  };
  const bad = (field: Issue["field"]) => (issueFor(field).length > 0 ? styles.inputBad : "");

  const orderUnitLabel = value.orderUnit.trim() || t("form.orderUnitFallback");
  const countUnitLabel = value.countUnit.trim() || t("form.countUnitFallback");
  const target = parseDecimalText(value.target);
  const pack = parseDecimalText(value.packSize);
  // The "= 48 bags" half only makes sense once staff's count unit is known.
  const line = value.countUnit.trim() === "" ? null : describeTarget({
    target,
    packSize: pack,
    orderUnit: value.orderUnit.trim() || null,
    countUnit: value.countUnit.trim() || null,
  });
  const sameUnitsWarning =
    value.orderUnit.trim() !== "" &&
    value.orderUnit.trim().toLowerCase() === value.countUnit.trim().toLowerCase() &&
    pack !== null &&
    !pack.eq(1);

  const supplierName = (sid: string) => options.suppliers.find((s) => s.id === sid)?.name ?? sid;
  const chosen = new Set([value.primarySupplierId, ...value.alternateSupplierIds].filter(Boolean));
  const addable = options.suppliers.filter((s) => !chosen.has(s.id));

  return (
    <div className={styles.form}>
      <fieldset className={styles.group} disabled={disabled}>
        <div className={styles.field}>
          <label htmlFor={`${id}-name`}>{t("form.name")}</label>
          <input id={`${id}-name`} className={`${styles.input} ${bad("name")}`} value={value.name} onChange={(e) => set("name", e.target.value)} autoComplete="off" />
          <Err field="name" />
        </div>

        <div className={styles.field}>
          <label htmlFor={`${id}-nameEs`}>{t("form.nameEs")}</label>
          <input id={`${id}-nameEs`} className={`${styles.input} ${bad("nameEs")}`} value={value.nameEs} onChange={(e) => set("nameEs", e.target.value)} autoComplete="off" />
          <p className={styles.hint}>{t("form.nameEsHint")}</p>
          <Err field="nameEs" />
        </div>

        <div className={styles.field}>
          <label htmlFor={`${id}-loc`}>{t("form.location")}</label>
          <select id={`${id}-loc`} className={`${styles.input} ${bad("locationId")}`} value={value.locationId} onChange={(e) => set("locationId", e.target.value)}>
            {options.locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.active ? "" : ` (${t("form.inactive")})`}
              </option>
            ))}
          </select>
          <Err field="locationId" />
        </div>
      </fieldset>

      <fieldset className={styles.group} disabled={disabled}>
        <legend className={styles.legend}>{t("form.unitsTitle")}</legend>

        <UnitField
          id={`${id}-orderUnit`}
          label={t("form.orderUnit")}
          hint={t("form.orderUnitHint")}
          value={value.orderUnit}
          choices={options.orderUnits}
          onChange={(v) => set("orderUnit", v)}
          bad={bad("orderUnit")}
        />
        <Err field="orderUnit" />

        <UnitField
          id={`${id}-countUnit`}
          label={t("form.countUnit")}
          hint={t("form.countUnitHint")}
          value={value.countUnit}
          choices={options.countUnits}
          onChange={(v) => set("countUnit", v)}
          bad={bad("countUnit")}
        />
        <Err field="countUnit" />

        <div className={styles.field}>
          <label htmlFor={`${id}-pack`}>{t("form.packSize", { count: countUnitLabel, order: orderUnitLabel })}</label>
          <input id={`${id}-pack`} className={`${styles.input} ${bad("packSize")}`} inputMode="decimal" autoComplete="off" value={value.packSize} onChange={(e) => set("packSize", e.target.value)} />
          <Err field="packSize" />
        </div>

        <div className={styles.field}>
          <label htmlFor={`${id}-target`}>{t("form.target", { unit: orderUnitLabel })}</label>
          <input id={`${id}-target`} className={`${styles.input} ${bad("target")}`} inputMode="decimal" autoComplete="off" value={value.target} onChange={(e) => set("target", e.target.value)} />
          <p className={styles.hint}>{t("form.targetHint")}</p>
          {line && (
            <p className={styles.preview} aria-live="polite">
              {t("form.targetLine", { target: line.target, par: line.par })}
            </p>
          )}
          {sameUnitsWarning && <p className={styles.warn}>{t("form.sameUnitsWarning")}</p>}
          <Err field="target" />
        </div>
      </fieldset>

      <fieldset className={styles.group} disabled={disabled}>
        <legend className={styles.legend}>{t("form.cadence")}</legend>
        <div className={styles.segmented} role="radiogroup" aria-label={t("form.cadence")}>
          {CADENCES.map((c) => (
            <label key={c} className={value.cadence === c ? `${styles.segment} ${styles.segmentOn}` : styles.segment}>
              <input type="radio" name={`${id}-cadence`} value={c} checked={value.cadence === c} onChange={() => set("cadence", c)} />
              {t(`form.cadenceOption.${c}`)}
            </label>
          ))}
        </div>
        <Err field="cadence" />
      </fieldset>

      <fieldset className={styles.group} disabled={disabled}>
        <legend className={styles.legend}>{t("form.orderType")}</legend>
        <div className={styles.stack} role="radiogroup" aria-label={t("form.orderType")}>
          {ORDER_TYPES.map((o) => (
            <label key={o} className={value.orderType === o ? `${styles.choice} ${styles.choiceOn}` : styles.choice}>
              <input type="radio" name={`${id}-orderType`} value={o} checked={value.orderType === o} onChange={() => set("orderType", o)} />
              <span className={styles.choiceTitle}>{t(`form.orderTypeOption.${o}.title`)}</span>
              <span className={styles.choiceText}>{t(`form.orderTypeOption.${o}.text`)}</span>
            </label>
          ))}
        </div>
        <Err field="orderType" />
      </fieldset>

      <fieldset className={styles.group} disabled={disabled}>
        <legend className={styles.legend}>{t("form.suppliersTitle")}</legend>
        <div className={styles.field}>
          <label htmlFor={`${id}-primary`}>{t("form.primarySupplier")}</label>
          <select id={`${id}-primary`} className={`${styles.input} ${bad("primarySupplierId")}`} value={value.primarySupplierId} onChange={(e) => set("primarySupplierId", e.target.value)}>
            <option value="">{t("form.chooseSupplier")}</option>
            {options.suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.active ? "" : ` (${t("form.inactive")})`}
              </option>
            ))}
          </select>
          <Err field="primarySupplierId" />
        </div>

        <div className={styles.field}>
          <span className={styles.label}>{t("form.alternateSuppliers")}</span>
          {value.alternateSupplierIds.length > 0 && (
            <ul className={styles.pills}>
              {value.alternateSupplierIds.map((sid) => (
                <li key={sid} className={styles.pill}>
                  <span>{supplierName(sid)}</span>
                  <button type="button" className={styles.pillRemove} onClick={() => set("alternateSupplierIds", value.alternateSupplierIds.filter((x) => x !== sid))} aria-label={t("form.removeSupplier", { name: supplierName(sid) })}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {addable.length > 0 && (
            <select
              className={styles.input}
              value=""
              aria-label={t("form.addAlternate")}
              onChange={(e) => {
                if (e.target.value) set("alternateSupplierIds", [...value.alternateSupplierIds, e.target.value]);
              }}
            >
              <option value="">{t("form.addAlternate")}</option>
              {addable.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <Err field="alternateSupplierIds" />
        </div>
      </fieldset>

      <fieldset className={styles.group} disabled={disabled}>
        <div className={styles.field}>
          <label htmlFor={`${id}-notes`}>{t("form.notes")}</label>
          <textarea id={`${id}-notes`} className={`${styles.input} ${styles.textarea} ${bad("notes")}`} rows={4} value={value.notes} onChange={(e) => set("notes", e.target.value)} />
          <p className={styles.hint}>{t("form.notesHint")}</p>
          <Err field="notes" />
        </div>

        {!hideActive && (
        <label className={styles.switchRow}>
          <input type="checkbox" checked={value.active} onChange={(e) => set("active", e.target.checked)} />
          <span>
            <span className={styles.choiceTitle}>{value.active ? t("form.activeOn") : t("form.activeOff")}</span>
            <span className={styles.choiceText}>{t("form.activeHint")}</span>
          </span>
        </label>
        )}
      </fieldset>
    </div>
  );
}

function UnitField({
  id,
  label,
  hint,
  value,
  choices,
  onChange,
  bad,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  choices: string[];
  onChange: (v: string) => void;
  bad: string;
}) {
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <input id={id} className={`${styles.input} ${bad}`} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" autoCapitalize="none" />
      <p className={styles.hint}>{hint}</p>
      {choices.length > 0 && (
        <div className={styles.chips}>
          {choices.map((c) => (
            <button key={c} type="button" className={value.trim().toLowerCase() === c ? `${styles.chip} ${styles.chipOn}` : styles.chip} aria-pressed={value.trim().toLowerCase() === c} onClick={() => onChange(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
