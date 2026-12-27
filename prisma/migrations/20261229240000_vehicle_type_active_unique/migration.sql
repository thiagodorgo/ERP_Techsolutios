BEGIN;
DROP INDEX "vehicle_types_tenant_id_name_key";
CREATE UNIQUE INDEX "vehicle_types_tenant_name_active_unique" ON "vehicle_types" ("tenant_id", "name") WHERE "is_active";
COMMIT;
