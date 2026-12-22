/**
 * A suspended CRM user's login follows public.users.is_active.
 *
 * The flag alone only hides the screens: the password and any session would
 * still reach the API and the database with the old role. Banning the Auth
 * user stops sign-in and session renewal. An access token already issued stays
 * valid until it expires (about an hour).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Roughly 100 years; Supabase has no "indefinitely". */
const SUSPENDED_BAN = "876000h";

/** Returns a message for the admin when the login could not be changed. */
export async function setLoginForActive(
  admin: SupabaseClient,
  authId: string,
  isActive: boolean
): Promise<string | null> {
  const { error } = await admin.auth.admin.updateUserById(authId, {
    ban_duration: isActive ? "none" : SUSPENDED_BAN,
  });
  if (!error) return null;
  return isActive
    ? "User is marked active, but their login is still blocked. Suspend and then Activate them again to retry."
    : "User is suspended, but their login could not be blocked. Activate and then Suspend them again to retry.";
}
