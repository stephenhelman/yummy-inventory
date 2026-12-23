"use client";

import Link from "next/link";
import { useCallback, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Role } from "@/generated/prisma/client";
import { createUser, updateUser } from "@/app/(app)/admin/actions";
import { pinLengthFor } from "@/lib/auth/pin-rules";
import { USER_LOCALES, pinLengthChanges, type UserFormState } from "@/lib/admin/user-rules";
import type { Issue, IssueCode } from "@/lib/admin/product-rules";
import type { ActionResult } from "@/lib/admin/action";
import { PinInput } from "./PinInput";
import { useActivityHeartbeat } from "./useActivityHeartbeat";
import form from "./form.module.css";
import styles from "./review.module.css";

type Props =
  | { mode: "create"; initial: UserFormState; roles: Role[] }
  | { mode: "edit"; id: string; version: string; initial: UserFormState; roles: Role[]; isSelf: boolean; originalRole: Role };

export function UserForm(props: Props) {
  const t = useTranslations("admin");
  const router = useRouter();
  const uid = useId();
  const { mode, roles } = props;
  const [value, setValue] = useState<UserFormState>(props.initial);
  const [saved, setSaved] = useState<UserFormState>(props.initial);
  const [version, setVersion] = useState(props.mode === "edit" ? props.version : "");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  useActivityHeartbeat(useCallback(() => setExpired(true), []));

  const isSelf = props.mode === "edit" && props.isSelf;
  const role = value.role as Role;
  const roleLocked = mode === "edit" && (isSelf || roles.length < 2);
  const needsPin = mode === "create" || (props.mode === "edit" && role !== props.originalRole && pinLengthChanges(props.originalRole, role));
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  const set = <K extends keyof UserFormState>(key: K, v: UserFormState[K]) => setValue((prev) => ({ ...prev, [key]: v }));

  const codesFor = (field: Issue["field"]): IssueCode[] => issues.filter((i) => i.field === field).map((i) => i.code);
  const Err = ({ field }: { field: Issue["field"] }) => {
    const codes = codesFor(field);
    return codes.length === 0 ? null : (
      <p className={form.error} role="alert">
        {codes.map((c) => t(`issue.${c}`, { digits: pinLengthFor(role) })).join(" ")}
      </p>
    );
  };
  const bad = (field: Issue["field"]) => (codesFor(field).length > 0 ? form.inputBad : "");

  const fail = (r: Extract<ActionResult<unknown>, { ok: false }>) => {
    if (r.code === "CONFLICT") setConflict(true);
    else if (r.code === "UNAUTHORIZED") setExpired(true);
    else if (r.code === "INVALID") {
      setIssues(r.issues ?? []);
      setBanner({ kind: "error", text: t("review.fixFirst") });
    } else setBanner({ kind: "error", text: t(`error.${r.code}`) });
  };

  const save = () => {
    if (busy.current) return;
    busy.current = true;
    setBanner(null);
    startTransition(async () => {
      try {
        if (props.mode === "create") {
          const r = await createUser({ form: value });
          if (!r.ok) return fail(r);
          router.push("/admin/users");
          return;
        }
        const r = await updateUser({ userId: props.id, version, form: value });
        if (!r.ok) return fail(r);
        const next = { ...value, pin: "" };
        setVersion(r.data.version);
        setValue(next);
        setSaved(next);
        setIssues([]);
        setBanner({ kind: "info", text: t("users.saved") });
        router.refresh();
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  const disabled = pending || conflict || expired;

  return (
    <div className={form.form}>
      {conflict && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.CONFLICT")}</p>
          <button type="button" className={styles.secondary} onClick={() => router.refresh()}>
            {t("review.reload")}
          </button>
        </div>
      )}
      {expired && (
        <div className={styles.conflict} role="alert">
          <p>{t("error.UNAUTHORIZED")}</p>
          <a className={styles.secondary} href="/login">
            {t("review.signIn")}
          </a>
        </div>
      )}

      <fieldset className={form.group} disabled={disabled}>
        <div className={form.field}>
          <label htmlFor={`${uid}-name`}>{t("users.name")}</label>
          <input id={`${uid}-name`} className={`${form.input} ${bad("name")}`} value={value.name} onChange={(e) => set("name", e.target.value)} autoComplete="off" />
          <p className={form.hint}>{t("users.nameHint")}</p>
          <Err field="name" />
        </div>
      </fieldset>

      <fieldset className={form.group} disabled={disabled || roleLocked}>
        <legend className={form.legend}>{t("users.role")}</legend>
        <div className={form.stack} role="radiogroup" aria-label={t("users.role")}>
          {(roleLocked ? [role] : roles).map((r) => (
            <label key={r} className={value.role === r ? `${form.choice} ${form.choiceOn}` : form.choice}>
              <input type="radio" name={`${uid}-role`} value={r} checked={value.role === r} onChange={() => set("role", r)} />
              <span className={form.choiceTitle}>{t(`users.roleOption.${r}.title`)}</span>
              <span className={form.choiceText}>{t(`users.roleOption.${r}.text`)}</span>
            </label>
          ))}
        </div>
        {roleLocked && <p className={form.hint}>{t(isSelf ? "users.roleSelf" : "users.roleOwnerOnly")}</p>}
        <Err field="role" />
      </fieldset>

      <fieldset className={form.group} disabled={disabled}>
        <legend className={form.legend}>{t("users.language")}</legend>
        <div className={form.segmented} role="radiogroup" aria-label={t("users.language")}>
          {USER_LOCALES.map((l) => (
            <label key={l} className={value.locale === l ? `${form.segment} ${form.segmentOn}` : form.segment}>
              <input type="radio" name={`${uid}-locale`} value={l} checked={value.locale === l} onChange={() => set("locale", l)} />
              {t(`users.localeOption.${l}`)}
            </label>
          ))}
        </div>
        <Err field="locale" />
      </fieldset>

      {needsPin && (
        <fieldset className={form.group} disabled={disabled}>
          <div className={form.field}>
            <label htmlFor={`${uid}-pin`}>{mode === "create" ? t("users.pin") : t("users.pinForRole")}</label>
            <PinInput id={`${uid}-pin`} className={`${form.input} ${bad("pin")}`} value={value.pin} onChange={(v) => set("pin", v)} length={pinLengthFor(role)} autoComplete="new-password" />
            <p className={form.hint}>{t("users.pinHint", { digits: pinLengthFor(role) })}</p>
            <Err field="pin" />
          </div>
        </fieldset>
      )}

      {mode === "edit" && (
        <fieldset className={form.group} disabled={disabled || isSelf}>
          <label className={form.switchRow}>
            <input type="checkbox" checked={value.active} onChange={(e) => set("active", e.target.checked)} />
            <span>
              <span className={form.choiceTitle}>{value.active ? t("users.activeOn") : t("users.activeOff")}</span>
              <span className={form.choiceText}>{isSelf ? t("users.activeSelf") : t("users.activeHint")}</span>
            </span>
          </label>
          <Err field="active" />
        </fieldset>
      )}

      <div className={styles.barWrap}>
        {banner && (
          <p className={banner.kind === "error" ? styles.bannerError : styles.bannerInfo} role={banner.kind === "error" ? "alert" : "status"}>
            {banner.text}
          </p>
        )}
        <div className={styles.bar} style={{ gridTemplateColumns: "1fr" }}>
          <button type="button" className={styles.primary} onClick={save} disabled={disabled || (mode === "edit" && !dirty)}>
            {pending ? t("review.saving") : mode === "create" ? t("users.create") : t("products.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
