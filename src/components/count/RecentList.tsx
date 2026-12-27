"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Prisma } from "@/generated/prisma/browser";
import { GeoHelp } from "@/components/GeoHelp";
import { useActivityHeartbeat } from "@/components/admin/useActivityHeartbeat";
import type { RejectCode } from "@/lib/count/contract";
import type { DraftEntry, DraftValues } from "@/lib/count/draft";
import type { RecentDay, RecentItem, RecentValue } from "@/lib/count/recent";
import { needsRecheck, splitQuantity } from "@/lib/count/rules";
import { correctionValues, isCorrection, sendAll, toSyncEntry } from "@/lib/count/submit";
import { formatStore, STORE_TZ } from "@/lib/time";
import { postCounts, startCheck, type StartOutcome } from "./api";
import { CountRow, packOf } from "./CountRow";
import { newClientId, readDraft, writeDraft } from "./draft-storage";
import styles from "./count.module.css";

// "My recent counts". A correction is a new entry that replaces the latest one in its chain; nothing is
// edited. Saving it needs a passing location check, like any count.

interface Editing {
  item: RecentItem;
  locationId: string;
  /** The same shape as a count draft, so it goes through the same row and the same send. */
  entry: DraftEntry;
}

type Blocked = Extract<StartOutcome, { kind: "blocked" }>;
type Notice = { bad: boolean; key: string } | null;

const NOTICE_FOR: Partial<Record<RejectCode, string>> = {
  ALREADY_CORRECTED: "alreadyCorrected",
  SUPERSEDE_NOT_FOUND: "alreadyCorrected",
  CORRECTION_WINDOW_CLOSED: "tooOld",
  PRODUCT_NOT_COUNTABLE: "reject.PRODUCT_NOT_COUNTABLE",
  UNIT_CHANGED: "reject.UNIT_CHANGED",
  GEO_CHECK_INVALID: "checkAgain",
  GEO_CHECK_EXPIRED: "checkAgain",
  COUNTED_AT_FUTURE: "reject.COUNTED_AT_FUTURE",
};

