"use server";

import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getAuth } from "@/lib/auth/guard";
import { cookieSecure } from "@/lib/auth/env";
import { saveUserLocale } from "@/lib/auth/locale";
import { isLocale, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/i18n/config";

/**
 * Switch language. Always sets the `locale` cookie. When signed in, also saves it on the user,
 * so the choice follows them to other devices. Works on the public login page too.
 */
export async function setLocale(locale: string): Promise<{ ok: boolean }> {
  if (!isLocale(locale)) return { ok: false };

  (await cookies()).set(LOCALE_COOKIE, locale, {
    httpOnly: false,
    secure: cookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
  });

  const user = await getAuth();
  if (user) await saveUserLocale(db, user.id, locale);
  return { ok: true };
}
