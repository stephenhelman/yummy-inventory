"use client";

import { useTranslations } from "next-intl";
import styles from "./review.module.css";

/** The "someone else changed this" and "session ended" blocks, same look as the other admin forms. */
export function SettingsNotices({ conflict, expired, onReload }: { conflict: boolean; expired: boolean; onReload: () => void }) {
  const t = useTranslations("admin");
  const ts = useTranslations("settings");
  return (
    <>
      {conflict && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.CONFLICT")}</p>
          <button type="button" className={styles.secondary} onClick={onReload}>
            {ts("reload")}
          </button>
        </div>
      )}
      {expired && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.UNAUTHORIZED")}</p>
          <a className={styles.secondary} href="/login">
            {ts("signIn")}
          </a>
        </div>
      )}
    </>
  );
}

export function SaveBar({
  banner,
  pending,
  disabled,
  label,
  onSave,
}: {
  banner: { kind: "error" | "info"; text: string } | null;
  pending: boolean;
  disabled: boolean;
  label: string;
  onSave: () => void;
}) {
  const ts = useTranslations("settings");
  return (
    <div className={styles.barWrap}>
      {banner && (
        <p className={banner.kind === "error" ? styles.bannerError : styles.bannerInfo} role={banner.kind === "error" ? "alert" : "status"}>
          {banner.text}
        </p>
      )}
      <div className={styles.bar} style={{ gridTemplateColumns: "1fr" }}>
        <button type="button" className={styles.primary} onClick={onSave} disabled={disabled}>
          {pending ? ts("saving") : label}
        </button>
      </div>
    </div>
  );
}
