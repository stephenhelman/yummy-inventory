"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { GeoHelp } from "@/components/GeoHelp";
import { useActivityHeartbeat } from "@/components/admin/useActivityHeartbeat";
import type { CountCatalog, CountLocation, CountProduct } from "@/lib/count/catalog";
import { applyEdit, emptyDraft, restamp, type Draft, type DraftValues } from "@/lib/count/draft";
import { needsRecheck } from "@/lib/count/rules";
import { applyResults, buildSubmission, renameEntry, sendAll, type PostOutcome, type Rejection } from "@/lib/count/submit";
import { postCounts, startCheck, type StartOutcome } from "./api";
import { CountRow, isFilled } from "./CountRow";
import { newClientId, readDraft, writeDraft } from "./draft-storage";
import { ReviewList } from "./ReviewList";
import styles from "./count.module.css";

// The count screen (docs/SPRINT_PLAN.md Sprint 5). What is typed is written to the phone as it is typed, so
// nothing is lost to a reload, a lapsed location check or a sign-out. It leaves the phone only when the server
// answers that it is saved.

interface Props {
  userId: string;
  role: Role;
  catalog: CountCatalog;
}

type Problem = Exclude<StartOutcome, { kind: "ok" }>;
/** An edit waiting for a new location check. */
type Held = (() => void) | null;
type SendProblem = Exclude<PostOutcome, { kind: "ok" }>["kind"];
/** The success view. */
type Done = { sent: number; cantCount: number; notCounted: number };

