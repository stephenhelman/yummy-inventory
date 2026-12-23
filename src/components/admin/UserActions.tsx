"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { resetPhones, setUserPin, unlockUserAction } from "@/app/(app)/admin/actions";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import type { Issue } from "@/lib/admin/product-rules";
import type { ActionResult } from "@/lib/admin/action";
import { PinInput } from "./PinInput";
import form from "./form.module.css";
import styles from "./users.module.css";

interface Props {
  userId: string;
  name: string;
  role: Role;
  locked: boolean;
  lockedMinutes: number;
  devices: { id: string; label: string | null; boundAt: string; lastSeenAt: string }[];
  locale: string;
}

// The one-tap-and-done actions on a person: set a new PIN, unlock early, reset phones (two taps: it signs them out).
export function UserActions({ userId, name, role, locked, lockedMinutes, devices, locale }: Props) {
  const t = useTranslations("admin");
  const router = useRouter();
  const uid = useId();
  const [pin, setPin] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  const when = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  const run = (work: () => Promise<ActionResult<unknown>>, done: string, after?: () => void) => {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    setIssues([]);
    startTransition(async () => {
      try {
        const r = await work();
        if (!r.ok) {
          if (r.code === "INVALID") setIssues(r.issues ?? []);
          setMessage({ kind: "error", text: r.code === "INVALID" ? t("review.fixFirst") : t(`error.${r.code}`) });
          return;
        }
        setMessage({ kind: "ok", text: done });
        after?.();
        router.refresh();
      } catch {
        setMessage({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  const pinIssues = issues.filter((i) => i.field === "pin");

  return (
    <section className={styles.actions} aria-label={t("users.actionsTitle", { name })}>
      <h2 className={styles.actionsTitle}>{t("users.actionsTitle", { name })}</h2>
      {message && (
        <p className={message.kind === "ok" ? styles.ok : styles.bad} role={message.kind === "ok" ? "status" : "alert"}>
          {message.text}
        </p>
      )}

      {locked && (
        <div className={styles.block}>
          <p className={styles.lockNote}>{t("users.lockedFor", { minutes: lockedMinutes })}</p>
          <button type="button" className={styles.action} disabled={pending} onClick={() => run(() => unlockUserAction({ userId }), t("users.unlocked"))}>
            {t("users.unlock")}
          </button>
        </div>
      )}

      <div className={styles.block}>
        <label htmlFor={`${uid}-pin`} className={styles.label}>
          {t("users.setPin")}
        </label>
        <PinInput id={`${uid}-pin`} className={`${form.input} ${pinIssues.length ? form.inputBad : ""}`} value={pin} onChange={setPin} length={pinLengthFor(role)} autoComplete="new-password" disabled={pending} />
        <p className={form.hint}>{t("users.setPinHint", { name, digits: pinLengthFor(role) })}</p>
        {pinIssues.length > 0 && (
          <p className={form.error} role="alert">
            {pinIssues.map((i) => t(`issue.${i.code}`, { digits: pinLengthFor(role) })).join(" ")}
          </p>
        )}
        <button type="button" className={styles.action} disabled={pending || pin.length !== pinLengthFor(role)} onClick={() => run(() => setUserPin({ userId, pin }), t("users.pinSet", { name }), () => setPin(""))}>
          {t("users.setPinButton")}
        </button>
      </div>

      <div className={styles.block}>
        <h3 className={styles.label}>{t("users.phones", { count: devices.length })}</h3>
        {devices.length === 0 ? (
          <p className={form.hint}>{t("users.noPhones")}</p>
        ) : (
          <ul className={styles.devices}>
            {devices.map((d) => (
              <li key={d.id}>
                <span className={styles.deviceName}>{d.label ?? t("users.unnamedPhone")}</span>
                <span className={styles.deviceMeta}>{t("users.deviceSeen", { bound: when(d.boundAt), seen: when(d.lastSeenAt) })}</span>
              </li>
            ))}
          </ul>
        )}
        {devices.length > 0 &&
          (confirmReset ? (
            <div className={styles.confirm}>
              <p>{t("users.resetConfirm", { name })}</p>
              <div className={styles.confirmRow}>
                <button type="button" className={styles.action} disabled={pending} onClick={() => setConfirmReset(false)}>
                  {t("users.cancel")}
                </button>
                <button
                  type="button"
                  className={styles.danger}
                  disabled={pending}
                  onClick={() => run(() => resetPhones({ userId }), t("users.phonesReset", { name }), () => setConfirmReset(false))}
                >
                  {t("users.resetYes")}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className={styles.action} disabled={pending} onClick={() => setConfirmReset(true)}>
              {t("users.resetPhones")}
            </button>
          ))}
      </div>
    </section>
  );
}
