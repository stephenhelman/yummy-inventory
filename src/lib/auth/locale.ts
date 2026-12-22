import { isLocale, type Locale } from "@/i18n/config";
import type { DbClient } from "./audit";

/** Save the user's language. The cookie is written separately by the server action. */
export async function saveUserLocale(client: DbClient, userId: string, locale: string): Promise<Locale> {
  if (!isLocale(locale)) throw new Error(`Unsupported locale: ${locale}`);
  await client.user.update({ where: { id: userId }, data: { locale } });
  return locale;
}
