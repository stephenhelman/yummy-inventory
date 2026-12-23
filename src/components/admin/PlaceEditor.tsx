"use client";

import Link from "next/link";
import { useCallback, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { createLocation, createSupplier, updateLocation, updateSupplier } from "@/app/(app)/admin/actions";
import { SUPPLIER_KINDS, type LocationFormState, type SupplierFormState } from "@/lib/admin/place-rules";
import type { Issue, IssueCode } from "@/lib/admin/product-rules";
import type { ActionResult } from "@/lib/admin/action";
import { useActivityHeartbeat } from "./useActivityHeartbeat";
import form from "./form.module.css";
import styles from "./review.module.css";

// Add or edit one location or one supplier. Small forms, so one component with the fields that differ switched by `kind`.

type Props =
  | { kind: "location"; mode: "create"; initial: LocationFormState }
  | { kind: "location"; mode: "edit"; id: string; version: string; initial: LocationFormState }
  | { kind: "supplier"; mode: "create"; initial: SupplierFormState }
  | { kind: "supplier"; mode: "edit"; id: string; version: string; initial: SupplierFormState };

type State = Record<string, string | boolean>;

export function PlaceEditor(props: Props) {
  const t = useTranslations("admin");
  const router = useRouter();
  const uid = useId();
  const { kind, mode } = props;
  const [value, setValue] = useState<State>({ ...props.initial });
  const [saved, setSaved] = useState<State>({ ...props.initial });
  const [version, setVersion] = useState(props.mode === "edit" ? props.version : "");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  useActivityHeartbeat(useCallback(() => setExpired(true), []));

  const listHref = kind === "location" ? "/admin/locations" : "/admin/suppliers";
  const set = (key: string, v: string | boolean) => setValue((prev) => ({ ...prev, [key]: v }));
  const dirty = JSON.stringify(value) !== JSON.stringify(saved);
  const codesFor = (field: Issue["field"]): IssueCode[] => issues.filter((i) => i.field === field).map((i) => i.code);
  const Err = ({ field }: { field: Issue["field"] }) => {
    const codes = codesFor(field);
    return codes.length === 0 ? null : (
      <p className={form.error} role="alert">
        {codes.map((c) => t(`issue.${c}`)).join(" ")}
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
        let r: ActionResult<unknown>;
        if (props.mode === "create") r = await (kind === "location" ? createLocation({ form: value }) : createSupplier({ form: value }));
        else if (kind === "location") r = await updateLocation({ locationId: props.id, version, form: value });
        else r = await updateSupplier({ supplierId: props.id, version, form: value });
        if (!r.ok) return fail(r);
        if (props.mode === "create") {
          router.push(listHref);
          return;
        }
        setVersion((r.data as { version: string }).version);
        setSaved(value);
        setIssues([]);
        setBanner({ kind: "info", text: t("places.saved") });
        router.refresh();
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

  const disabled = pending || conflict || expired;
  const title = mode === "create" ? t(`places.${kind}.newTitle`) : String(props.initial.name);

  return (
    <div className={styles.screen}>
      <header className={styles.top}>
        <Link href={listHref} className={styles.close}>
          {t(`places.${kind}.back`)}
        </Link>
        <h1 className={styles.title}>{title}</h1>
      </header>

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

      <div className={form.form}>
        <fieldset className={form.group} disabled={disabled}>
          <div className={form.field}>
            <label htmlFor={`${uid}-name`}>{t("form.name")}</label>
            <input id={`${uid}-name`} className={`${form.input} ${bad("name")}`} value={String(value.name)} onChange={(e) => set("name", e.target.value)} autoComplete="off" />
            <Err field="name" />
          </div>

          {kind === "location" && (
            <div className={form.field}>
              <label htmlFor={`${uid}-nameEs`}>{t("form.nameEs")}</label>
              <input id={`${uid}-nameEs`} className={`${form.input} ${bad("nameEs")}`} value={String(value.nameEs)} onChange={(e) => set("nameEs", e.target.value)} autoComplete="off" />
              <p className={form.hint}>{t("form.nameEsHint")}</p>
              <Err field="nameEs" />
            </div>
          )}

          {kind === "supplier" && (
            <>
              <div className={form.field}>
                <span className={form.legend}>{t("places.supplier.kind")}</span>
                <div className={form.stack} role="radiogroup" aria-label={t("places.supplier.kind")}>
                  {SUPPLIER_KINDS.map((k) => (
                    <label key={k} className={value.kind === k ? `${form.choice} ${form.choiceOn}` : form.choice}>
                      <input type="radio" name={`${uid}-kind`} value={k} checked={value.kind === k} onChange={() => set("kind", k)} />
                      <span className={form.choiceTitle}>{t(`places.supplier.kindOption.${k}.title`)}</span>
                      <span className={form.choiceText}>{t(`places.supplier.kindOption.${k}.text`)}</span>
                    </label>
                  ))}
                </div>
                <Err field="kind" />
              </div>
              <div className={form.field}>
                <label htmlFor={`${uid}-notes`}>{t("form.notes")}</label>
                <textarea id={`${uid}-notes`} className={`${form.input} ${form.textarea} ${bad("notes")}`} rows={4} value={String(value.notes)} onChange={(e) => set("notes", e.target.value)} />
                <p className={form.hint}>{t("places.supplier.notesHint")}</p>
                <Err field="notes" />
              </div>
            </>
          )}

          {mode === "edit" && (
            <>
              <label className={form.switchRow}>
                <input type="checkbox" checked={value.active === true} onChange={(e) => set("active", e.target.checked)} />
                <span>
                  <span className={form.choiceTitle}>{value.active ? t("form.activeOn") : t("form.activeOff")}</span>
                  <span className={form.choiceText}>{t(`places.${kind}.activeHint`)}</span>
                </span>
              </label>
              <Err field="active" />
            </>
          )}
        </fieldset>
      </div>

      <div className={styles.barWrap}>
        {banner && (
          <p className={banner.kind === "error" ? styles.bannerError : styles.bannerInfo} role={banner.kind === "error" ? "alert" : "status"}>
            {banner.text}
          </p>
        )}
        <div className={styles.bar} style={{ gridTemplateColumns: "1fr" }}>
          <button type="button" className={styles.primary} onClick={save} disabled={disabled || (mode === "edit" && !dirty)}>
            {pending ? t("review.saving") : mode === "create" ? t(`places.${kind}.create`) : t("products.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
