// Request checks shared by the count routes. Pure (a Request in, a Response or the body out), so
// scripts/check-count.ts can run it.
import type { RequestError } from "./contract";

/** Far more than 100 entries need (about 300 bytes each). */
export const MAX_BODY_BYTES = 100_000;

const STATUS: Record<RequestError, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  WRONG_USER: 409,
  TOO_MANY: 413,
};

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function failure(error: RequestError): Response {
  return json({ error }, STATUS[error]);
}

/** A JSON POST from this site's own pages: the content type and a matching Origin are both required. */
export async function readJsonPost(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const refuse = (error: RequestError) => ({ ok: false as const, response: failure(error) });

  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return refuse("BAD_REQUEST");

  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(",")[0].trim();
  let originHost: string | null = null;
  try {
    originHost = new URL(request.headers.get("origin") ?? "").host;
  } catch {
    // missing or "null"
  }
  if (!host || originHost !== host) return refuse("FORBIDDEN");

  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return refuse("TOO_MANY");
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return refuse("BAD_REQUEST");
  }
}