const hashParams = () => new URLSearchParams(window.location.hash.slice(1));
const hashLocation = () => hashParams().get("loc");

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
  const [reviewing, setReviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [sendProblem, setSendProblem] = useState<SendProblem | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set()); // saved while this location was open
  const [rejected, setRejected] = useState<Record<string, Rejection>>({});
  const [done, setDone] = useState<Done | null>(null);
  const sentRef = useRef<{ location: string | null; all: Map<string, boolean> }>({ location: null, all: new Map() }); // id -> can't count
  const router = useRouter();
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
    if (id !== sentRef.current.location) {
      sentRef.current = { location: id, all: new Map() };
      setSent(new Set());
      setRejected({});
    }
    setDone(null);
    setSendProblem(null);
    setReviewing(!!id && hashParams().get("view") === "review");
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
  const openReview = () => {
    pushed.current = true;
    window.location.hash = `loc=${locationId}&view=review`;
  };
  /** From review back to the list, optionally at one product. */
  const toList = (productId?: string) => {
    window.history.replaceState(null, "", `${window.location.pathname}#loc=${locationId}`);
    show();
    setStarted(true); // they were already counting; the next edit asks for a new check if one is due
    if (productId) {
      requestAnimationFrame(() => {
        focused.current = productId;
        document.getElementById(`p-${productId}`)?.scrollIntoView({ block: "center" });
      });
    }
  };
  /** After sending: the picker, without the finished location behind it. */
  const another = () => {
    window.history.replaceState(null, "", window.location.pathname);
    show();
    pushed.current = false;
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
        setHeld(() => () => write(product, patch));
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
    held?.();
    setHeld(null);
    setStarted(true);
  }

  /** "Still correct": the same number again, under a check the server accepts. */
  function confirm(productId: string) {
    const run = () =>
      update((d) => restamp(d, productId, { geoCheckId: d.check?.geoCheckId ?? "", now: new Date(), newId: newClientId }));
    if (locationId && needsRecheck(draftRef.current.check, { locationId, now: Date.now(), online: navigator.onLine })) {
      setHeld(() => run);
      return;
    }
    run();
  }

  async function submit() {
    if (!location || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendProblem(null);
    const { send, broken } = buildSubmission(location.products, draftRef.current);
    const refused: Record<string, Rejection> = {};
    const session = sentRef.current;

    const stopped = await sendAll(send, {
      post: (batch) => postCounts(userId, batch),
      newId: newClientId,
      renamed: (from, to) => update((d) => renameEntry(d, from, to)),
      answered: (batch, results) => {
        const applied = applyResults(draftRef.current, batch, results);
        update(() => applied.draft);
        for (const id of applied.saved) session.all.set(id, batch.find((e) => e.productId === id)?.notCounted === true);
        Object.assign(refused, applied.rejected);
      },
    });

    sendingRef.current = false;
    setSending(false);
    if (sentRef.current !== session) return; // they moved on while it was sending
    setSent(new Set(session.all.keys()));
    setRejected(refused);
    // The list on screen is out of date: fetch it again.
    if (Object.values(refused).some((r) => r.code === "PRODUCT_NOT_COUNTABLE" || r.code === "UNIT_CHANGED")) router.refresh();
    if (stopped) {
      setSendProblem(stopped.kind);
      if (stopped.kind === "signedOut") setSignedOut(true);
      return;
    }
    if (Object.keys(refused).length === 0 && broken.length === 0) {
      const cantCount = [...session.all.values()].filter(Boolean).length;
      setDone({ sent: session.all.size - cantCount, cantCount, notCounted: location.products.length - session.all.size });
      window.scrollTo(0, 0);
    }
  }

  function focusNextEmpty() {
    if (!location) return;
    const list = location.products;
    const from = list.findIndex((p) => p.id === focused.current);
    for (let step = 1; step <= list.length; step++) {
      const product = list[(from + step) % list.length];
      if (isFilled(product, draftRef.current.entries[product.id])) continue;
      if (sent.has(product.id) && !draftRef.current.entries[product.id]) continue;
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

  const listed = new Set(catalog.locations.flatMap((l) => l.products.map((p) => p.id)));
  const orphans = Object.keys(draft.entries).filter((id) => !listed.has(id));
  const removeOrphans = () =>
    update((d) => ({ ...d, entries: Object.fromEntries(Object.entries(d.entries).filter(([id]) => listed.has(id))) }));
  const orphanNote = orphans.length > 0 && (
    <div className={styles.banner} role="alert">
      <p>{t("orphans", { count: orphans.length })}</p>
      <button type="button" className={styles.link} onClick={removeOrphans}>{t("remove")}</button>
    </div>
  );

  const dialog = held && location && (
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
  );

  if (!location) {
    return (
      <div className={styles.screen}>
        <h1 className={styles.title}>{t("choose")}</h1>
        {banners}
        {orphanNote}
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
        <Link href="/count/recent" className={styles.secondaryLink}>{t("recentTitle")}</Link>
      </div>
    );
  }

  const typed = location.products.filter((p) => draft.entries[p.id]).length;

  if (done) {
    return (
      <div className={styles.screen}>
        <h1 className={styles.title}>{nameOf(location)}</h1>
        <div className={styles.success} role="status">
          <p>{t("doneSent", { count: done.sent })}</p>
          {done.cantCount > 0 && <p>{t("doneCant", { count: done.cantCount })}</p>}
          {done.notCounted > 0 && <p>{t("notCounted", { count: done.notCounted })}</p>}
        </div>
        <button type="button" className={styles.primary} onClick={another}>{t("another")}</button>
        <Link href="/count/recent" className={styles.secondaryLink}>{t("recentTitle")}</Link>
      </div>
    );
  }

  if (reviewing) {
    const { send, broken } = buildSubmission(location.products, draft);
    const refused = location.products.filter((p) => draft.entries[p.id] && rejected[p.id]?.clientId === draft.entries[p.id].clientId);
    return (
      <div className={styles.screen}>
        <h1 className={styles.title}>{t("reviewTitle", { location: nameOf(location) })}</h1>
        {banners}
        {sendProblem === "network" && <p className={styles.banner} role="alert">{t("sendFailed")}</p>}
        {sendProblem === "wrongUser" && <p className={styles.banner} role="alert">{t("wrongUser")}</p>}
        {sent.size > 0 && <p className={styles.success} role="status">{t("doneSent", { count: sent.size })}</p>}
        {(refused.length > 0 || broken.length > 0) && !sending && (
          <p className={styles.banner} role="alert">{t("needFix", { count: new Set([...broken.map((b) => b.productId), ...refused.map((p) => p.id)]).size })}</p>
        )}
        <ReviewList products={location.products} draft={draft} sent={sent} rejected={rejected} onEdit={toList} onConfirm={confirm} />
        <button type="button" className={styles.primary} disabled={sending || send.length === 0} onClick={() => void submit()}>
          {sending ? t("sending") : t("send", { count: send.length })}
        </button>
        <button type="button" className={styles.secondary} onClick={() => toList()}>{t("keepCounting")}</button>
        {dialog}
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
        {typed > 0 && (
          <button type="button" className={styles.secondary} onClick={openReview}>{t("review", { count: typed })}</button>
        )}
        {role === "STAFF" && <LocationNotice />}
        <button type="button" className={styles.secondary} onClick={toPicker}>{t("back")}</button>
      </div>
    );
  }

  const filled = location.products.filter((p) => isFilled(p, draft.entries[p.id]) || (sent.has(p.id) && !draft.entries[p.id])).length;
  return (
    <div className={styles.screen}>
      <header className={styles.top}>
        <div>
          <h1 className={styles.topName}>{nameOf(location)}</h1>
          <p className={styles.progress}>{t("progress", { done: filled, total: location.products.length })}</p>
        </div>
        <button type="button" className={styles.next} onClick={focusNextEmpty} disabled={filled === location.products.length}>
          {filled === location.products.length ? t("allDone") : t("nextEmpty")}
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
          <CountRow key={p.id} product={p} entry={draft.entries[p.id]} sent={sent.has(p.id)} onChange={change} />
        ))}
      </ul>
      <div className={styles.foot}>
        <button type="button" className={styles.secondary} onClick={toPicker}>{t("back")}</button>
        <button type="button" className={styles.primary} disabled={typed === 0} onClick={openReview}>
          {t("review", { count: typed })}
        </button>
      </div>

      {dialog}
    </div>
  );
}

function LocationNotice() {
  const t = useTranslations("common");
  return <p className={styles.notice}>{t("locationNotice")}</p>;
}
