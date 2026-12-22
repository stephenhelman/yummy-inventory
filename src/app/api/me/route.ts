import { withAuth } from "@/lib/auth/guard";

// Who am I? The reference route handler for the guard, and the session check that
// Sprint 6's offline sync will use.
export const GET = withAuth("STAFF", (_request, _context, user) =>
  Response.json(
    {
      id: user.id,
      name: user.name,
      role: user.role,
      locale: user.locale,
      expiresAt: user.expiresAt.toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  ),
);
