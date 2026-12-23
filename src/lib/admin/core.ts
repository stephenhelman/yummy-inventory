import type { PrismaClient, Role } from "@/generated/prisma/client";
import type { AuthUser } from "@/lib/auth/guard";
import { ForbiddenError, hasRole, type AuthActor } from "@/lib/auth/roles";
import type { Issue } from "./product-rules";

// The testable core of the admin action wrapper: no cookies, no database import, so scripts can run it.
// action.ts adds the cookie-reading adminAction on top.
//
// Every admin server action goes through adminAction. It re-reads the signed-in user on each call
// (role and active flag come from the database, never from the browser), refuses a role below
// `minRole`, and turns thrown errors into a typed result the screen can show. Nothing is thrown at the client.

export type ActionErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "INVALID" | "CONFLICT" | "NOT_FOUND" | "ERROR";

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: ActionErrorCode; issues?: Issue[]; message?: string };

/** An expected failure the handler wants shown to the user. */
export class ActionError extends Error {
  constructor(
    readonly code: Exclude<ActionErrorCode, "UNAUTHORIZED" | "FORBIDDEN" | "ERROR">,
    message?: string,
    readonly issues?: Issue[],
  ) {
    super(message ?? code);
  }
}

/** Someone else saved this record after the form was loaded. */
export class ConflictError extends ActionError {
  constructor(message = "This was changed by someone else. Reload and try again.") {
    super("CONFLICT", message);
  }
}

export interface AdminContext {
  user: AuthUser;
  /** The person doing the action, in the shape the audit and permission helpers expect. */
  actor: AuthActor;
  db: PrismaClient;
  now: Date;
}

/** Compare-and-set helper: an update that matched no row means the record changed (or vanished). */
export function assertUpdated(result: { count: number }): void {
  if (result.count === 0) throw new ConflictError();
}

/** The version a form sends back (the `updatedAt` it loaded, as an ISO string). */
export function parseVersion(raw: unknown): Date {
  const d = typeof raw === "string" ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) throw new ActionError("INVALID", "Missing or bad version.");
  return d;
}

/** The testable core: run a handler as `user` (null = signed out). No cookies involved. */
export async function runAdmin<I, O>(
  user: AuthUser | null,
  minRole: Role,
  handler: (ctx: AdminContext, input: I) => Promise<O>,
  input: I,
  client: PrismaClient,
): Promise<ActionResult<O>> {
  if (!user) return { ok: false, code: "UNAUTHORIZED" };
  if (!hasRole(user.role, minRole)) return { ok: false, code: "FORBIDDEN" };
  try {
    const ctx: AdminContext = {
      user,
      actor: { id: user.id, storeId: user.storeId, role: user.role },
      db: client,
      now: new Date(),
    };
    return { ok: true, data: await handler(ctx, input) };
  } catch (err) {
    if (err instanceof ActionError) return { ok: false, code: err.code, issues: err.issues, message: err.message };
    if (err instanceof ForbiddenError) return { ok: false, code: "FORBIDDEN", message: err.message };
    console.error("admin action failed", err);
    return { ok: false, code: "ERROR" };
  }
}
