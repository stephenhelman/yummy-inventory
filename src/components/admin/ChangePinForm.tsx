"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { changeMyPin } from "@/app/(app)/admin/actions";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import type { Issue, IssueCode } from "@/lib/admin/product-rules";
import { PinInput } from "./PinInput";
import form from "./form.module.css";
import review from "./review.module.css";

export function ChangePinForm({ role }: { role: Role }) {
  const t = useTranslations("admin");
  const uid = useId();
  const digits = pinLengthFor(role);
  const [currentPin, setCurrent] = useState("");
  const [newPin, setNew] = useState("");
  const [confirmPin, setConfirm] = useState("");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);

  const codes = (field: Issue["field"]): IssueCode[] => issues.filter((i) => i.field === field).map((i) => i.code);
  const Err = ({ field }: { field: Issue["field"] }) =>
    codes(field).length === 0 ? null : (
      <p className={form.error} role="alert">
        {codes(field).map((c) => t(`issue.${c}`, { digits })).join(" ")}
      </p>
    );
  const bad = (field: Issue["field"]) => (codes(field).length > 0 ? form.inputBad : "");

  const ready = currentPin.length === digits && newPin.length === digits && confirmPin.length === digits;

  const save = () => {
    if (busy.current) return;
    busy.current = true;
    setBanner(null);
    setIssues([]);
    startTransition(async () => {
      try {
        const r = await changeMyPin({ currentPin, newPin, confirmPin });
        if (!r.ok) {
          if (r.code === "INVALID") {
            setIssues(r.issues ?? []);
            setBanner({ kind: "error", text: t("review.fixFirst") });
          } else setBanner({ kind: "error", text: t(`error.${r.code}`) });
          return;
        }
        setCurrent("");
        setNew("");
        setConfirm("");
        setBanner({ kind: "info", text: t("pin.changed") });
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  return (
    <div className={form.form}>
      <fieldset className={form.group} disabled={pending}>
        <div className={form.field}>
          <label htmlFor={`${uid}-cur`}>{t("pin.current")}</label>
          <PinInput id={`${uid}-cur`} className={`${form.input} ${bad("currentPin")}`} value={currentPin} onChange={setCurrent} length={digits} autoComplete="current-password" />
          <Err field="currentPin" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-new`}>{t("pin.new")}</label>
          <PinInput id={`${uid}-new`} className={`${form.input} ${bad("newPin")}`} value={newPin} onChange={setNew} length={digits} autoComplete="new-password" />
          <p className={form.hint}>{t("users.pinHint", { digits })}</p>
          <Err field="newPin" />
        </div>
        <div className={form.field}>
          <label htmlFor={`${uid}-confirm`}>{t("pin.confirm")}</label>
          <PinInput id={`${uid}-confirm`} className={`${form.input} ${bad("confirmPin")}`} value={confirmPin} onChange={setConfirm} length={digits} autoComplete="new-password" />
          <Err field="confirmPin" />
        </div>
      </fieldset>
      {banner && (
        <p className={banner.kind === "error" ? review.bannerError : review.bannerInfo} role={banner.kind === "error" ? "alert" : "status"}>
          {banner.text}
        </p>
      )}
      <button type="button" className={review.primary} onClick={save} disabled={pending || !ready}>
        {pending ? t("review.saving") : t("pin.save")}
      </button>
    </div>
  );
}
