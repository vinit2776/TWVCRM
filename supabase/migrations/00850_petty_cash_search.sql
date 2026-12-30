-- Migration 00850: one searchable list of petty cash slips and their lines, for the search box and
-- month-wise history. A view only: nothing is stored twice. Read by the service role; the API route
-- limits staff to their own rows.
-- Rollback: DROP VIEW petty_cash_line_search.

CREATE OR REPLACE VIEW petty_cash_line_search WITH (security_invoker = true) AS
SELECT
  s.id            AS slip_id,
  l.id            AS line_id,
  s.slip_number,
  s.person_id,
  s.person_name,
  s.kind          AS slip_kind,
  s.status        AS slip_status,
  s.purpose,
  s.paid_back_at,
  -- The month a slip belongs to is the day the money was given (India time).
  (COALESCE(s.given_at, s.created_at) AT TIME ZONE 'Asia/Kolkata')::date AS slip_date,
  COALESCE(l.created_at, s.created_at) AS entry_at,
  COALESCE(l.amount, s.amount)         AS amount,
  l.description,
  l.kind          AS line_kind,
  l.status        AS line_status,
  l.voucher_no,
  h.name          AS head_name,
  concat_ws(' ',
    s.slip_number, s.person_name, s.purpose, s.reference, s.payback_reference, s.amount::text,
    l.description, l.no_bill_reason, l.reference, l.voucher_no, l.amount::text, h.name
  )               AS search_text
FROM petty_cash_slips s
LEFT JOIN petty_cash_slip_lines l ON l.slip_id = s.id
LEFT JOIN petty_cash_heads h ON h.id = l.head_id;

REVOKE ALL ON petty_cash_line_search FROM PUBLIC, anon, authenticated;
GRANT SELECT ON petty_cash_line_search TO service_role;
