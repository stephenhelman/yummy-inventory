"use server";

import { db } from "@/lib/db";
import { getAuth } from "@/lib/auth/guard";
import { saveUserLocale } from "@/lib/auth/locale";
import { isLocale } from "@/i18n/config";
import { writeLocaleCookie } from "@/i18n/cookie";

/**
 * Switch language. Always sets the `locale` cookie. When signed in, also saves it on the user,
 * so the choice follows them to other devices. Works on the public login page too.
 */
export async function setLocale(locale: string): Promise<{ ok: boolean }> {
  if (!isLocale(locale)) return { ok: false };
  await writeLocaleCookie(locale);
  const user = await getAuth();
  if (user) await saveUserLocale(db, user.id, locale);
  return { ok: true };
}
