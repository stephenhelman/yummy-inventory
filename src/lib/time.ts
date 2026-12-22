import { formatInTimeZone, fromZonedTime, toZonedTime } from "date-fns-tz";

/** All business times are in the store's time zone (El Paso is Mountain time). */
export const STORE_TZ = "America/Denver";

/** Format an instant (UTC Date) as store-local text, e.g. "yyyy-MM-dd HH:mm". */
export function formatStore(date: Date, pattern: string, tz: string = STORE_TZ): string {
  return formatInTimeZone(date, tz, pattern);
}

/** Convert store-local wall-clock parts into the UTC instant they represent. */
export function fromStoreLocal(
  year: number,
  month: number, // 1-12
  day: number,
  hour = 0,
  minute = 0,
  tz: string = STORE_TZ,
): Date {
  const local = new Date(year, month - 1, day, hour, minute, 0, 0);
  return fromZonedTime(local, tz);
}

/** UTC instant of 00:00 store time on the store-local day containing `date`. */
export function startOfStoreDay(date: Date, tz: string = STORE_TZ): Date {
  const z = toZonedTime(date, tz);
  return fromStoreLocal(z.getFullYear(), z.getMonth() + 1, z.getDate(), 0, 0, tz);
}

/** UTC instant of 00:00 store time on the first day of the store-local week (0 = Sunday). */
export function startOfStoreWeek(date: Date, weekStartsOn = 0, tz: string = STORE_TZ): Date {
  const z = toZonedTime(date, tz);
  const diff = (z.getDay() - weekStartsOn + 7) % 7;
  return fromStoreLocal(z.getFullYear(), z.getMonth() + 1, z.getDate() - diff, 0, 0, tz);
}
