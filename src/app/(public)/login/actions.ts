"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ensureDeviceCookie } from "@/lib/auth/device";
import { attemptLogin, locateForLoginGrid } from "@/lib/auth/login";
import { setSessionCookie } from "@/lib/auth/session";
import { isLocale } from "@/i18n/config";
import { writeLocaleCookie } from "@/i18n/cookie";
import type { LoginActionResult } from "./types";

/**
 * Make sure this browser or installed app has a `device` cookie. Called once when the login
 * page opens, so the cookie is created inside the installed app (iOS keeps a separate cookie
 * jar for it) before anyone signs in.
 */
export async function initDevice(): Promise<void> {
  await ensureDeviceCookie();
}

/**
 * The login screen's location check, run before any staff name is shown. The browser sends what the
 * phone reported; the server decides. Staff names come back only when the answer is OK.
 * Never returns the distance, the radius or the store location.
 */
export async function checkLocation(
  geo: unknown,
): Promise<{ reason: "OK" | "OUTSIDE" | "DENIED" | "UNAVAILABLE"; detail: string | null; staff: { id: string; name: string; role: "STAFF" }[] }> {
  try {
    const result = await locateForLoginGrid(geo);
    return {
      reason: result.reason,
      detail: result.detail,
      staff: result.staff.map((u) => ({ id: u.id, name: u.name, role: "STAFF" as const })),
    };
  } catch (err) {
    console.error("checkLocation failed", err);
    return { reason: "UNAVAILABLE", detail: null, staff: [] };
  }
}

/**
 * Sign in. On success: sets the session cookie, applies the user's language, and redirects.
 * On failure: returns a result the form turns into a message. `installed` comes from the
 * browser and cannot be verified by the server (see docs/SPRINT_PLAN.md). `geo` is the phone's
 * location reading; the server judges it and never trusts a client verdict.
 */
export async function login(userId: string, pin: string, installed: boolean, geo: unknown): Promise<LoginActionResult> {
  if (typeof userId !== "string" || userId.length === 0 || userId.length > 64) return { ok: false, code: "INVALID_CREDENTIALS" };
  if (typeof pin !== "string" || pin.length > 8) return { ok: false, code: "INVALID_CREDENTIALS" };

  let result;
  try {
    const { deviceIdHash } = await ensureDeviceCookie();
    const userAgent = (await headers()).get("user-agent");
    result = await attemptLogin({ userId, pin, deviceIdHash, installed: installed === true, userAgent, geo });
  } catch (err) {
    console.error("login failed", err);
    return { ok: false, code: "ERROR" };
  }

  if (!result.ok) {
    switch (result.code) {
      case "WRONG_PIN":
        return { ok: false, code: "WRONG_PIN", attemptsLeft: result.attemptsLeft };
      case "LOCKED":
        return { ok: false, code: "LOCKED", lockedUntil: result.lockedUntil?.toISOString() ?? null };
      case "GEO_BLOCKED":
        return { ok: false, code: "GEO_BLOCKED", reason: result.reason, detail: result.detail };
      default:
        return { ok: false, code: result.code };
    }
  }

  await setSessionCookie(result.token, result.expiresAt);
  if (isLocale(result.user.locale)) await writeLocaleCookie(result.user.locale);
  redirect("/");
}
