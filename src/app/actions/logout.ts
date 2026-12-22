"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getAuth } from "@/lib/auth/guard";
import { clearSessionCookie, revokeSession } from "@/lib/auth/session";

/**
 * Sign out: revoke this session and clear the session cookie. The `device` cookie is kept on
 * purpose, so the same phone can sign back in without being treated as a new device.
 * The pending-counts check runs in the browser (the queue lives there) before this is called.
 */
export async function logout(): Promise<void> {
  const user = await getAuth();
  if (user) await revokeSession(db, user.sessionId);
  await clearSessionCookie();
  redirect("/login");
}
