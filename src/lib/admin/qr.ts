import qrcode from "qrcode-generator";

// The staff-setup QR sheet (Sprint 4). An installed app cannot be opened from a QR code, so there is ONE code,
// and it points at /install. Generated on the server as an inline SVG: no client JavaScript, nothing fetched.

/** The address staff scan. `origin` is the site's own address ("https://example.com"). Null if it is not a web address. */
export function installUrl(origin: string): string | null {
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return `${u.origin}/install`;
  } catch {
    return null;
  }
}

/** A scalable SVG of the code. Error correction M reads fine from a printed page and keeps the code small. */
export function qrSvg(text: string): string {
  const qr = qrcode(0, "M"); // type 0 = pick the smallest version that fits
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true });
}

/** Where this request came from, from the proxy headers. Only shown back to the signed-in Owner who sent them. */
export function originFromHeaders(get: (name: string) => string | null): string | null {
  const host = (get("x-forwarded-host") ?? get("host") ?? "").split(",")[0].trim();
  if (!host || /[\s/\\@]/.test(host)) return null;
  const protoHeader = (get("x-forwarded-proto") ?? "").split(",")[0].trim();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = protoHeader === "http" || protoHeader === "https" ? protoHeader : local ? "http" : "https";
  return `${proto}://${host}`;
}

/** Only the real Production deployment gives out a sheet staff can rely on. */
export function isProductionDeploy(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production";
}
