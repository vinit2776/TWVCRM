-- Employee device ref IDs now come from employee_cosec_ref_seq (50001-89999).
-- Earlier employees were given hash-derived IDs in the same range, so the
-- function skips any ID that is already taken. The ID is assigned at insert
-- time by the column default, so a clash can no longer leave an employee
-- without an ID.

CREATE OR REPLACE FUNCTION next_employee_cosec_ref_id()
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  candidate integer;
BEGIN
  LOOP
    candidate := nextval('employee_cosec_ref_seq');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM employees WHERE cosec_ref_id = candidate);
  END LOOP;
  RETURN candidate;
END;
$$;

-- Callable only by the server (service role). Not exposed to signed-in users:
-- the range holds ~40,000 IDs and each call spends one.
REVOKE ALL ON FUNCTION next_employee_cosec_ref_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION next_employee_cosec_ref_id() TO service_role;

ALTER TABLE employees ALTER COLUMN cosec_ref_id SET DEFAULT next_employee_cosec_ref_id();

-- Give an ID to any employee that has none (only rows with NULL are touched).
-- Such an employee cannot be on any device yet: provisioning requires an ID.
UPDATE employees SET cosec_ref_id = next_employee_cosec_ref_id() WHERE cosec_ref_id IS NULL;

-- Rollback:
--   ALTER TABLE employees ALTER COLUMN cosec_ref_id DROP DEFAULT;
--   DROP FUNCTION next_employee_cosec_ref_id();
