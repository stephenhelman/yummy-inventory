"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { saveReportSettings } from "@/app/(app)/admin/actions";
import { MAX_RECIPIENTS, REPORT_MINUTES, type ReportFormState } from "@/lib/admin/settings-rules";
import { SaveBar, SettingsNotices } from "./SettingsNotices";
import { useSettingsSave } from "./useSettingsSave";
import form from "./form.module.css";

const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

export function ReportsForm({ version, initial, timezone }: { version: string; initial: ReportFormState; timezone: string }) {
  const t = useTranslations("settings.reports");
  const ts = useTranslations("settings");
  const uid = useId();
  const [value, setValue] = useState<ReportFormState>(initial);
  const [saved, setSaved] = useState<ReportFormState>(initial);
  const s = useSettingsSave(version, (v) => saveReportSettings({ version: v, form: value }));
  const set = <K extends keyof ReportFormState>(key: K, v: ReportFormState[K]) => setValue((prev) => ({ ...prev, [key]: v }));
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);

  return (
    <div className={form.form}>
      <SettingsNotices conflict={s.conflict} expired={s.expired} onReload={s.reload} />
      <p className={form.hint}>{t("note")}</p>
      <fieldset className={form.group} disabled={s.disabled}>
        <label className={form.switchRow}>
          <input type="checkbox" checked={value.active} onChange={(e) => set("active", e.target.checked)} />
          <span>
            <span className={form.choiceTitle}>{t("active")}</span>
            <span className={form.choiceText}>{value.active ? t("activeOn") : t("activeOff")}</span>
          </span>
        </label>

        <div className={form.field}>
          <label htmlFor={`${uid}-day`}>{t("day")}</label>
          <select id={`${uid}-day`} className={`${form.input} ${s.bad("sendDay")}`} value={value.sendDay} onChange={(e) => set("sendDay", e.target.value)}>
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <option key={d} value={String(d)}>
                {t(`days.${d}`)}
              </option>
            ))}
          </select>
          <s.Err field="sendDay" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-hour`}>{t("hour")}</label>
          <select id={`${uid}-hour`} className={`${form.input} ${s.bad("sendHour")}`} value={value.sendHour} onChange={(e) => set("sendHour", e.target.value)}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={String(h)}>
                {hourLabel(h)}
              </option>
            ))}
          </select>
          <s.Err field="sendHour" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-minute`}>{t("minute")}</label>
          <select id={`${uid}-minute`} className={`${form.input} ${s.bad("sendMinute")}`} value={value.sendMinute} onChange={(e) => set("sendMinute", e.target.value)}>
            {/* An older saved value that is not on the quarter-hour grid still shows up instead of silently changing. */}
            {[...new Set([...REPORT_MINUTES.map(String), value.sendMinute])].map((m) => (
              <option key={m} value={m}>
                {m.padStart(2, "0")}
              </option>
            ))}
          </select>
          <p className={form.hint}>{t("zone", { zone: timezone })}</p>
          <s.Err field="sendMinute" />
        </div>

        <div className={form.field}>
          <label htmlFor={`${uid}-to`}>{t("recipients")}</label>
          <textarea
            id={`${uid}-to`}
            className={`${form.input} ${form.textarea} ${s.bad("recipients")}`}
            value={value.recipients}
            onChange={(e) => set("recipients", e.target.value)}
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            rows={4}
          />
          <p className={form.hint}>{t("recipientsHint", { max: MAX_RECIPIENTS })}</p>
          <s.Err field="recipients" />
        </div>
      </fieldset>
      <SaveBar banner={s.banner} pending={s.pending} disabled={s.disabled || !dirty} label={ts("save")} onSave={() => s.save(() => setSaved(value))} />
    </div>
  );
}
