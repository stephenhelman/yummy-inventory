"use client";

import { useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { setLocale } from "@/app/actions/locale";
import styles from "./LanguageSwitch.module.css";

const OPTIONS = [
  { locale: "en", label: "English" },
  { locale: "es", label: "Español" },
] as const;

/** Sets the `locale` cookie (and the user's saved language when signed in), then refreshes. */
export function LanguageSwitch() {
  const t = useTranslations("common");
  const current = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const choose = (locale: string) => {
    if (locale === current) return;
    startTransition(async () => {
      await setLocale(locale);
      router.refresh();
    });
  };

  return (
    <div className={styles.row} role="group" aria-label={t("language")}>
      <span className={styles.label}>{t("language")}:</span>
      {OPTIONS.map((o) => (
        <button
          key={o.locale}
          type="button"
          className={o.locale === current ? `${styles.option} ${styles.active}` : styles.option}
          onClick={() => choose(o.locale)}
          disabled={pending}
          aria-pressed={o.locale === current}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
