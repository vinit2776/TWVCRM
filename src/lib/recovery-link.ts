/**
 * What a password reset link put in the URL fragment. Supabase sends either the
 * tokens of a recovery session, or an error when the link is used up or expired.
 */
export type RecoveryLink =
  | { ok: true; accessToken: string; refreshToken: string }
  | { ok: false };

export function parseRecoveryLink(hash: string): RecoveryLink {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");

  // Only a recovery link may set a password without knowing the old one.
  if (params.get("type") !== "recovery" || !accessToken || !refreshToken) {
    return { ok: false };
  }
  return { ok: true, accessToken, refreshToken };
}
