-- ============================================================
-- Migration 00789: vendor bills, payments and TDS rows are written by the server only
-- ============================================================
-- Any signed-in user could write these tables directly through the Supabase API,
-- including marking a bill approved, which skips the admin-only check in
-- /api/procurement/bills/[id]. Every app write now goes through an API route
-- using the service role, after that route's own role check.
--
-- APPLY AFTER the code that goes with this migration is deployed: the older code
-- writes with the signed-in user's access and would fail once this has run.
-- Reads are unchanged.

DROP POLICY IF EXISTS "Authenticated users can insert vendor_bills" ON public.vendor_bills;
DROP POLICY IF EXISTS "Authenticated users can update vendor_bills" ON public.vendor_bills;
DROP POLICY IF EXISTS "Authenticated users can delete vendor_bills" ON public.vendor_bills;
DROP POLICY IF EXISTS "Authenticated users can insert bill payments" ON public.vendor_bill_payments;
DROP POLICY IF EXISTS "Authenticated users can insert vendor_bill_tds" ON public.vendor_bill_tds;
DROP POLICY IF EXISTS "Authenticated users can update vendor_bill_tds" ON public.vendor_bill_tds;

-- The revoke also covers any policy added outside the migrations, and makes a
-- missed writer fail with an error instead of an update that changes nothing.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.vendor_bills, public.vendor_bill_payments, public.vendor_bill_tds
  FROM PUBLIC, anon, authenticated;

-- These two run with the owner's rights and check nothing about the caller, yet
-- could be called without signing in. The app calls them with the service role.
-- A later DROP + CREATE of either must repeat this (CREATE OR REPLACE keeps it).
REVOKE EXECUTE ON FUNCTION public.approve_electricity_landlord_bill(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_electricity_bill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_electricity_landlord_bill(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_electricity_bill(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
