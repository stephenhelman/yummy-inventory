"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import { captureLocation } from "@/lib/geo/client";
import type { GeoInput } from "@/lib/geo/fence";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { checkLocation, initDevice, login } from "./actions";
import type { LoginActionResult } from "./types";
import styles from "./login.module.css";

interface LoginUser {
  id: string;
  name: string;
  role: Role;
}

type GeoReason = "OK" | "OUTSIDE" | "DENIED" | "UNAVAILABLE";
type GeoState = { status: "locating" } | { status: "done"; reason: GeoReason; detail: string | null };
type Platform = "ios" | "android" | "other";

/** Which help text to show for a blocked location check. */
function geoKey(reason: GeoReason, detail: string | null): "outside" | "denied" | "poorAccuracy" | "notConfigured" | "unavailable" {
  if (reason === "OUTSIDE") return "outside";
  if (reason === "DENIED") return "denied";
  if (detail === "POOR_ACCURACY") return "poorAccuracy";
  if (detail === "NOT_CONFIGURED") return "notConfigured";
  return "unavailable";
}

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (ua.includes("Mac") && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}

interface Props {
  /** Manager and Owner names only. Staff names arrive from checkLocation() once location is verified. */
  leaders: LoginUser[];
  hasDevice: boolean;
  /** Dev/Preview only: STAFF may sign in from a normal browser tab. */
  allowBrowserStaff: boolean;
}

