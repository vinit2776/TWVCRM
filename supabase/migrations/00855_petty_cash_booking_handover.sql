-- Migration 00855: cash taken for bookings is handed to Accounts, and can be deposited in the bank.
-- It never enters anyone's spending balance. The cash box goes up only when Accounts confirms the
-- notes, and only for cash collected since the box was opened (older cash is already in the opening
-- count). Undoing a confirmed payment takes it out again; a deposit takes money out of the box.
-- Rollback: DROP TRIGGER pc_box_on_booking_payment ON booking_payments; DROP FUNCTION
--   pc_box_on_booking_payment, pc_handover_request, pc_handover_confirm, pc_bank_deposit;
--   drop the new columns; restore the ledger kind check (00849) after removing the new kinds.

ALTER TABLE booking_payments
  ADD COLUMN IF NOT EXISTS handover_requested_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS handover_requested_at TIMESTAMPTZ;

ALTER TABLE petty_cash_box_ledger ADD COLUMN IF NOT EXISTS booking_payment_id UUID;
ALTER TABLE petty_cash_box_ledger DROP CONSTRAINT IF EXISTS petty_cash_box_ledger_kind_check;
ALTER TABLE petty_cash_box_ledger ADD CONSTRAINT petty_cash_box_ledger_kind_check
  CHECK (kind IN ('opening','topup','slip','return','payback','vendor','cancel','count','booking','deposit'));

-- "I am handing these over." Only the person who took the cash.
CREATE OR REPLACE FUNCTION pc_handover_request(p_ids UUID[], p_user UUID) RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count INT;
BEGIN
  UPDATE booking_payments SET handover_requested_by = p_user, handover_requested_at = NOW()
   WHERE id = ANY(p_ids) AND payment_mode = 'cash' AND status = 'verified'
     AND cash_handover_status = 'pending_handover' AND collected_by = p_user
     AND handover_requested_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> COALESCE(array_length(p_ids, 1), 0) OR v_count = 0 THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  RETURN v_count;
END $$;

-- Accounts have the notes. Returns whether the cash box went up.
CREATE OR REPLACE FUNCTION pc_handover_confirm(p_payment_id UUID, p_user UUID, p_notes TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  p        booking_payments%ROWTYPE;
  v_opened TIMESTAMPTZ;
  v_number TEXT;
  v_in_box BOOLEAN;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role IN ('admin','accounts')) THEN
    RAISE EXCEPTION 'NOT_APPROVER';
  END IF;
  SELECT * INTO p FROM booking_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND OR p.payment_mode <> 'cash' OR p.status <> 'verified'
     OR p.cash_handover_status IS DISTINCT FROM 'pending_handover' THEN
    RAISE EXCEPTION 'SLIP_CHANGED';
  END IF;
  IF p.collected_by = p_user THEN RAISE EXCEPTION 'SELF_CHECK'; END IF;
  SELECT min(created_at) INTO v_opened FROM petty_cash_box_ledger WHERE kind = 'opening';
  v_in_box := v_opened IS NOT NULL AND COALESCE(p.collected_at, p.created_at) >= v_opened;
  UPDATE booking_payments SET cash_handover_status = 'handed_over', handed_over_to = p_user,
    handed_over_at = NOW(), handover_confirmed_by = p_user, handover_confirmed_at = NOW(),
    handover_notes = NULLIF(btrim(COALESCE(p_notes,'')), '')
  WHERE id = p_payment_id;
  IF v_in_box THEN
    SELECT booking_number INTO v_number FROM bookings WHERE id = p.booking_id;
    PERFORM pc_box_add('booking', p.amount, 'Booking ' || COALESCE(v_number, '') || ' cash received', NULL, NULL);
    UPDATE petty_cash_box_ledger SET booking_payment_id = p_payment_id
      WHERE seq = currval('petty_cash_box_ledger_seq_seq');
  END IF;
  RETURN v_in_box;
END $$;

-- A confirmed cash payment that is changed, rejected or deleted leaves the box again.
CREATE OR REPLACE FUNCTION pc_box_on_booking_payment() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_net NUMERIC(12,2);
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.payment_mode = 'cash' AND NEW.status = 'verified'
     AND NEW.cash_handover_status = 'handed_over' AND NEW.amount = OLD.amount THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO v_net FROM petty_cash_box_ledger WHERE booking_payment_id = OLD.id;
  IF v_net <> 0 THEN
    PERFORM pc_box_add('booking', -v_net, 'Booking cash taken back: the payment was changed or removed', NULL, NULL);
    UPDATE petty_cash_box_ledger SET booking_payment_id = OLD.id
      WHERE seq = currval('petty_cash_box_ledger_seq_seq');
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS pc_box_on_booking_payment ON booking_payments;
CREATE TRIGGER pc_box_on_booking_payment AFTER UPDATE OR DELETE ON booking_payments
  FOR EACH ROW EXECUTE FUNCTION pc_box_on_booking_payment();

CREATE OR REPLACE FUNCTION pc_bank_deposit(p_amount NUMERIC, p_reference TEXT, p_user UUID) RETURNS NUMERIC
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_balance NUMERIC(12,2);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user AND role IN ('admin','accounts')) THEN
    RAISE EXCEPTION 'NOT_APPROVER';
  END IF;
  IF btrim(COALESCE(p_reference,'')) = '' THEN RAISE EXCEPTION 'REFERENCE_REQUIRED'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'SLIP_CHANGED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('petty_cash_box'));
  SELECT balance_after INTO v_balance FROM petty_cash_box_ledger ORDER BY seq DESC LIMIT 1;
  IF p_amount > COALESCE(v_balance, 0) THEN RAISE EXCEPTION 'BOX_SHORT'; END IF;
  RETURN pc_box_add('deposit', -p_amount, 'Deposited in the bank, ref ' || btrim(p_reference), NULL, NULL);
END $$;

REVOKE ALL ON FUNCTION pc_handover_request(UUID[],UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_handover_confirm(UUID,UUID,TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pc_bank_deposit(NUMERIC,TEXT,UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pc_handover_request(UUID[],UUID) TO service_role;
GRANT EXECUTE ON FUNCTION pc_handover_confirm(UUID,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION pc_bank_deposit(NUMERIC,TEXT,UUID) TO service_role;
