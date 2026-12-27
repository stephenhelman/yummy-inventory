"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import styles from "./GeoHelp.module.css";

// Why a location check was refused, and how to fix it. Plain steps for iPhone and Android (installed app
// included). Shared by sign-in and the count screen.

export type GeoBlockedReason = "OUTSIDE" | "DENIED" | "UNAVAILABLE";

function geoKey(reason: GeoBlockedReason, detail: string | null) {
  if (reason === "OUTSIDE") return "outside";
  if (reason === "DENIED") return "denied";
  if (detail === "POOR_ACCURACY") return "poorAccuracy";
  if (detail === "NOT_CONFIGURED") return "notConfigured";
  return "unavailable";
}

type Platform = "ios" | "android" | "other";

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (ua.includes("Mac") && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}

export function GeoHelp({
  reason,
  detail,
  onRetry,
  counting = false,
  children,
}: {
  reason: GeoBlockedReason;
  detail: string | null;
  onRetry: () => void;
  /** Word it for starting a count instead of signing in. */
  counting?: boolean;
  /** Extra line under the button (sign-in mentions the managers below). */
  children?: ReactNode;
}) {
  const t = useTranslations("login");
  const tc = useTranslations("count");
  const [platform, setPlatform] = useState<Platform>("other");
  useEffect(() => setPlatform(detectPlatform()), []);

  const kind = geoKey(reason, detail);
  const showSteps = kind === "denied" || kind === "unavailable" || kind === "poorAccuracy";
  const iosSteps = ["step1", "step2", "step3", "step4"] as const;
  const androidSteps = ["step1", "step2", "step3"] as const;
  return (
    <section className={styles.geo} role="alert" aria-live="polite">
      <h2 className={styles.title}>{t(`geo.${kind}.title`)}</h2>
      <p>
        {counting && (kind === "outside" || kind === "denied" || kind === "notConfigured") ? tc(`geo.${kind}`) : t(`geo.${kind}.body`)}
      </p>
      {showSteps && (
        <>
          <details className={styles.steps} open={platform !== "android"}>
            <summary>{t("geo.ios.title")}</summary>
            <ol>
              {iosSteps.map((k) => (
                <li key={k}>{t(`geo.ios.${k}`)}</li>
              ))}
            </ol>
          </details>
          <details className={styles.steps} open={platform === "android"}>
            <summary>{t("geo.android.title")}</summary>
            <ol>
              {androidSteps.map((k) => (
                <li key={k}>{t(`geo.android.${k}`)}</li>
              ))}
            </ol>
          </details>
        </>
      )}
      {kind !== "notConfigured" && (
        <button type="button" className={styles.retry} onClick={onRetry}>
          {t("geo.retry")}
        </button>
      )}
      {children}
    </section>
  );
}
