"use client";

import { useLocale, useTranslations } from "next-intl";
import { Prisma } from "@/generated/prisma/browser";
import type { CountProduct } from "@/lib/count/catalog";
import type { Draft } from "@/lib/count/draft";
import { combineQuantity, splitQuantity } from "@/lib/count/rules";
import { toSyncEntry, type Rejection } from "@/lib/count/submit";
import { packOf } from "./CountRow";
import styles from "./count.module.css";

// Everything typed for one location, before it is sent: problems first, then the rest in shelf order, and
// the untouched items folded away.

interface Props {
  products: CountProduct[];
  draft: Draft;
  sent: ReadonlySet<string>;
  rejected: Record<string, Rejection>;
  onEdit: (productId: string) => void;
  /** "Still correct", for a value refused because of its location check or time. */
  onConfirm: (productId: string) => void;
}

const CAN_CONFIRM = ["GEO_CHECK_INVALID", "GEO_CHECK_EXPIRED", "COUNTED_AT_FUTURE"];

export function ReviewList({ products, draft, sent, rejected, onEdit, onConfirm }: Props) {
  const t = useTranslations("count");
  const locale = useLocale();
  const nameOf = (p: CountProduct) => (locale === "es" && p.nameEs) || p.name;

  function valueOf(p: CountProduct): string {
    const entry = draft.entries[p.id];
    if (entry.cantCount) return t("cantCount");
    const combined = combineQuantity(entry, packOf(p));
    if (combined.kind !== "ok") return [entry.full, entry.loose].filter(Boolean).join(" + ");
    const q: InstanceType<typeof Prisma.Decimal> = combined.quantity;
    const total = `${q.toString()} ${p.countUnit}`;
    if (q.isZero()) return `${total} · ${t("out")}`;
    const split = splitQuantity(q, packOf(p));
    return split ? `${total} (${split.full.toString()} ${p.orderUnit ?? t("packs")} + ${split.loose.toString()})` : total;
  }

  function noteOf(p: CountProduct): { text: string; confirm: boolean } | null {
    const entry = draft.entries[p.id];
    const why = toSyncEntry(p, entry);
    if (why === "unit") return { text: t("unitChanged"), confirm: false };
    if (why === "invalid") return { text: t("badNumber"), confirm: false };
    const refusal = rejected[p.id];
    if (!refusal || refusal.clientId !== entry.clientId) return null;
    const key = ["GEO_CHECK_INVALID", "GEO_CHECK_EXPIRED", "COUNTED_AT_FUTURE", "PRODUCT_NOT_COUNTABLE", "UNIT_CHANGED"].includes(refusal.code)
      ? refusal.code
      : "OTHER";
    return { text: t(`reject.${key}`), confirm: CAN_CONFIRM.includes(refusal.code) };
  }

  const typed = products.filter((p) => draft.entries[p.id]).map((p) => ({ p, note: noteOf(p) }));
  typed.sort((a, b) => Number(!a.note) - Number(!b.note)); // stable: problems first, shelf order otherwise
  const untouched = products.filter((p) => !draft.entries[p.id] && !sent.has(p.id));

  return (
    <>
      <ul className={styles.items}>
        {typed.map(({ p, note }) => (
          <li key={p.id} className={note ? `${styles.item} ${styles.itemBad}` : styles.item}>
            <button type="button" className={styles.itemMain} onClick={() => onEdit(p.id)}>
              <span className={styles.itemName}>{nameOf(p)}</span>
              <span className={styles.itemValue}>{valueOf(p)}</span>
            </button>
            {note && (
              <div className={styles.itemNote}>
                <span>{note.text}</span>
                {note.confirm && (
                  <button type="button" className={styles.link} onClick={() => onConfirm(p.id)}>{t("stillCorrect")}</button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {untouched.length > 0 && (
        <details className={styles.notCounted}>
          <summary>{t("notCounted", { count: untouched.length })}</summary>
          <ul>
            {untouched.map((p) => (
              <li key={p.id}>{nameOf(p)}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
