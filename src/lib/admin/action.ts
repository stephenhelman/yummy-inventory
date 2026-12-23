import type { Role } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { getAuth } from "@/lib/auth/guard";
import { runAdmin, type ActionResult, type AdminContext } from "./core";

export {
  ActionError,
  ConflictError,
  assertUpdated,
  parseVersion,
  type ActionErrorCode,
  type ActionResult,
  type AdminContext,
} from "./core";

// Every admin server action goes through adminAction: it reads the signed-in user (role and active flag
// come from the database on each call), refuses a role below `minRole`, and returns a typed result
// instead of throwing at the browser. See core.ts for the rules.
//
// Server action files ("use server") may only export async functions, so wrap like this:
//
//   const doSave = adminAction("MANAGER", async (ctx, input: unknown) => { ... });
//   export async function saveProduct(input: unknown) { return doSave(input); }
export function adminAction<I, O>(minRole: Role, handler: (ctx: AdminContext, input: I) => Promise<O>) {
  return async (input: I): Promise<ActionResult<O>> => runAdmin(await getAuth(), minRole, handler, input, db);
}
