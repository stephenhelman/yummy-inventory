"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { clearReview, saveProduct } from "@/app/(app)/admin/actions";
import { isDirty, type ProductFormState } from "@/lib/admin/form-state";
import type { FormOptions } from "@/lib/admin/products";
import { parseProductInput, reviewIssues, type Issue } from "@/lib/admin/product-rules";
import type { ReasonSentence } from "@/lib/admin/reasons";
import type { ActionResult } from "@/lib/admin/action";
import { ProductForm } from "./ProductForm";
import { useActivityHeartbeat } from "./useActivityHeartbeat";
import styles from "./review.module.css";

interface Props {
  productId: string;
  version: string;
  initial: ProductFormState;
  options: FormOptions;
  reasons: ReasonSentence[];
  needsReview: boolean;
  progress: {
    left: number;
    locationName: string;
    position: number; // 1-based, across all products
    total: number;
    prevId: string | null;
    nextId: string | null;
  };
}

type Banner = { kind: "error" | "info"; text: string } | null;

export function ReviewScreen({ productId, version: initialVersion, initial, options, reasons, needsReview, progress }: Props) {
  const t = useTranslations("admin");
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial); // what the server has, to know what is unsaved
  const [version, setVersion] = useState(initialVersion);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<Banner>(null);
  const [conflict, setConflict] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  useActivityHeartbeat(useCallback(() => setExpired(true), []));

  const dirty = isDirty(saved, value);

  // What "Looks good" would still need, live, from the same rules the server uses.
  const missing = useMemo(() => {
    const parsed = parseProductInput(value);
    return parsed.ok ? reviewIssues(parsed.value) : parsed.issues;
  }, [value]);

  const fail = useCallback(
    (r: Extract<ActionResult<unknown>, { ok: false }>) => {
      if (r.code === "CONFLICT") setConflict(true);
      else if (r.code === "UNAUTHORIZED") setExpired(true);
      else if (r.code === "INVALID") {
        setIssues(r.issues ?? []);
        setBanner({ kind: "error", text: t("review.fixFirst") });
      } else setBanner({ kind: "error", text: t(`error.${r.code}`) });
    },
    [t],
  );

  /** Save as a draft (the product stays in the queue). True when it is safe to leave. */
  const saveDraft = useCallback(async (): Promise<boolean> => {
    const r = await saveProduct({ productId, version, form: value });
    if (!r.ok) {
      fail(r);
      return false;
    }
    setVersion(r.data.version);
    setSaved(value);
    setIssues([]);
    setBanner(null);
    return true;
  }, [productId, version, value, fail]);

  const guarded = (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setBanner(null);
    startTransition(async () => {
      try {
        await work();
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  const go = (targetId: string | null) =>
    guarded(async () => {
      if (!targetId) return;
      if (dirty && !(await saveDraft())) return;
      router.push(`/admin/review/${targetId}`);
    });

  const saveOnly = () =>
    guarded(async () => {
      if (await saveDraft()) setBanner({ kind: "info", text: t("review.saved") });
    });

  const lookGood = () =>
    guarded(async () => {
      const r = await clearReview({ productId, version, form: value });
      if (!r.ok) return fail(r);
      router.push(r.data.nextId ? `/admin/review/${r.data.nextId}` : "/admin/review");
    });

  const disabled = pending || conflict || expired;

  return (
    <div className={styles.screen}>
      <header className={styles.top}>
        <Link href="/admin" className={styles.close}>
          {t("review.close")}
        </Link>
        <p className={styles.progress}>{t("review.progress", { left: progress.left, location: progress.locationName })}</p>
        <p className={styles.position}>{t("review.position", { n: progress.position, total: progress.total })}</p>
      </header>

      <h1 className={styles.title}>
        {initial.name}
        {!needsReview && <span className={styles.reviewed}>{t("review.reviewed")}</span>}
      </h1>

      {reasons.length > 0 ? (
        <section className={styles.reasons} aria-label={t("review.reasonsTitle")}>
          <h2 className={styles.reasonsTitle}>{t("review.reasonsTitle")}</h2>
          <ul>
            {reasons.map((r) => (
              <li key={r.key}>{t(`reason.${r.key}`, r.params)}</li>
            ))}
          </ul>
        </section>
      ) : (
        needsReview ? null : <p className={styles.clear}>{t("review.nothingFlagged")}</p>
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

      <ProductForm value={value} onChange={setValue} options={options} issues={issues} disabled={disabled} />

      {needsReview && missing.length > 0 && (
        <section className={styles.needed} aria-live="polite">
          <h2 className={styles.neededTitle}>{t("review.stillNeeded")}</h2>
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
        {dirty && !conflict && (
          <div className={styles.unsaved}>
            <span>{t("review.unsaved")}</span>
            <button type="button" className={styles.link} onClick={saveOnly} disabled={disabled}>
              {t("review.saveLater")}
            </button>
          </div>
        )}
        <div className={styles.bar}>
          <button type="button" className={styles.secondary} onClick={() => go(progress.prevId)} disabled={disabled || !progress.prevId}>
            {t("review.back")}
          </button>
          <button type="button" className={styles.primary} onClick={lookGood} disabled={disabled}>
            {pending ? t("review.saving") : t("review.lookGood")}
          </button>
          <button type="button" className={styles.secondary} onClick={() => go(progress.nextId)} disabled={disabled || !progress.nextId}>
            {t("review.next")}
          </button>
        </div>
      </div>
    </div>
  );
}
