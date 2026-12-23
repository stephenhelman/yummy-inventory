"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createProduct, saveProduct } from "@/app/(app)/admin/actions";
import { isDirty, type ProductFormState } from "@/lib/admin/form-state";
import type { FormOptions } from "@/lib/admin/products";
import { parseProductInput, reviewIssues, type Issue } from "@/lib/admin/product-rules";
import type { ActionResult } from "@/lib/admin/action";
import { ProductForm } from "./ProductForm";
import { useActivityHeartbeat } from "./useActivityHeartbeat";
import styles from "./review.module.css";

// Add or edit one product outside review mode. A product that is out of the review queue (or a new one) must be
// complete, so the strict rules apply; a flagged product may be saved half-finished and finished in review mode.

type Props =
  | { mode: "create"; initial: ProductFormState; options: FormOptions }
  | { mode: "edit"; productId: string; version: string; initial: ProductFormState; options: FormOptions; needsReview: boolean };

export function ProductEditor(props: Props) {
  const t = useTranslations("admin");
  const router = useRouter();
  const { mode, initial, options } = props;
  const flagged = props.mode === "edit" && props.needsReview;
  const strict = !flagged;

  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [version, setVersion] = useState(props.mode === "edit" ? props.version : "");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  useActivityHeartbeat(useCallback(() => setExpired(true), []));

  const dirty = isDirty(saved, value);
  const missing = useMemo(() => {
    if (!strict) return [];
    const parsed = parseProductInput(value);
    return parsed.ok ? reviewIssues(parsed.value) : parsed.issues;
  }, [value, strict]);

  const fail = (r: Extract<ActionResult<unknown>, { ok: false }>) => {
    if (r.code === "CONFLICT") setConflict(true);
    else if (r.code === "UNAUTHORIZED") setExpired(true);
    else if (r.code === "INVALID") {
      setIssues(r.issues ?? []);
      setBanner({ kind: "error", text: t("review.fixFirst") });
    } else setBanner({ kind: "error", text: t(`error.${r.code}`) });
  };

  const save = () => {
    if (busy.current) return;
    busy.current = true;
    setBanner(null);
    startTransition(async () => {
      try {
        if (props.mode === "create") {
          const r = await createProduct({ form: value });
          if (!r.ok) return fail(r);
          router.push("/admin/products");
          return;
        }
        const r = await saveProduct({ productId: props.productId, version, form: value });
        if (!r.ok) return fail(r);
        setVersion(r.data.version);
        setSaved(value);
        setIssues([]);
        setBanner({ kind: "info", text: t("products.saved") });
        router.refresh();
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  const disabled = pending || conflict || expired;
  const canSave = mode === "create" ? true : dirty;

  return (
    <div className={styles.screen}>
      <header className={styles.top}>
        <Link href="/admin/products" className={styles.close}>
          {t("products.back")}
        </Link>
        <h1 className={styles.title}>{mode === "create" ? t("products.newTitle") : initial.name}</h1>
      </header>

      {flagged && props.mode === "edit" && (
        <section className={styles.reasons}>
          <h2 className={styles.reasonsTitle}>{t("products.stillInReview")}</h2>
          <Link href={`/admin/review/${props.productId}`} className={styles.secondary}>
            {t("products.openInReview")}
          </Link>
        </section>
      )}

      {conflict && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.CONFLICT")}</p>
          <button type="button" className={styles.secondary} onClick={() => router.refresh()}>
            {t("review.reload")}
          </button>
        </div>
      )}
      {expired && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.UNAUTHORIZED")}</p>
          <a className={styles.secondary} href="/login">
            {t("review.signIn")}
          </a>
        </div>
      )}

      <ProductForm value={value} onChange={setValue} options={options} issues={issues} disabled={disabled} hideActive={mode === "create"} />

      {strict && missing.length > 0 && (
        <section className={styles.needed} aria-live="polite">
          <h2 className={styles.neededTitle}>{t("products.stillNeeded")}</h2>
          <ul>
            {missing.map((i) => (
              <li key={`${i.field}-${i.code}`}>{t(`issue.${i.code}`)}</li>
            ))}
          </ul>
        </section>
      )}

      <div className={styles.barWrap}>
        {banner && (
          <p className={banner.kind === "error" ? styles.bannerError : styles.bannerInfo} role={banner.kind === "error" ? "alert" : "status"}>
            {banner.text}
          </p>
        )}
        <div className={styles.bar} style={{ gridTemplateColumns: "1fr" }}>
          <button type="button" className={styles.primary} onClick={save} disabled={disabled || !canSave}>
            {pending ? t("review.saving") : mode === "create" ? t("products.create") : t("products.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
