import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { getAuth } from "@/lib/auth/guard";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { defaultLocale, isLocale, LOCALE_COOKIE } from "./config";

// No locale in the URL. Order: the signed-in user's locale, then the `locale` cookie, then "en".
// The user lookup happens only when a session cookie exists, and it is the same cached
// lookup the guard uses, so it adds no extra query.
export default getRequestConfig(async () => {
  const jar = await cookies();

  let locale = defaultLocale;
  const cookieLocale = jar.get(LOCALE_COOKIE)?.value;
  if (isLocale(cookieLocale)) locale = cookieLocale;

  if (jar.get(SESSION_COOKIE)) {
    const user = await getAuth().catch(() => null);
    if (user && isLocale(user.locale)) locale = user.locale;
  }

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
