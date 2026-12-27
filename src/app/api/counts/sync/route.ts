import { withAuth } from "@/lib/auth/guard";
import { db } from "@/lib/db";
import { failure, json, readJsonPost } from "@/lib/count/http";
import { syncCounts } from "@/lib/count/server";

// Save counts: an idempotent batch (docs/SPRINT_PLAN.md section 4). Sprint 6 puts its offline queue in front
// of this and gives it the expired-session grace rule; the request and response shapes stay the same.
export const POST = withAuth("STAFF", async (request, _context, user) => {
  const read = await readJsonPost(request);
  if (!read.ok) return read.response;
  const outcome = await syncCounts(db, user, read.body);
  return outcome.ok ? json(outcome.data) : failure(outcome.error);
});
