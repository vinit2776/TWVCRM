-- Calls accounts make to customers about money owed.
--
-- A separate table from activities: that one requires a lead and feeds sales
-- follow-ups, while a receivable can belong to a lead, a VO case, an
-- aggregator, a booking aggregator or a walk-in booking. Exactly one of those
-- is set. There are no update or delete policies: an entry is never edited, a
-- correction is a new entry.
--
-- Writes go through /api/accounting/receivables/calls with the service role,
-- which checks who may log.
--
-- Rollback: DROP TABLE collection_calls;

CREATE TABLE collection_calls (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id               uuid REFERENCES leads(id) ON DELETE CASCADE,
  case_id               uuid REFERENCES cases(id) ON DELETE CASCADE,
  aggregator_id         uuid REFERENCES aggregators(id) ON DELETE CASCADE,
  booking_aggregator_id uuid REFERENCES booking_aggregators(id) ON DELETE CASCADE,
  booking_id            uuid REFERENCES bookings(id) ON DELETE CASCADE,
  contact_name          text NOT NULL,
  contact_phone         text,
  outcome               text NOT NULL CHECK (outcome IN
                          ('promise','callback','noanswer','dispute','service','gst','paid','wrong','other')),
  notes                 text,
  statement_ids         uuid[] NOT NULL DEFAULT '{}',
  promised_date         date,
  promised_amount       numeric(12,2),
  next_call_date        date,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT collection_calls_one_customer
    CHECK (num_nonnulls(lead_id, case_id, aggregator_id, booking_aggregator_id, booking_id) = 1),
  CONSTRAINT collection_calls_promise_has_date
    CHECK (outcome <> 'promise' OR promised_date IS NOT NULL)
);

CREATE INDEX collection_calls_lead_idx ON collection_calls (lead_id, created_at DESC) WHERE lead_id IS NOT NULL;
CREATE INDEX collection_calls_case_idx ON collection_calls (case_id) WHERE case_id IS NOT NULL;
CREATE INDEX collection_calls_aggregator_idx ON collection_calls (aggregator_id) WHERE aggregator_id IS NOT NULL;
CREATE INDEX collection_calls_booking_aggregator_idx ON collection_calls (booking_aggregator_id) WHERE booking_aggregator_id IS NOT NULL;
CREATE INDEX collection_calls_booking_idx ON collection_calls (booking_id) WHERE booking_id IS NOT NULL;

ALTER TABLE collection_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY "authenticated read collection_calls"
  ON collection_calls FOR SELECT TO authenticated USING (true);
