"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { saveStoreGeo } from "@/app/(app)/admin/actions";
import { captureLocation } from "@/lib/geo/client";
import { MAX_ACCURACY_METERS, MAX_RADIUS_METERS, MIN_RADIUS_METERS, type GeoFormState } from "@/lib/admin/settings-rules";
import { SaveBar, SettingsNotices } from "./SettingsNotices";
import { useSettingsSave } from "./useSettingsSave";
import form from "./form.module.css";
import styles from "./settings.module.css";

// The Owner's "where is the shop" screen. "Use my current location" asks the phone, shows how exact the reading is,
// and refuses to use one worse than MAX_ACCURACY_METERS. The server repeats that check (a screen alone is not a rule).
type Capture =
  | { state: "idle" }
  | { state: "locating" }
  | { state: "ok"; meters: number }
  | { state: "poor"; meters: number }
  | { state: "denied" | "unavailable" | "timeout" };

export function GeoForm({ version, initial }: { version: string; initial: GeoFormState }) {
  const t = useTranslations("settings.location");
  const tl = useTranslations("login.geo");
  const uid = useId();
  const [value, setValue] = useState<GeoFormState>(initial);
  const [saved, setSaved] = useState<GeoFormState>(initial);
  const [cap, setCap] = useState<Capture>({ state: "idle" });
  const asking = useRef(false);
  const s = useSettingsSave(version, (v) => saveStoreGeo({ version: v, form: value }));
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);

  const typeCoordinate = (key: "lat" | "lng", v: string) => {
    // Typing replaces a device reading, so the accuracy it came with no longer applies.
    setValue((prev) => ({ ...prev, [key]: v, source: "typed", accuracy: "", readingAt: "" }));
    if (cap.state === "ok" || cap.state === "poor") setCap({ state: "idle" });
  };

  const useMyLocation = async () => {
    if (asking.current) return;
    asking.current = true;
    setCap({ state: "locating" });
    try {
      const r = await captureLocation();
      if (r.kind === "error") {
        setCap({ state: r.error === "DENIED" ? "denied" : r.error === "TIMEOUT" ? "timeout" : "unavailable" });
        return;
      }
      const meters = Math.round(r.accuracy);
      if (r.accuracy > MAX_ACCURACY_METERS) {
        setCap({ state: "poor", meters });
        return;
      }
      setValue((prev) => ({
        ...prev,
        lat: r.lat.toFixed(6),
        lng: r.lng.toFixed(6),
        source: "device",
        accuracy: String(r.accuracy),
        readingAt: String(r.timestamp),
      }));
      setCap({ state: "ok", meters });
    } finally {
      asking.current = false;
    }
  };

  const showHelp = cap.state === "denied" || cap.state === "unavailable" || cap.state === "timeout";

  return (
    <div className={form.form}>
      <SettingsNotices conflict={s.conflict} expired={s.expired} onReload={s.reload} />

      <section className={styles.panel} aria-live="polite">
        <h2 className={styles.panelTitle}>{t("saved")}</h2>
        <p className={styles.panelText}>
          {initial.lat && initial.lng ? t("current", { lat: initial.lat, lng: initial.lng, radius: initial.radius }) : t("none")}
        </p>
      </section>

      <fieldset className={form.group} disabled={s.disabled}>
        <p className={form.hint}>{t("stand")}</p>
        <button type="button" className={styles.locate} onClick={useMyLocation} disabled={cap.state === "locating"}>
          {cap.state === "locating" ? t("locating") : cap.state === "idle" || cap.state === "ok" ? t("use") : t("tryAgain")}
        </button>
        {cap.state === "ok" && <p className={styles.good} role="status">{t("reading", { meters: cap.meters })}</p>}
        {cap.state === "poor" && <p className={form.warn} role="alert">{t("readingPoor", { meters: cap.meters })}</p>}
        {cap.state === "denied" && <p className={form.warn} role="alert">{t("denied")}</p>}
        {cap.state === "unavailable" && <p className={form.warn} role="alert">{t("unavailable")}</p>}
        {cap.state === "timeout" && <p className={form.warn} role="alert">{t("timeout")}</p>}
        <s.Err field="accuracy" />
        {showHelp && (
          <details className={styles.help} open>
            <summary>{t("help")}</summary>
            <h3>{tl("ios.title")}</h3>
            <ol>
              <li>{tl("ios.step1")}</li>
              <li>{tl("ios.step2")}</li>
              <li>{tl("ios.step3")}</li>
              <li>{tl("ios.step4")}</li>
            </ol>
            <h3>{tl("android.title")}</h3>
            <ol>
              <li>{tl("android.step1")}</li>
              <li>{tl("android.step2")}</li>
              <li>{tl("android.step3")}</li>
            </ol>
          </details>
        )}

        <div className={form.field}>
          <label htmlFor={`${uid}-lat`}>{t("lat")}</label>
          <input id={`${uid}-lat`} className={`${form.input} ${s.bad("lat")}`} value={value.lat} onChange={(e) => typeCoordinate("lat", e.target.value)} inputMode="decimal" autoComplete="off" />
          <s.Err field="lat" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-lng`}>{t("lng")}</label>
          <input id={`${uid}-lng`} className={`${form.input} ${s.bad("lng")}`} value={value.lng} onChange={(e) => typeCoordinate("lng", e.target.value)} inputMode="decimal" autoComplete="off" />
          <p className={form.hint}>{t("manualHint")}</p>
          <s.Err field="lng" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-radius`}>{t("radius")}</label>
          <input
            id={`${uid}-radius`}
            className={`${form.input} ${s.bad("radius")}`}
            value={value.radius}
            onChange={(e) => setValue((prev) => ({ ...prev, radius: e.target.value }))}
            inputMode="numeric"
            autoComplete="off"
            aria-describedby={`${uid}-radius-hint`}
          />
          <p id={`${uid}-radius-hint`} className={form.hint}>
            {t("radiusHint")} ({MIN_RADIUS_METERS}–{MAX_RADIUS_METERS} m)
          </p>
          <s.Err field="radius" />
        </div>
      </fieldset>

      <SaveBar banner={s.banner} pending={s.pending} disabled={s.disabled || !dirty} label={t("save")} onSave={() => s.save(() => setSaved(value))} />
    </div>
  );
}
