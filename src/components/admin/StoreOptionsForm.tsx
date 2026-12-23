"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { saveStoreOptions } from "@/app/(app)/admin/actions";
import { SaveBar, SettingsNotices } from "./SettingsNotices";
import { useSettingsSave } from "./useSettingsSave";
import form from "./form.module.css";

export function StoreOptionsForm({ version, showParToStaff }: { version: string; showParToStaff: boolean }) {
  const t = useTranslations("settings.store");
  const ts = useTranslations("settings");
  const [on, setOn] = useState(showParToStaff);
  const [saved, setSaved] = useState(showParToStaff);
  const s = useSettingsSave(version, (v) => saveStoreOptions({ version: v, form: { showParToStaff: on } }));

  return (
    <div className={form.form}>
      <SettingsNotices conflict={s.conflict} expired={s.expired} onReload={s.reload} />
      <fieldset className={form.group} disabled={s.disabled}>
        <label className={form.switchRow}>
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span>
            <span className={form.choiceTitle}>{t("showPar")}</span>
            <span className={form.choiceText}>{on ? t("showParOn") : t("showParOff")}</span>
          </span>
        </label>
        <s.Err field="showParToStaff" />
      </fieldset>
      <SaveBar banner={s.banner} pending={s.pending} disabled={s.disabled || on === saved} label={ts("save")} onSave={() => s.save(() => setSaved(on))} />
    </div>
  );
}
