BEGIN;
ALTER TABLE service_catalog ADD COLUMN pricing_mode TEXT NULL;
ALTER TABLE service_catalog ADD COLUMN is_vehicle_service BOOLEAN NULL;
UPDATE service_catalog SET pricing_mode = CASE WHEN base_price IS NOT NULL THEN 'fixed' ELSE 'on_estimate' END WHERE pricing_mode IS NULL;
UPDATE service_catalog SET is_vehicle_service = CASE WHEN service_type = 'residencial' THEN false WHEN service_type IN ('reboque', 'socorro') THEN true END WHERE is_vehicle_service IS NULL;
COMMIT;
