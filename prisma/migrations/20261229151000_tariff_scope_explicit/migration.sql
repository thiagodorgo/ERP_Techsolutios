BEGIN;
ALTER TABLE tariffs ADD COLUMN applies_to_all_services BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tariffs ADD COLUMN legacy_all_services BOOLEAN NOT NULL DEFAULT false;
UPDATE tariffs SET applies_to_all_services = true, legacy_all_services = true WHERE service_catalog_id IS NULL;
COMMIT;