export function RecentList({ userId, days, today }: { userId: string; days: RecentDay[]; today: string }) {
  const t = useTranslations("count");
  const locale = useLocale();
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState<"checking" | "sending" | null>(null);
  const busyRef = useRef(false);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [signedOut, setSignedOut] = useState(false);

  useActivityHeartbeat(useCallback(() => setSignedOut(true), []));

  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: STORE_TZ, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  const dayName = (day: string) => {
    if (day === today) return t("today");
    // Noon UTC of that date is the same calendar date in the store's time zone.
    return new Intl.DateTimeFormat(locale, { timeZone: STORE_TZ, weekday: "long", month: "short", day: "numeric" }).format(
      new Date(`${day}T12:00:00Z`),
    );
  };
  const show = (item: RecentItem, v: RecentValue) => {
    if (v.quantity === null) return t("cantCount");
    // The value's own unit and pack size, which the product may have changed since.
    const split = splitQuantity(new Prisma.Decimal(v.quantity), packOf(v));
    const total = `${v.quantity} ${v.countUnit}`;
    return split ? `${total} (${split.full.toString()} ${item.product.orderUnit ?? t("packs")} + ${split.loose.toString()})` : total;
  };

  function open(item: RecentItem, locationId: string) {
    setNotice(null);
    setBlocked(null);
    setEditing({
      item,
      locationId,
      entry: {
        ...correctionValues(item.product, item.latest),
        productId: item.product.id,
        clientId: newClientId(),
        countedAt: new Date().toISOString(),
        geoCheckId: "",
        countUnit: item.product.countUnit,
      },
    });
  }

  const change = useCallback((_product: unknown, patch: Partial<DraftValues>) => {
    // A changed value gets a new clientId; an unchanged one keeps it, so a resend is not a second correction.
    setEditing((e) =>
      e && { ...e, entry: { ...e.entry, ...patch, clientId: newClientId(), countedAt: new Date().toISOString() } },
    );
  }, []);

  /** A check for this location: the current one while it is fresh, otherwise a new one. */
  async function checkId(locationId: string): Promise<string | null> {
    const current = readDraft(userId).check;
    if (current && !needsRecheck(current, { locationId, now: Date.now(), online: navigator.onLine })) return current.geoCheckId;
    setBusy("checking");
    const outcome = await startCheck(userId);
    if (outcome.kind === "ok") {
      writeDraft(userId, { ...readDraft(userId), check: { locationId, geoCheckId: outcome.geoCheckId, checkedAt: Date.now() } });
      return outcome.geoCheckId;
    }
    if (outcome.kind === "blocked") setBlocked(outcome);
    else if (outcome.kind === "signedOut") setSignedOut(true);
    else setNotice({ bad: true, key: outcome.kind === "wrongUser" ? "wrongUser" : "network" });
    return null;
  }

  async function save() {
    if (!editing || busyRef.current) return;
    busyRef.current = true;
    setNotice(null);
    setBlocked(null);
    try {
      const geoCheckId = await checkId(editing.locationId);
      if (!geoCheckId) return;
      setBusy("sending");
      // The server keeps the original's countedAt; this one only has to fit the check's window.
      const built = toSyncEntry(editing.item.product, { ...editing.entry, geoCheckId, countedAt: new Date().toISOString() });
      if (typeof built === "string") return;

      let code: RejectCode | null = null;
      const stopped = await sendAll([{ ...built, supersedesId: editing.item.latest.id }], {
        post: (batch) => postCounts(userId, batch),
        newId: newClientId,
        renamed: (_from, to) => setEditing((e) => e && { ...e, entry: { ...e.entry, clientId: to } }),
        answered: (_batch, results) => {
          for (const r of results) if (r.status === "rejected") code = r.code;
        },
      });
      if (stopped) {
        if (stopped.kind === "signedOut") setSignedOut(true);
        else setNotice({ bad: true, key: stopped.kind === "wrongUser" ? "wrongUser" : "sendFailed" });
        return;
      }
      const refused = code as RejectCode | null;
      if (refused === "GEO_CHECK_INVALID" || refused === "GEO_CHECK_EXPIRED") {
        writeDraft(userId, { ...readDraft(userId), check: null }); // the next Save asks for a new one
        setNotice({ bad: true, key: "checkAgain" });
        return;
      }
      if (refused === "COUNTED_AT_FUTURE") return setNotice({ bad: true, key: "reject.COUNTED_AT_FUTURE" });
      setNotice(refused ? { bad: true, key: NOTICE_FOR[refused] ?? "reject.OTHER" } : { bad: false, key: "corrected" });
      setEditing(null);
      router.refresh(); // show the chain as the server has it now
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const banners = (
    <>
      {signedOut && (
        <div className={styles.banner} role="alert">
          <p>{t("signedOutShort")}</p>
          <Link href="/login" className={styles.link}>{t("signIn")}</Link>
        </div>
      )}
      {notice && <p className={notice.bad ? styles.banner : styles.success} role={notice.bad ? "alert" : "status"}>{t(notice.key)}</p>}
    </>
  );

  return (
    <div className={styles.screen}>
      <h1 className={styles.title}>{t("recentTitle")}</h1>
      <p className={styles.locationMeta}>{t("recentHint")}</p>
      {!editing && banners}
      {days.length === 0 && <p>{t("recentNone")}</p>}

      {days.map((day) => (
        <section key={day.day} className={styles.day}>
          <h2 className={styles.dayName}>{dayName(day.day)}</h2>
          {day.locations.map((location) => (
            <div key={location.id} className={styles.group}>
              <h3 className={styles.groupName}>{(locale === "es" && location.nameEs) || location.name}</h3>
              <ul className={styles.items}>
                {location.items.map((item) => (
                  <li key={item.latest.id} className={styles.item}>
                    <div className={styles.recentRow}>
                      <div>
                        <p className={styles.itemName}>{(locale === "es" && item.product.nameEs) || item.product.name}</p>
                        <p className={styles.itemValue}>{show(item, item.latest)}</p>
                        <p className={styles.locationMeta}>
                          {time(item.countedAt)}
                          {item.earlier.length > 0 && <strong className={styles.unsent}>{t("correctedTag")}</strong>}
                        </p>
                      </div>
                      {item.countable ? (
                        <button type="button" className={styles.next} onClick={() => open(item, location.id)}>{t("correct")}</button>
                      ) : (
                        <p className={styles.locationMeta}>{t("cannotCorrect")}</p>
                      )}
                    </div>
                    {item.earlier.length > 0 && (
                      <details className={styles.history}>
                        <summary>{t("earlier", { count: item.earlier.length })}</summary>
                        <ul>
                          {item.earlier.map((v, i) => (
                            <li key={v.id}>
                              <s>{show(item, v)}</s>
                              {/* When the value that replaced it was made. */}
                              <span> · {t("replacedAt", { when: replacedAt(item, i) })}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}

      <Link href="/count" className={styles.secondaryLink}>{t("backToCount")}</Link>

      {editing && (
        <div className={styles.overlay}>
          <div className={styles.dialog} role="dialog" aria-modal="true" aria-label={t("correctTitle")}>
            <h2>{t("correctTitle")}</h2>
            <p>{t("was", { value: show(editing.item, editing.item.latest) })}</p>
            {editing.item.latest.quantity !== null && editing.item.latest.countUnit !== editing.item.product.countUnit && (
              <p className={styles.banner}>{t("unitSince", { unit: editing.item.product.countUnit })}</p>
            )}
            {banners}
            <ul className={styles.rows}>
              <CountRow product={editing.item.product} entry={editing.entry} sent={false} onChange={change} />
            </ul>
            {blocked && <GeoHelp counting reason={blocked.reason} detail={blocked.detail} onRetry={() => void save()} />}
            {/* The blocked panel has its own Try again, so Save would only repeat it. */}
            {(!blocked || blocked.detail === "NOT_CONFIGURED" || busy !== null) && (
              <button type="button" className={styles.primary} onClick={() => void save()}
                disabled={busy !== null || !isCorrection(editing.item.product, editing.entry, editing.item.latest)}>
                {busy === "checking" ? t("starting") : busy === "sending" ? t("sending") : t("saveCorrection")}
              </button>
            )}
            <button type="button" className={styles.secondary} disabled={busy !== null} onClick={() => { setEditing(null); setNotice(null); }}>
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  /** For the i-th replaced value: the time its replacement arrived, with the day when it was not today. */
  function replacedAt(item: RecentItem, i: number): string {
    const by = i === 0 ? item.latest : item.earlier[i - 1];
    const day = formatStore(new Date(by.receivedAt), "yyyy-MM-dd");
    return day === today ? time(by.receivedAt) : `${dayName(day)}, ${time(by.receivedAt)}`;
  }
}
