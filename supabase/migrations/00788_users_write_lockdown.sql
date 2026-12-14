-- Close privilege escalation on public.users.
--
-- 00001 gave `auth_insert` / `auth_update` to anyone with a session
-- (`auth.uid() IS NOT NULL`), so any signed-in user could set their own `role`
-- to admin, or edit or insert any user row, straight through the Supabase API.
-- Every role check in the app and in RLS reads that column.
--
-- After this migration a signed-in user can only change the name, phone and
-- last-login stamp on their OWN row, and only while active. Everything else
-- (create, role, is_active, email, auth_id) goes through the admin-checked
-- routes (/api/team, /api/users/[id]), which use the service role. The signup
-- trigger handle_new_user is SECURITY DEFINER and is unaffected.
--
-- Column privileges do the column limit; the policy does the row limit. A new
-- column on users is therefore not user-writable unless granted on purpose.
--
-- Rollback (reopens the hole; only if a legitimate writer was missed):
--   DROP POLICY IF EXISTS "users_update_own_profile" ON public.users;
--   GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.users TO anon, authenticated;
--   CREATE POLICY "auth_insert" ON public.users FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);
--   CREATE POLICY "auth_update" ON public.users FOR UPDATE USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "auth_insert" ON public.users;
DROP POLICY IF EXISTS "auth_update" ON public.users;
DROP POLICY IF EXISTS "users_update_own_profile" ON public.users;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.users FROM PUBLIC, anon, authenticated;
GRANT UPDATE (full_name, phone, last_login_at) ON public.users TO authenticated;

CREATE POLICY "users_update_own_profile" ON public.users
  FOR UPDATE TO authenticated
  USING (auth_id = auth.uid() AND is_active IS TRUE)
  WITH CHECK (auth_id = auth.uid() AND is_active IS TRUE);
