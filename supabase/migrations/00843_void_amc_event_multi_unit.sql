-- Voiding a visit on an AMC that covers several units took one off the contract's count even
-- when the other units had not had that visit, and ignored the visits done before the contract
-- was entered (opening_visits, 00666). Function only; no data is changed.
--
-- Rollback: re-run the void_amc_event definition in 00604.

CREATE OR REPLACE FUNCTION void_amc_event(
  p_event_id UUID,
  p_actor    UUID,
  p_reason   TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev      amc_service_events%ROWTYPE;
  v_po      purchase_orders%ROWTYPE;
  v_counted BOOLEAN;
  v_used    INT;
  v_assets  INT;
  v_least   INT;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;

  SELECT * INTO v_ev FROM amc_service_events WHERE id = p_event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;

  -- Lock the PO first so two voids (or a void and a new visit) serialise on
  -- the visit counter, then re-read the event.
  SELECT * INTO v_po FROM purchase_orders WHERE id = v_ev.po_id FOR UPDATE;
  SELECT * INTO v_ev FROM amc_service_events WHERE id = p_event_id;
  IF v_ev.voided_at IS NOT NULL THEN RAISE EXCEPTION 'EVENT_ALREADY_VOIDED'; END IF;

  UPDATE amc_service_events
     SET voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason)
   WHERE id = p_event_id;

  -- Same counted types as src/lib/amc-lifecycle.ts (AMC_COUNTED_EVENT_TYPES).
  v_counted := v_ev.event_type IN ('preventive', 'annual_service');
  v_used := COALESCE(v_po.amc_visits_used, 0);

  IF v_counted THEN
    SELECT COUNT(DISTINCT linked_asset_id) INTO v_assets
      FROM purchase_order_items WHERE po_id = v_po.id AND linked_asset_id IS NOT NULL;

    IF v_assets > 1 THEN
      -- Several units on one contract: a visit is used only once every unit has had
      -- it, so recount from the live events rather than subtracting one.
      -- Same rule as countedVisitsByAsset in src/lib/procurement/amc-lines.ts.
      SELECT MIN(per_unit.n) INTO v_least
        FROM (
          SELECT COUNT(e.id) AS n
            FROM (SELECT DISTINCT linked_asset_id AS asset_id
                    FROM purchase_order_items
                   WHERE po_id = v_po.id AND linked_asset_id IS NOT NULL) u
            LEFT JOIN amc_service_events e
              ON e.po_id = v_po.id
             AND e.asset_id = u.asset_id
             AND e.voided_at IS NULL
             AND e.event_type IN ('preventive', 'annual_service')
           GROUP BY u.asset_id
        ) per_unit;
      v_used := v_po.opening_visits + v_least;
    ELSE
      v_used := GREATEST(v_used - 1, v_po.opening_visits);
    END IF;

    UPDATE purchase_orders SET amc_visits_used = v_used WHERE id = v_po.id;

    -- An "exhausted" contract that is back under its limit returns to the status
    -- its dates imply (same ordering as 00595).
    IF v_po.amc_status = 'exhausted' AND (v_po.amc_visits_covered IS NULL OR v_used < v_po.amc_visits_covered) THEN
      UPDATE purchase_orders SET amc_status = CASE
        WHEN amc_start_date IS NULL OR amc_start_date > CURRENT_DATE THEN 'inactive'
        WHEN amc_end_date IS NOT NULL AND amc_end_date < CURRENT_DATE THEN 'expired'
        WHEN amc_end_date IS NOT NULL AND (amc_end_date - CURRENT_DATE) <= 60 THEN 'expiring'
        ELSE 'active'
      END WHERE id = v_po.id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'po_id', v_po.id,
    'event_number', v_ev.event_number,
    'counted', v_counted,
    'visits_used', v_used,
    'previous_visits_used', COALESCE(v_po.amc_visits_used, 0),
    'was_confirmed', v_ev.confirmed_at IS NOT NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION void_amc_event(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION void_amc_event(UUID, UUID, TEXT) TO service_role;
