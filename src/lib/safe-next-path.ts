/**
 * Where to send someone after signing in. Only a path on this site is accepted, so a
 * crafted login link cannot bounce a signed-in user to another host.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return fallback;
  // Browsers treat a backslash like a slash, and strip tabs and newlines before parsing.
  if (/[\\\u0000-\u001f]/.test(next)) return fallback;
  if (next === "/login" || next.startsWith("/login?")) return fallback;
  return next;
}
