"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { moveProduct } from "@/app/(app)/admin/actions";
import type { ProductListGroup } from "@/lib/admin/products";
import styles from "./products.module.css";

// The products list: grouped by location in shop order. Up/down buttons reorder within a location
// (big buttons, no dragging: drag is unreliable with a thumb on a phone). While a search is typed the list is
// flat and the arrows are hidden, because "up" would be ambiguous.

export function ProductList({ groups }: { groups: ProductListGroup[] }) {
  const t = useTranslations("admin");
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  const q = query.trim().toLowerCase();
  const searching = q !== "";
  const matches = (name: string, nameEs: string | null) => name.toLowerCase().includes(q) || (nameEs ?? "").toLowerCase().includes(q);

  const move = (productId: string, direction: "up" | "down") => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const r = await moveProduct({ productId, direction });
        if (!r.ok) setError(t(`error.${r.code}`));
        router.refresh();
      } catch {
        setError(t("error.ERROR"));
      } finally {
        busy.current = false;
      }
    });
  };

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const flagBadges = (p: { active: boolean; needsReview: boolean }) => (
    <>
      {p.needsReview && <span className={styles.chipWarn}>{t("products.inReview")}</span>}
      {!p.active && <span className={styles.chipOff}>{t("products.inactive")}</span>}
    </>
  );

  return (
    <div className={styles.list}>
      <div className={styles.tools}>
        <input
          type="search"
          className={styles.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("products.search")}
          aria-label={t("products.search")}
          autoComplete="off"
        />
        <Link href="/admin/products/new" className={styles.add}>
          {t("products.add")}
        </Link>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      {searching ? (
        <ul className={styles.rows}>
          {groups.flatMap((g) =>
            g.products
              .filter((p) => matches(p.name, p.nameEs))
              .map((p) => (
                <li key={p.id} className={`${styles.row} ${p.active ? "" : styles.rowOff}`}>
                  <Link href={`/admin/products/${p.id}`} className={styles.rowMain}>
                    <span className={styles.rowName}>{p.name}</span>
                    <span className={styles.rowMeta}>
                      {g.locationName} {flagBadges(p)}
                    </span>
                  </Link>
                </li>
              )),
          )}
        </ul>
      ) : (
        groups.map((g) => {
          const isOpen = open.has(g.locationId);
          const flagged = g.products.filter((p) => p.needsReview).length;
          return (
            <section key={g.locationId} className={styles.group}>
              <button
                type="button"
                className={styles.groupHead}
                aria-expanded={isOpen}
                aria-controls={`loc-${g.locationId}`}
                onClick={() => toggle(g.locationId)}
              >
                <span className={styles.groupName}>
                  {g.locationName}
                  {!g.locationActive && <span className={styles.chipOff}>{t("products.inactive")}</span>}
                </span>
                <span className={styles.groupCount}>
                  {t("products.count", { count: g.products.length })}
                  {flagged > 0 ? ` · ${t("products.flaggedCount", { count: flagged })}` : ""}
                </span>
              </button>
              {isOpen && (
                <div id={`loc-${g.locationId}`}>
                  {g.products.length === 0 ? (
                    <p className={styles.none}>{t("products.empty")}</p>
                  ) : (
                    <ul className={styles.rows}>
                      {g.products.map((p, i) => (
                        <li key={p.id} className={`${styles.row} ${p.active ? "" : styles.rowOff}`}>
                          <Link href={`/admin/products/${p.id}`} className={styles.rowMain}>
                            <span className={styles.rowName}>{p.name}</span>
                            <span className={styles.rowMeta}>{flagBadges(p)}</span>
                          </Link>
                          <div className={styles.arrows}>
                            <button
                              type="button"
                              className={styles.arrow}
                              onClick={() => move(p.id, "up")}
                              disabled={pending || i === 0}
                              aria-label={t("products.moveUp", { name: p.name })}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className={styles.arrow}
                              onClick={() => move(p.id, "down")}
                              disabled={pending || i === g.products.length - 1}
                              aria-label={t("products.moveDown", { name: p.name })}
                            >
                              ↓
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link href={`/admin/products/new?location=${g.locationId}`} className={styles.addHere}>
                    {t("products.addHere", { location: g.locationName })}
                  </Link>
                </div>
              )}
            </section>
          );
        })
      )}
      {searching && groups.every((g) => g.products.every((p) => !matches(p.name, p.nameEs))) && <p className={styles.none}>{t("products.noMatch")}</p>}
    </div>
  );
}
