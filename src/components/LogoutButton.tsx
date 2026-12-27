"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { logout } from "@/app/actions/logout";
import { discardPending, getPendingCount } from "@/lib/offline/pending";
import styles from "./AppShell.module.css";

export function LogoutButton({ userId }: { userId: string }) {
  const t = useTranslations("shell");
  const [pending, startTransition] = useTransition();
  const [waiting, setWaiting] = useState(0);
  const [confirming, setConfirming] = useState(false);

  function onClick() {
    startTransition(async () => {
      const count = await getPendingCount(userId);
      setConfirming(false);
      setWaiting(count);
      if (count === 0) await logout();
    });
  }

  function discard() {
    startTransition(async () => {
      await discardPending(userId);
      await logout();
    });
  }

  return (
    <div className={styles.logout}>
      <button type="button" className={styles.logoutButton} onClick={onClick} disabled={pending}>
        {t("logout")}
      </button>
      {waiting > 0 && (
        <div role="alert" className={styles.logoutWarn}>
          <p>{confirming ? t("discardConfirm", { count: waiting }) : t("pendingCounts", { count: waiting })}</p>
          <div className={styles.logoutChoices}>
            {confirming ? (
              <>
                <button type="button" className={styles.logoutDanger} onClick={discard} disabled={pending}>{t("discardYes")}</button>
                <button type="button" className={styles.logoutButton} onClick={() => setConfirming(false)}>{t("cancel")}</button>
              </>
            ) : (
              <>
                {/* A full load, so the count screen starts from what is stored, wherever it is now. */}
                <button type="button" className={styles.logoutButton} onClick={() => window.location.assign("/count")}>{t("reviewPending")}</button>
                <button type="button" className={styles.logoutDanger} onClick={() => setConfirming(true)}>{t("discard")}</button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
