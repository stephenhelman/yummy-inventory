"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { logout } from "@/app/actions/logout";
import { getPendingCount } from "@/lib/offline/pending";
import styles from "./AppShell.module.css";

export function LogoutButton() {
  const t = useTranslations("shell");
  const [pending, startTransition] = useTransition();
  const [waiting, setWaiting] = useState(0);

  function onClick() {
    startTransition(async () => {
      const count = await getPendingCount();
      if (count > 0) {
        setWaiting(count);
        return;
      }
      setWaiting(0);
      await logout();
    });
  }

  return (
    <div className={styles.logout}>
      <button type="button" className={styles.logoutButton} onClick={onClick} disabled={pending}>
        {t("logout")}
      </button>
      {waiting > 0 && (
        <p role="alert" className={styles.logoutWarn}>
          {t("pendingCounts", { count: waiting })}
        </p>
      )}
    </div>
  );
}
