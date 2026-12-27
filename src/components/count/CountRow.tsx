"use client";

import { memo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Prisma } from "@/generated/prisma/browser";
import type { CountProduct } from "@/lib/count/catalog";
import { EMPTY_VALUES, type DraftEntry, type DraftValues } from "@/lib/count/draft";
import { combineQuantity, hasFullUnits, splitQuantity, stepValue } from "@/lib/count/rules";
import { formatStore, STORE_TZ } from "@/lib/time";
import styles from "./count.module.css";

export type ChangeHandler = (product: CountProduct, patch: Partial<DraftValues>) => void;

export const packOf = (p: Pick<CountProduct, "packSize">) => (p.packSize === null ? null : new Prisma.Decimal(p.packSize));

/** Filled in and sendable: "can't count", or a readable quantity. */
export function isFilled(product: CountProduct, entry: DraftEntry | undefined): boolean {
  if (!entry || entry.countUnit !== product.countUnit) return false;
  return entry.cantCount || combineQuantity(entry, packOf(product)).kind === "ok";
}

function Field({
  id, label, value, decimal, disabled, bad, onChange, less, more,
}: {
  id: string;
  label: string;
  value: string;
  decimal: boolean;
  disabled: boolean;
  bad: boolean;
  onChange: (value: string) => void;
  less: string;
  more: string;
}) {
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.fieldLabel}>{label}</label>
      <div className={styles.stepper}>
        <button type="button" className={styles.step} disabled={disabled} onClick={() => onChange(stepValue(value, -1))} aria-label={`${less}: ${label}`}>
          −
        </button>
        <input
          id={id}
          className={bad ? `${styles.input} ${styles.inputBad}` : styles.input}
          type="text"
          inputMode={decimal ? "decimal" : "numeric"}
          enterKeyHint="next"
          autoComplete="off"
          value={value}
          disabled={disabled}
          aria-invalid={bad}
          onChange={(e) => onChange(e.target.value.slice(0, 12))}
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className={styles.step} disabled={disabled} onClick={() => onChange(stepValue(value, 1))} aria-label={`${more}: ${label}`}>
          +
        </button>
      </div>
    </div>
  );
}

function Row({ product, entry, sent, onChange }: {
  product: CountProduct;
  entry: DraftEntry | undefined;
  /** Saved on the server since this screen was opened. */
  sent: boolean;
  onChange: ChangeHandler;
}) {
  const t = useTranslations("count");
  const locale = useLocale();
  const name = (locale === "es" && product.nameEs) || product.name;
  const pack = packOf(product);
  const full = hasFullUnits(pack);
  const values = entry ?? EMPTY_VALUES;
  const combined = combineQuantity(values, pack);
  const off = values.cantCount;
  const out = !off && combined.kind === "ok" && combined.quantity.isZero();
  const fullUnit = product.orderUnit ?? t("packs");

  const par = product.par === undefined ? null : new Prisma.Decimal(product.par);
  const parSplit = par && full ? par.div(pack).toDecimalPlaces(3) : null;
  const unitChanged = entry !== undefined && entry.countUnit !== product.countUnit;
  const day = (d: Date) => formatStore(d, "yyyy-MM-dd");
  const old = entry !== undefined && day(new Date(entry.countedAt)) !== day(new Date());

  const set = (patch: Partial<DraftValues>) => onChange(product, patch);
  const bad = off || combined.kind !== "invalid" ? null : combined.field;

  return (
    <li id={`p-${product.id}`} data-product={product.id} className={isFilled(product, entry) || (sent && !entry) ? `${styles.row} ${styles.rowDone}` : styles.row}>
      <div className={styles.rowHead}>
        <h2 className={styles.name}>{name}</h2>
        {sent && !entry && <p className={styles.sent}>{t("sent")}</p>}
        {par && (
          <p className={styles.par}>
            {parSplit
              ? t("parFull", { quantity: par.toString(), unit: product.countUnit, full: parSplit.toString(), fullUnit })
              : t("par", { quantity: par.toString(), unit: product.countUnit })}
          </p>
        )}
      </div>

      <div className={styles.fields}>
        {full && (
          <Field id={`full-${product.id}`} label={t("full", { unit: fullUnit })} value={values.full} decimal={false} disabled={off}
            bad={bad === "full" || bad === "total"} onChange={(v) => set({ full: v })} less={t("minus")} more={t("plus")} />
        )}
        <Field id={`loose-${product.id}`} label={full ? t("loose", { unit: product.countUnit }) : product.countUnit} value={values.loose} decimal disabled={off}
          bad={bad === "loose" || bad === "total"} onChange={(v) => set({ loose: v })} less={t("minus")} more={t("plus")} />
      </div>

      {full && !off && combined.kind === "ok" && (
        <p className={styles.total}>
          {t("total", { quantity: combined.quantity.toString(), unit: product.countUnit })}
          {splitNote(combined.quantity, pack, fullUnit, product.countUnit)}
        </p>
      )}
      {bad && (
        <p className={styles.error} role="alert">
          {bad === "full" ? t("badWhole", { unit: fullUnit }) : bad === "loose" ? t("badNumber") : t("tooBig")}
        </p>
      )}

      <div className={styles.toggles}>
        <button type="button" className={out ? `${styles.toggle} ${styles.toggleOn}` : styles.toggle} aria-pressed={out}
          onClick={() => set(out ? { full: "", loose: "" } : { full: full ? "0" : "", loose: "0", cantCount: false })}>
          {t("out")}
        </button>
        <button type="button" className={off ? `${styles.toggle} ${styles.toggleOn}` : styles.toggle} aria-pressed={off}
          onClick={() => set({ cantCount: !off })}>
          {t("cantCount")}
        </button>
      </div>

      {(unitChanged || old) && entry && (
        <div className={styles.stale}>
          <span>
            {unitChanged
              ? t("unitChanged")
              : t("typedAt", { when: new Intl.DateTimeFormat(locale, { timeZone: STORE_TZ, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(entry.countedAt)) })}
          </span>
          <button type="button" className={styles.link} onClick={() => set(EMPTY_VALUES)}>{t("clear")}</button>
        </div>
      )}
    </li>
  );
}

/** " (2 cases + 5 tubs)" after the total. */
function splitNote(quantity: InstanceType<typeof Prisma.Decimal>, pack: InstanceType<typeof Prisma.Decimal> | null, fullUnit: string, countUnit: string) {
  const split = splitQuantity(quantity, pack);
  return split ? ` (${split.full.toString()} ${fullUnit} + ${split.loose.toString()} ${countUnit})` : "";
}

// Only the row being typed in re-renders, which keeps a 70-item location quick.
export const CountRow = memo(Row);
