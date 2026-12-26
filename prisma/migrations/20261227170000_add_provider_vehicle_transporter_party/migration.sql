-- ROLLBACK MANUAL: remova a constraint, o índice e a coluna somente após preservar os vínculos.
BEGIN;
ALTER TABLE "provider_vehicles" ADD COLUMN "transporter_party_id" UUID;
CREATE INDEX "provider_vehicles_tenant_id_transporter_party_id_idx" ON "provider_vehicles"("tenant_id", "transporter_party_id");
ALTER TABLE "provider_vehicles" ADD CONSTRAINT "provider_vehicles_transporter_party_fkey"
  FOREIGN KEY ("tenant_id", "transporter_party_id") REFERENCES "parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