/** True inside an installed Home Screen app (iOS `navigator.standalone`, or display-mode: standalone). */
function detectInstalled(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export function LoginForm({ leaders, hasDevice, allowBrowserStaff }: Props) {
  const t = useTranslations("login");
  const tc = useTranslations("common");
  const [installed, setInstalled] = useState(false);
  const [selected, setSelected] = useState<LoginUser | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<LoginActionResult | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [shake, setShake] = useState(false);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);

  // Location: asked before any staff name is shown. The server decides; staff names only come back when inside.
  const [geo, setGeo] = useState<GeoState>({ status: "locating" });
  const [staff, setStaff] = useState<LoginUser[]>([]);
  const [platform, setPlatform] = useState<Platform>("other");
  const [checking, setChecking] = useState(false);
  const lastInput = useRef<GeoInput | null>(null);
  const fixForPin = useRef<Promise<GeoInput> | null>(null);
  const fixStartedAt = useRef(0);
  const locateRun = useRef(0);

  const locate = useCallback(async () => {
    const run = ++locateRun.current;
    setGeo({ status: "locating" });
    const input = await captureLocation();
    lastInput.current = input;
    let result: Awaited<ReturnType<typeof checkLocation>>;
    try {
      result = await checkLocation(input);
    } catch {
      result = { reason: "UNAVAILABLE", detail: null, staff: [] };
    }
    if (run !== locateRun.current) return; // a newer check is running
    setStaff(result.staff);
    setGeo({ status: "done", reason: result.reason, detail: result.detail });
  }, []);

  useEffect(() => {
    setPlatform(detectPlatform());
    void locate();
  }, [locate]);

  /** A fresh reading for a STAFF login: reuse one taken in the last minute, otherwise capture again. */
  const freshFix = useCallback((force = false) => {
    if (force || !fixForPin.current || Date.now() - fixStartedAt.current > 60_000) {
      fixStartedAt.current = Date.now();
      fixForPin.current = captureLocation();
    }
    return fixForPin.current;
  }, []);

  useEffect(() => {
    setInstalled(detectInstalled());
    // Create the device cookie inside whatever app/browser this is, before anyone signs in.
    if (!hasDevice) void initDevice();
  }, [hasDevice]);

  // Count down a lockout.
  useEffect(() => {
    if (!lockedUntil) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lockedUntil]);

  const lockedMs = lockedUntil ? lockedUntil - now : 0;
  const locked = lockedMs > 0;
  const needsInstall = selected?.role === "STAFF" && !installed && !allowBrowserStaff;
  const length = selected ? pinLengthFor(selected.role) : 4;

  const groups = useMemo(
    () => ({
      leaders,
      staff,
    }),
    [leaders, staff],
  );

  const choose = (user: LoginUser) => {
    setSelected(user);
    setPin("");
    setError(null);
    setLockedUntil(null);
    // Start a fresh reading now, so it is ready by the time the PIN is typed.
    if (user.role === "STAFF") void freshFix(true);
  };

  const back = () => {
    setSelected(null);
    setPin("");
    setError(null);
    setLockedUntil(null);
  };

  const submit = useCallback(
    (user: LoginUser, digits: string) => {
      if (submitting.current) return;
      submitting.current = true;
      startTransition(async () => {
        try {
          // Staff are judged on a fresh reading. Managers and the owner are never fenced, so they use
          // the reading from page load (recorded when the browser gave one) and never wait for a new one.
          let reading: GeoInput | null = lastInput.current;
          if (user.role === "STAFF") {
            setChecking(true);
            reading = await freshFix();
            setChecking(false);
          }
          const result = await login(user.id, digits, installed, reading);
          // A successful login redirects, so reaching this line means it failed.
          if (result && !result.ok && result.code === "GEO_BLOCKED") {
            // Not at the shop (or no good fix). Back to the grid, which re-checks and explains.
            setSelected(null);
            setPin("");
            void locate();
          } else if (result && !result.ok) {
            setError(result);
            setPin("");
            setShake(true);
            window.setTimeout(() => setShake(false), 450);
            if (result.code === "LOCKED") {
              const until = result.lockedUntil ? Date.parse(result.lockedUntil) : Date.now() + 15 * 60_000;
              setLockedUntil(until);
              setNow(Date.now());
            }
          }
        } catch {
          setError({ ok: false, code: "ERROR" });
          setPin("");
        } finally {
          setChecking(false);
          submitting.current = false;
        }
      });
    },
    [installed, freshFix, locate],
  );

  const press = useCallback(
    (digit: string) => {
      if (!selected || pending || locked || needsInstall) return;
      setError(null);
      setPin((current) => (current.length >= length ? current : current + digit));
    },
    [selected, pending, locked, needsInstall, length],
  );

  // Submit as soon as the last digit is in.
  useEffect(() => {
    if (selected && !needsInstall && pin.length === length) submit(selected, pin);
  }, [selected, needsInstall, pin, length, submit]);

  const erase = useCallback(() => {
    if (pending) return;
    setError(null);
    setPin((current) => current.slice(0, -1));
  }, [pending]);

  // Desktop keyboards (managers) can type the PIN.
  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === "Backspace") erase();
      else if (event.key === "Escape") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, press, erase]);

  const message = (() => {
    if (checking) return t("geo.checking");
    if (!error || error.ok) return null;
    switch (error.code) {
      case "WRONG_PIN":
        return t("error.wrongPin", { left: error.attemptsLeft });
      case "LOCKED":
        return t("error.locked", { minutes: Math.max(Math.ceil(lockedMs / 60_000), 1) });
      case "DEVICE_LIMIT":
        return t("error.deviceLimit");
      case "NOT_INSTALLED":
        return t("error.notInstalled");
      case "INVALID_CREDENTIALS":
        return t("error.invalid");
      case "GEO_BLOCKED":
        return t("geo.unavailable.title");
      default:
        return t("error.generic");
    }
  })();

  const roleLabel = (role: Role) => (role === "OWNER" ? t("role.owner") : role === "MANAGER" ? t("role.manager") : t("role.staff"));

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <header className={styles.header}>
          <h1 className={styles.title}>{selected ? t("hello", { name: selected.name }) : t("title")}</h1>
          <p className={styles.subtitle}>{selected ? t("enterPin") : t("chooseName")}</p>
        </header>

        {allowBrowserStaff && !installed && <p className={styles.devBanner}>{t("devBanner")}</p>}

        {!selected && (
          <>
            {geo.status === "locating" && (
              <p className={styles.geoChecking} role="status">
                {t("geo.checking")}
              </p>
            )}
            {geo.status === "done" && geo.reason !== "OK" && (
              <GeoHelp
                kind={geoKey(geo.reason, geo.detail)}
                platform={platform}
                hasLeaders={leaders.length > 0}
                onRetry={() => void locate()}
                t={t}
              />
            )}
            {geo.status === "done" && leaders.length === 0 && staff.length === 0 && geo.reason === "OK" && (
              <p className={styles.empty}>{t("noUsers")}</p>
            )}
            {groups.leaders.length > 0 && (
              <ul className={styles.grid}>
                {groups.leaders.map((u) => (
                  <li key={u.id}>
                    <button type="button" className={styles.nameButton} onClick={() => choose(u)}>
                      <span className={styles.name}>{u.name}</span>
                      <span className={styles.role}>{roleLabel(u.role)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {groups.staff.length > 0 && (
              <ul className={styles.grid}>
                {groups.staff.map((u) => (
                  <li key={u.id}>
                    <button type="button" className={styles.nameButton} onClick={() => choose(u)}>
                      <span className={styles.name}>{u.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {selected && needsInstall && (
          <div className={styles.install} role="alert">
            <h2 className={styles.installTitle}>{t("install.title")}</h2>
            <p>{t("install.body")}</p>
            <a className={styles.installLink} href="/install">
              {t("install.link")}
            </a>
          </div>
        )}

        {selected && !needsInstall && (
          <div className={shake ? `${styles.pad} ${styles.shake}` : styles.pad}>
            <div className={styles.dots} role="status" aria-label={t("pinProgress", { entered: pin.length, total: length })}>
              {Array.from({ length }, (_, i) => (
                <span key={i} className={i < pin.length ? `${styles.dot} ${styles.dotFilled}` : styles.dot} />
              ))}
            </div>
            <p className={styles.message} role="alert" aria-live="assertive">
              {message}
            </p>
            <div className={styles.keys}>
              {KEYS.map((k) => (
                <button key={k} type="button" className={styles.key} onClick={() => press(k)} disabled={pending || locked}>
                  {k}
                </button>
              ))}
              <span />
              <button type="button" className={styles.key} onClick={() => press("0")} disabled={pending || locked}>
                0
              </button>
              <button type="button" className={`${styles.key} ${styles.keyQuiet}`} onClick={erase} disabled={pending || pin.length === 0} aria-label={t("delete")}>
                ⌫
              </button>
            </div>
          </div>
        )}

        {selected?.role === "STAFF" && !needsInstall && <p className={styles.notice}>{tc("locationNotice")}</p>}

        {selected && (
          <button type="button" className={styles.back} onClick={back}>
            {t("back")}
          </button>
        )}

        <LanguageSwitch />
      </div>
    </main>
  );
}

/** Why staff names are not shown, and how to fix it. Plain steps for iPhone and Android (installed app included). */
function GeoHelp({
  kind,
  platform,
  hasLeaders,
  onRetry,
  t,
}: {
  kind: "outside" | "denied" | "poorAccuracy" | "notConfigured" | "unavailable";
  platform: Platform;
  hasLeaders: boolean;
  onRetry: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const showSteps = kind === "denied" || kind === "unavailable" || kind === "poorAccuracy";
  const iosSteps = ["step1", "step2", "step3", "step4"] as const;
  const androidSteps = ["step1", "step2", "step3"] as const;
  return (
    <section className={styles.geo} role="alert" aria-live="polite">
      <h2 className={styles.geoTitle}>{t(`geo.${kind}.title`)}</h2>
      <p>{t(`geo.${kind}.body`)}</p>
      {showSteps && (
        <>
          <details className={styles.geoSteps} open={platform !== "android"}>
            <summary>{t("geo.ios.title")}</summary>
            <ol>
              {iosSteps.map((k) => (
                <li key={k}>{t(`geo.ios.${k}`)}</li>
              ))}
            </ol>
          </details>
          <details className={styles.geoSteps} open={platform === "android"}>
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
        <button type="button" className={styles.geoRetry} onClick={onRetry}>
          {t("geo.retry")}
        </button>
      )}
      {hasLeaders && <p className={styles.geoLeaders}>{t("geo.leadersBelow")}</p>}
    </section>
  );
}
