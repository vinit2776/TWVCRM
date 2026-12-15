-- Walk-in and booking-aggregator bookings have no lead, so issuing a WiFi
-- voucher for them sent lead_id = NULL and failed with
-- "null value in column lead_id of relation voucher_issuances violates
-- not-null constraint". 00008 relaxed contract_id for guest bookings but
-- missed lead_id. The foreign key (ON DELETE CASCADE) is unchanged.
-- Rollback: ALTER TABLE voucher_issuances ALTER COLUMN lead_id SET NOT NULL;
-- (only possible while no row has a NULL lead_id).
ALTER TABLE voucher_issuances ALTER COLUMN lead_id DROP NOT NULL;
