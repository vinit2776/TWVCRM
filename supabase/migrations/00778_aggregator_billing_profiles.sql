-- Aggregator billing profile: one versioned profile per aggregator that says how
-- its Virtual Office cases are priced and billed (replaces the rate card).
-- Schema and case snapshot columns only; nothing reads them until the API and
-- screens ship. Number is provisional: renumber after main's latest at merge.
-- Rollback: DROP the four cases columns, then both tables, the trigger functions
-- and the two enum types.

CREATE TYPE aggregator_pricing_mode AS ENUM ('fixed', 'variable', 'ratio');
CREATE TYPE aggregator_bill_to AS ENUM ('aggregator', 'client', 'per_case');

-- Insert-only: a saved profile is never edited, a change is a new version.
CREATE TABLE aggregator_billing_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregator_id UUID NOT NULL REFERENCES aggregators(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  pricing_mode aggregator_pricing_mode NOT NULL,
  bill_to aggregator_bill_to NOT NULL,
  payment_timing TEXT NOT NULL CHECK (payment_timing IN ('prepaid', 'postpaid')),
  invoice_type TEXT NOT NULL CHECK (invoice_type IN ('proforma_first', 'gst_direct')),
  payment_due_days INTEGER NOT NULL CHECK (payment_due_days BETWEEN 0 AND 365),
  invoice_email TEXT,
  effective_from DATE NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (aggregator_id, version)
);

CREATE INDEX idx_agg_billing_profiles_lookup
  ON aggregator_billing_profiles (aggregator_id, effective_from DESC, version DESC);

-- Price lines. Fixed mode: fee per purpose, location and term. Ratio mode: the
-- customer price per purpose, location and term, plus the share the aggregator
-- keeps. Variable mode has no lines (the price is typed on each case).
-- location_id NULL means any location.
CREATE TABLE aggregator_billing_profile_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES aggregator_billing_profiles(id) ON DELETE CASCADE,
  purpose vo_purpose NOT NULL,
  location_id UUID REFERENCES locations(id),
  term_months INTEGER NOT NULL CHECK (term_months >= 1),
  term_extra_days SMALLINT NOT NULL DEFAULT 0 CHECK (term_extra_days BETWEEN 0 AND 30),
  fee NUMERIC(12,2) NOT NULL CHECK (fee >= 0),
  keep_percentage NUMERIC(5,2) CHECK (keep_percentage BETWEEN 1 AND 99),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agg_profile_lines_unique
    UNIQUE NULLS NOT DISTINCT (profile_id, purpose, location_id, term_months, term_extra_days)
);

CREATE INDEX idx_agg_profile_lines_profile ON aggregator_billing_profile_lines (profile_id);

-- Lines must match the profile's mode: ratio needs a keep percentage, fixed
-- must not have one, variable takes no lines.
CREATE FUNCTION check_aggregator_profile_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  mode aggregator_pricing_mode;
BEGIN
  SELECT pricing_mode INTO mode FROM aggregator_billing_profiles WHERE id = NEW.profile_id;
  IF mode = 'variable' THEN
    RAISE EXCEPTION 'A variable-rate profile takes no price lines';
  ELSIF mode = 'ratio' AND NEW.keep_percentage IS NULL THEN
    RAISE EXCEPTION 'A ratio profile line needs the share the aggregator keeps';
  ELSIF mode = 'fixed' AND NEW.keep_percentage IS NOT NULL THEN
    RAISE EXCEPTION 'A fixed-rate profile line has no share percentage';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_agg_profile_line_mode
  BEFORE INSERT ON aggregator_billing_profile_lines
  FOR EACH ROW EXECUTE FUNCTION check_aggregator_profile_line();

CREATE FUNCTION forbid_aggregator_profile_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Billing profiles are insert-only: save a new version instead';
END $$;

CREATE TRIGGER trg_agg_profile_no_update
  BEFORE UPDATE ON aggregator_billing_profiles
  FOR EACH ROW EXECUTE FUNCTION forbid_aggregator_profile_update();
CREATE TRIGGER trg_agg_profile_line_no_update
  BEFORE UPDATE ON aggregator_billing_profile_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_aggregator_profile_update();

ALTER TABLE aggregator_billing_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE aggregator_billing_profile_lines ENABLE ROW LEVEL SECURITY;

-- Reads for signed-in staff; writes only through the service role (API routes).
CREATE POLICY agg_billing_profiles_select ON aggregator_billing_profiles
  FOR SELECT TO authenticated USING (true);
CREATE POLICY agg_billing_profile_lines_select ON aggregator_billing_profile_lines
  FOR SELECT TO authenticated USING (true);

-- What each case was priced and billed under, frozen when the case is created
-- so a later profile version never changes an existing case. No backfill.
ALTER TABLE cases
  ADD COLUMN billing_profile_id UUID REFERENCES aggregator_billing_profiles(id),
  ADD COLUMN payment_timing TEXT CHECK (payment_timing IN ('prepaid', 'postpaid')),
  ADD COLUMN customer_price NUMERIC(12,2) CHECK (customer_price >= 0),
  ADD COLUMN price_basis JSONB;
