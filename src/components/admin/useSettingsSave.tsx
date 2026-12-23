"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ActionResult } from "@/lib/admin/action";
import type { Issue, IssueCode } from "@/lib/admin/product-rules";
import { useActivityHeartbeat } from "./useActivityHeartbeat";
import form from "./form.module.css";

// The save/banner/conflict plumbing the three settings forms share. `call` runs the server action with the
// version the screen loaded; the hook keeps the newest version so a second save does not conflict with the first.
export function useSettingsSave(initialVersion: string, call: (version: string) => Promise<ActionResult<{ version: string }>>) {
  const t = useTranslations("admin");
  const ts = useTranslations("settings");
  const router = useRouter();
  const [version, setVersion] = useState(initialVersion);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [banner, setBanner] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [expired, setExpired] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  useActivityHeartbeat(useCallback(() => setExpired(true), []));

  const save = (onSaved: () => void) => {
    if (busy.current) return;
    busy.current = true;
    setBanner(null);
    startTransition(async () => {
      try {
        const r = await call(version);
        if (!r.ok) {
          if (r.code === "CONFLICT") setConflict(true);
          else if (r.code === "UNAUTHORIZED") setExpired(true);
          else if (r.code === "INVALID") {
            setIssues(r.issues ?? []);
            setBanner({ kind: "error", text: t("review.fixFirst") });
          } else setBanner({ kind: "error", text: t(`error.${r.code}`) });
          return;
        }
        setVersion(r.data.version);
        setIssues([]);
        setBanner({ kind: "info", text: ts("saved") });
        onSaved();
        router.refresh();
      } catch {
        setBanner({ kind: "error", text: t("error.ERROR") });
      } finally {
        busy.current = false;
      }
    });
  };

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

  return { save, pending, banner, conflict, expired, disabled: pending || conflict || expired, Err, bad, reload: () => router.refresh() };
}
