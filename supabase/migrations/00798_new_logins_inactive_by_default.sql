-- A login created by anything other than an admin must not be staff.
--
-- handle_new_user() (00018) gave every new auth.users row a public.users row
-- with the default role (sales_rep) and is_active = true, so anyone who could
-- call supabase.auth.signUp became working staff. New rows now start inactive;
-- the app refuses signed-in users whose row is inactive (src/lib/account-access.ts).
-- Staff created through POST /api/team set is_active = true explicitly after
-- auth.admin.createUser. Existing rows are NOT touched.
--
-- Rollback: re-run the handle_new_user() definition from 00018_security_fixes.sql.

CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.users (auth_id, email, full_name, is_active)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.email),
    false
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
