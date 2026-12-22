// Stub until Sprint 6 (offline count queue). Logout asks this before signing out so that
// counts still waiting on the phone are never lost. Sprint 6 replaces the body, not the signature.
export async function getPendingCount(): Promise<number> {
  return 0;
}
