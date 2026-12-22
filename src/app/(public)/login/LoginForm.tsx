"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import { setLocale } from "@/app/actions/locale";
import { initDevice, login } from "./actions";
import type { LoginActionResult } from "./types";
import styles from "./login.module.css";

interface LoginUser {
  id: string;
  name: string;
  role: Role;
}

interface Props {
  users: LoginUser[];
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

export function LoginForm({ users, hasDevice, allowBrowserStaff }: Props) {
  const t = useTranslations("login");
  const router = useRouter();
  const [installed, setInstalled] = useState(false);
  const [selected, setSelected] = useState<LoginUser | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<LoginActionResult | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [shake, setShake] = useState(false);
  const [pending, startTransition] = useTransition();
  const submitting = useRef(false);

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
      leaders: users.filter((u) => u.role !== "STAFF"),
      staff: users.filter((u) => u.role === "STAFF"),
    }),
    [users],
  );

  const choose = (user: LoginUser) => {
    setSelected(user);
    setPin("");
    setError(null);
    setLockedUntil(null);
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
          const result = await login(user.id, digits, installed);
          // A successful login redirects, so reaching this line means it failed.
          if (result && !result.ok) {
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
          submitting.current = false;
        }
      });
    },
    [installed],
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

  const switchLanguage = (locale: "en" | "es") => {
    startTransition(async () => {
      await setLocale(locale);
      router.refresh();
    });
  };

  const message = (() => {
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
            {users.length === 0 && <p className={styles.empty}>{t("noUsers")}</p>}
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

        {selected && (
          <button type="button" className={styles.back} onClick={back}>
            {t("back")}
          </button>
        )}

        <footer className={styles.footer}>
          <span>{t("language")}:</span>
          <button type="button" className={styles.lang} onClick={() => switchLanguage("en")}>
            English
          </button>
          <button type="button" className={styles.lang} onClick={() => switchLanguage("es")}>
            Español
          </button>
        </footer>
      </div>
    </main>
  );
}
