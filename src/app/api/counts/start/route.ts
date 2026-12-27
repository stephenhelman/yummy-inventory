import { withAuth } from "@/lib/auth/guard";
import { db } from "@/lib/db";
import { failure, json, readJsonPost } from "@/lib/count/http";
import { startCount } from "@/lib/count/server";

// "Start counting": the fence check for a count session. A route handler, not a server action, so its
// address survives deploys and a signed-out phone gets a plain 401.
export const POST = withAuth("STAFF", async (request, _context, user) => {
  const read = await readJsonPost(request);
  if (!read.ok) return read.response;
  const outcome = await startCount(db, user, read.body);
  return outcome.ok ? json(outcome.data) : failure(outcome.error);
});
