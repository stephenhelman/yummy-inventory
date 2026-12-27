"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { GeoHelp } from "@/components/GeoHelp";
import { useActivityHeartbeat } from "@/components/admin/useActivityHeartbeat";
import type { CountCatalog, CountLocation, CountProduct } from "@/lib/count/catalog";
import { applyEdit, emptyDraft, type Draft, type DraftValues } from "@/lib/count/draft";
import { needsRecheck } from "@/lib/count/rules";
import { startCheck, type StartOutcome } from "./api";
import { CountRow, isFilled } from "./CountRow";
import { newClientId, readDraft, writeDraft } from "./draft-storage";
import styles from "./count.module.css";

// The count screen (docs/SPRINT_PLAN.md Sprint 5). What is typed is written to the phone as it is typed, so
// nothing is lost to a reload, a lapsed location check or a sign-out. Submitting comes with the review view.

interface Props {
  userId: string;
  role: Role;
  catalog: CountCatalog;
}

type Problem = Exclude<StartOutcome, { kind: "ok" }>;
/** An edit waiting for a new location check. */
type Held = { product: CountProduct; patch: Partial<DraftValues> } | null;

const hashLocation = () => new URLSearchParams(window.location.hash.slice(1)).get("loc");

export function CountApp({ userId, role, catalog }: Props) {
  const t = useTranslations("count");
  const locale = useLocale();
  const [draft, setDraft] = useState<Draft | null>(null); // null until read from the phone
  const draftRef = useRef<Draft>(emptyDraft());
  const [stored, setStored] = useState(true);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [started, setStarted] = useState(false); // past "Start counting" for this location
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [held, setHeld] = useState<Held>(null);
  const [signedOut, setSignedOut] = useState(false);
  const pushed = useRef(false);
  const focused = useRef<string | null>(null);

  const location = catalog.locations.find((l) => l.id === locationId) ?? null;
  const nameOf = (l: CountLocation) => (locale === "es" && l.nameEs) || l.name;

  useActivityHeartbeat(useCallback(() => setSignedOut(true), []));

  const update = useCallback(
    (change: (d: Draft) => Draft) => {
      const next = change(draftRef.current);
      if (next === draftRef.current) return;
      draftRef.current = next;
      setDraft(next);
      setStored(writeDraft(userId, next));
    },
    [userId],
  );

  /** Show the location in the URL hash: straight to the list while its check is still good. */
  const show = useCallback(() => {
    const id = hashLocation();
    focused.current = null;
    setLocationId(id);
    setStarted(!!id && !needsRecheck(draftRef.current.check, { locationId: id, now: Date.now(), online: navigator.onLine }));
    setProblem(null);
    setHeld(null);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    draftRef.current = readDraft(userId);
    setDraft(draftRef.current);
    show();
    window.addEventListener("hashchange", show);
    window.addEventListener("popstate", show);
    return () => {
      window.removeEventListener("hashchange", show);
      window.removeEventListener("popstate", show);
    };
  }, [userId, show]);

  // Inside a location the bottom nav is hidden, as in Review mode.
  useEffect(() => {
    if (!locationId) return;
    document.body.dataset.fullscreen = "count";
    return () => {
      delete document.body.dataset.fullscreen;
    };
  }, [locationId]);

  const open = (id: string) => {
    pushed.current = true;
    window.location.hash = `loc=${id}`;
  };
  const toPicker = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", window.location.pathname);
      show();
    }
  };

  const write = useCallback(
    (product: CountProduct, patch: Partial<DraftValues>) => {
      update((d) => applyEdit(d, product, patch, { geoCheckId: d.check?.geoCheckId ?? "", now: new Date(), newId: newClientId }));
    },
    [update],
  );

  const change = useCallback(
    (product: CountProduct, patch: Partial<DraftValues>) => {
      const id = hashLocation();
      const before = draftRef.current.entries[product.id];
      const after = { full: before?.full ?? "", loose: before?.loose ?? "", cantCount: before?.cantCount ?? false, ...patch };
      // Clearing something never needs a check.
      const clearing = !after.full && !after.loose && !after.cantCount;
      if (!clearing && id && needsRecheck(draftRef.current.check, { locationId: id, now: Date.now(), online: navigator.onLine })) {
        setHeld({ product, patch });
        return;
      }
      write(product, patch);
    },
    [write],
  );

  async function check(id: string) {
    setChecking(true);
    setProblem(null);
    const outcome = await startCheck(userId);
    setChecking(false);
    if (hashLocation() !== id) return; // they left while it was running
    if (outcome.kind !== "ok") {
      if (outcome.kind === "signedOut") setSignedOut(true);
      setProblem(outcome);
      return;
    }
    update((d) => ({ ...d, check: { locationId: id, geoCheckId: outcome.geoCheckId, checkedAt: Date.now() } }));
    if (held) write(held.product, held.patch);
    setHeld(null);
    setStarted(true);
  }

  function focusNextEmpty() {
    if (!location) return;
    const list = location.products;
    const from = list.findIndex((p) => p.id === focused.current);
    for (let step = 1; step <= list.length; step++) {
      const product = list[(from + step) % list.length];
      if (isFilled(product, draftRef.current.entries[product.id])) continue;
      const row = document.getElementById(`p-${product.id}`);
      focused.current = product.id;
      row?.scrollIntoView({ block: "center" });
      row?.querySelector<HTMLInputElement>("input:not(:disabled)")?.focus({ preventScroll: true });
      return;
    }
  }

  /** The keyboard's Next / Enter key moves to the following field. */
  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const target = event.target;
    if (event.key !== "Enter" || !(target instanceof HTMLInputElement)) return;
    event.preventDefault();
    const inputs = [...event.currentTarget.querySelectorAll<HTMLInputElement>("input:not(:disabled)")];
    const next = inputs[inputs.indexOf(target) + 1];
    if (next) next.focus();
    else target.blur();
  }

  const trouble = (p: Problem, retry: () => void) => {
    if (p.kind === "blocked") return <GeoHelp counting reason={p.reason} detail={p.detail} onRetry={retry} />;
    if (p.kind === "signedOut") return null; // the banner above says it
    return (
      <div className={styles.banner} role="alert">
        <p>{p.kind === "network" ? t("network") : t("wrongUser")}</p>
        {p.kind === "wrongUser" && (
          <button type="button" className={styles.link} onClick={() => window.location.reload()}>{t("reload")}</button>
        )}
      </div>
    );
  };

  // The blocked panel has its own Try again, so the main button would only repeat it.
  const hasRetry = problem?.kind === "blocked" && problem.detail !== "NOT_CONFIGURED";

  const banners = (
    <>
      {signedOut && (
        <div className={styles.banner} role="alert">
          <p>{t("signedOut")}</p>
          <Link href="/login" className={styles.link}>{t("signIn")}</Link>
        </div>
      )}
      {!stored && <p className={styles.banner} role="alert">{t("notStored")}</p>}
    </>
  );

  if (!draft) return null;

  if (!location) {
    return (
      <div className={styles.screen}>
        <h1 className={styles.title}>{t("choose")}</h1>
        {banners}
        {catalog.uncountable > 0 && (
          <Link href="/admin/review" className={styles.warn}>{t("uncountable", { count: catalog.uncountable })}</Link>
        )}
        {catalog.locations.length === 0 && <p>{t("nothing")}</p>}
        <ul className={styles.locations}>
          {catalog.locations.map((l) => {
            const unsent = l.products.filter((p) => draft.entries[p.id]).length;
            return (
              <li key={l.id}>
                <button type="button" className={styles.location} onClick={() => open(l.id)}>
                  <span className={styles.locationName}>{nameOf(l)}</span>
                  <span className={styles.locationMeta}>
                    {t("itemCount", { count: l.products.length })}
                    {unsent > 0 && <strong className={styles.unsent}>{t("unsent", { count: unsent })}</strong>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  if (!started) {
    return (
      <div className={styles.screen}>
        <h1 className={styles.title}>{nameOf(location)}</h1>
        {banners}
        <p>{t("itemCount", { count: location.products.length })}</p>
        {problem && trouble(problem, () => void check(location.id))}
        {(!hasRetry || checking) && (
          <button type="button" className={styles.primary} disabled={checking} onClick={() => void check(location.id)}>
            {checking ? t("starting") : t("start")}
          </button>
        )}
        {role === "STAFF" && <LocationNotice />}
        <button type="button" className={styles.secondary} onClick={toPicker}>{t("back")}</button>
      </div>
    );
  }

  const done = location.products.filter((p) => isFilled(p, draft.entries[p.id])).length;
  return (
    <div className={styles.screen}>
      <header className={styles.top}>
        <div>
          <h1 className={styles.topName}>{nameOf(location)}</h1>
          <p className={styles.progress}>{t("progress", { done, total: location.products.length })}</p>
        </div>
        <button type="button" className={styles.next} onClick={focusNextEmpty} disabled={done === location.products.length}>
          {done === location.products.length ? t("allDone") : t("nextEmpty")}
        </button>
      </header>
      {banners}
      <ul
        className={styles.rows}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          const id = (e.target as HTMLElement).closest<HTMLElement>("[data-product]")?.dataset.product;
          if (id) focused.current = id;
        }}
      >
        {location.products.map((p) => (
          <CountRow key={p.id} product={p} entry={draft.entries[p.id]} onChange={change} />
        ))}
      </ul>
      <div className={styles.foot}>
        <button type="button" className={styles.secondary} onClick={toPicker}>{t("back")}</button>
        <p className={styles.entered}>{t("entered", { count: location.products.filter((p) => draft.entries[p.id]).length })}</p>
      </div>

      {held && (
        <div className={styles.overlay}>
          <div className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="recheck-title">
            <h2 id="recheck-title">{t("recheckTitle")}</h2>
            <p>{t("recheckBody")}</p>
            {banners}
            {problem && trouble(problem, () => void check(location.id))}
            {(!hasRetry || checking) && (
              <button type="button" className={styles.primary} autoFocus disabled={checking} onClick={() => void check(location.id)}>
                {checking ? t("starting") : t("recheck")}
              </button>
            )}
            <button type="button" className={styles.secondary} onClick={() => { setHeld(null); setProblem(null); }}>{t("notNow")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function LocationNotice() {
  const t = useTranslations("common");
  return <p className={styles.notice}>{t("locationNotice")}</p>;
}
