/**
 * Whether a signed-in login may use the CRM. A login only counts as staff when
 * it has a public.users row that is active: a row is created for every
 * auth login (including self-created ones, which start inactive — migration
 * 00798), so "has a login" alone proves nothing.
 *
 * `row` is the result of reading the user's own public.users row:
 *   undefined → the read failed (don't lock everyone out on a blip)
 *   null      → no row
 */
export type AccessRow = { is_active: boolean | null } | null | undefined;

export function hasStaffAccess(row: AccessRow): boolean {
  if (row === undefined) return true;
  if (row === null) return false;
  return row.is_active !== false;
}

/** `?reason=` value on /login after the middleware turns an account away. */
export const INACTIVE_REASON = "inactive";

export const INACTIVE_MESSAGE =
  "This account isn't active yet. Ask a TWV admin to activate it (Team page), then sign in again.";
