"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { moveLocation } from "@/app/(app)/admin/actions";
import type { LocationListItem } from "@/lib/admin/places";
import styles from "./products.module.css";

export function LocationList({ items }: { items: LocationListItem[] }) {
  const t = useTranslations("admin");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  const move = (locationId: string, direction: "up" | "down") => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const r = await moveLocation({ locationId, direction });
        if (!r.ok) setError(t(`error.${r.code}`));
        router.refresh();
      } catch {
        setError(t("error.ERROR"));
      } finally {
        busy.current = false;
      }
    });
  };

  return (
    <div className={styles.list}>
      <div className={styles.tools} style={{ gridTemplateColumns: "1fr" }}>
        <Link href="/admin/locations/new" className={styles.add}>
          {t("places.location.add")}
        </Link>
      </div>
      <p className={styles.none} style={{ padding: 0 }}>{t("places.location.orderHint")}</p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <ul className={styles.rows} style={{ background: "#fff", border: "2px solid #ead9c8", borderRadius: "var(--radius)", overflow: "hidden" }}>
        {items.map((l, i) => (
          <li key={l.id} className={`${styles.row} ${l.active ? "" : styles.rowOff}`} style={i === 0 ? { borderTop: 0 } : undefined}>
            <Link href={`/admin/locations/${l.id}`} className={styles.rowMain}>
              <span className={styles.rowName}>{l.name}</span>
              <span className={styles.rowMeta}>
                {t("products.count", { count: l.products })}
                {!l.active && <span className={styles.chipOff}>{t("products.inactive")}</span>}
              </span>
            </Link>
            <div className={styles.arrows}>
              <button type="button" className={styles.arrow} onClick={() => move(l.id, "up")} disabled={pending || i === 0} aria-label={t("products.moveUp", { name: l.name })}>
                ↑
              </button>
              <button type="button" className={styles.arrow} onClick={() => move(l.id, "down")} disabled={pending || i === items.length - 1} aria-label={t("products.moveDown", { name: l.name })}>
                ↓
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
