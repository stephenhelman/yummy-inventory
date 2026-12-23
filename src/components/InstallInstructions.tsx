"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import styles from "./InstallInstructions.module.css";

type Platform = "ios" | "android";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // iPadOS reports as a Mac
  if (/iPhone|iPad|iPod/.test(ua) || iPadOS) return "ios";
  if (/Android/.test(ua)) return "android";
  return "ios";
}

function isInstalled(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

const STEPS = ["1", "2", "3", "4", "5"] as const;

/** Step-by-step "Add to Home Screen" for iPhone/iPad and Android. Shown on /install. */
export function InstallInstructions() {
  const t = useTranslations("install");
  const tc = useTranslations("common");
  const [platform, setPlatform] = useState<Platform>("ios");
  const [installed, setInstalled] = useState(false);
  const [promptEvent, setPromptEvent] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    setPlatform(detectPlatform());
    setInstalled(isInstalled());
    // Android Chrome can offer a one-tap install button.
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as InstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  const installNow = async () => {
    if (!promptEvent) return;
    await promptEvent.prompt();
    await promptEvent.userChoice;
    setPromptEvent(null);
  };

  if (installed) {
    return (
      <div className={styles.done} role="status">
        <p>{t("alreadyInstalled")}</p>
        <Link className={styles.primary} href="/login">
          {t("goToLogin")}
        </Link>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.tabs} role="tablist" aria-label={t("choosePhone")}>
        {(["ios", "android"] as const).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={platform === p}
            className={platform === p ? `${styles.tab} ${styles.tabActive}` : styles.tab}
            onClick={() => setPlatform(p)}
          >
            {t(`${p}.tab`)}
          </button>
        ))}
      </div>

      <section role="tabpanel" aria-label={t(`${platform}.tab`)}>
        {platform === "android" && promptEvent && (
          <button type="button" className={styles.primary} onClick={installNow}>
            {t("installNow")}
          </button>
        )}
        <ol className={styles.steps}>
          {STEPS.map((n) => (
            <li key={n} className={styles.step}>
              <span className={styles.num} aria-hidden="true">
                {n}
              </span>
              <span>{t(`${platform}.step${n}`)}</span>
            </li>
          ))}
        </ol>
      </section>

      <p className={styles.note}>{t("signInNote")}</p>
      <p className={styles.note}>{t("newPhoneNote")}</p>
      <p className={styles.note}>{tc("locationNotice")}</p>
    </div>
  );
}
