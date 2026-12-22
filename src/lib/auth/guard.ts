import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import type { Role } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { hasRole } from "./roles";
import { isSessionLive, loadSessionByToken, readSessionToken, touchSession } from "./session";

// The one guard. Deny by default: every page, layout, server action and route handler calls
// requireUser(minRole) (or withAuth for route handlers). Role and active status are re-read
// from the database on every request (one joined query); nothing about the user is trusted
// from a cookie. The query runs once per request: getAuth is wrapped in React cache().
//
// A layout alone is NOT enough: layouts do not re-render on client navigation and render in
// parallel with pages, so every page and action calls the guard itself (cheap, deduped).

export interface AuthUser {
  id: string;
  storeId: string;
  name: string;
  role: Role;
  locale: string;
  sessionId: string;
  deviceId: string;
  expiresAt: Date;
}

/** The signed-in user for this request, or null. Never throws, never redirects. */
export const getAuth = cache(async (): Promise<AuthUser | null> => {
  const token = await readSessionToken();
  if (!token) return null;

  const row = await loadSessionByToken(db, token);
  if (!row || !isSessionLive(row).live) return null;

  // Sliding "last seen" for the manager idle timeout; at most one write a minute.
  // A failed touch must never sign the user out.
  await touchSession(db, row.id).catch(() => undefined);

  return {
    id: row.user.id,
    storeId: row.user.storeId,
    name: row.user.name,
    role: row.user.role,
    locale: row.user.locale,
    sessionId: row.id,
    deviceId: row.deviceId,
    expiresAt: row.expiresAt,
  };
});

/** For public pages that adapt to a signed-in user (for example, the login page). */
export const getOptionalUser = getAuth;

/**
 * Pages, layouts and server actions.
 * No valid session: redirect to /login. Role too low: 404 (does not reveal the page exists).
 */
export async function requireUser(minRole: Role = "STAFF"): Promise<AuthUser> {
  const user = await getAuth();
  if (!user) redirect("/login");
  if (!hasRole(user.role, minRole)) notFound();
  return user;
}

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Route handlers: wrap the handler. No valid session gives JSON 401, a role below `minRole`
 * gives JSON 403, otherwise handler(request, context, user) runs.
 *
 *   export const GET = withAuth("MANAGER", async (request, ctx, user) => Response.json({ ok: true }));
 */
export function withAuth<Ctx = unknown>(
  minRole: Role,
  handler: (request: Request, context: Ctx, user: AuthUser) => Promise<Response> | Response,
) {
  return async (request: Request, context: Ctx): Promise<Response> => {
    const user = await getAuth();
    if (!user) return Response.json({ error: "UNAUTHORIZED" }, { status: 401, headers: NO_STORE });
    if (!hasRole(user.role, minRole)) return Response.json({ error: "FORBIDDEN" }, { status: 403, headers: NO_STORE });
    return handler(request, context, user);
  };
}
