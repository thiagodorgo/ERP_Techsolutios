-- B-GRV-VEICULO-CUSTODIA-VIRADA (B-GRV-M02-15) — ERRATA CRÍTICA CX-0912, E-CX-04 e E-CX-05.
-- Só dois índices únicos parciais; nenhuma tabela nova, nada apagado nem reescrito.
--  * custody_events_legacy_import_event_key: idempotência dos eventos LEGACY_IMPORT do legado na cadeia assinada do
--    ERP (a chave determinística vem do importador; replay não cria evento nem avança o head).
--  * checklist_templates_legacy_yard_v1_key: um baseline oculto v1 por organização e tipo de veículo, contra o qual
--    as vistorias antigas são importadas (D-DONO-1812-RESPOSTAS-MANHA item 3).
-- Transação EXPLÍCITA (D-MIGRACAO-COM-TRANSACAO-EXPLICITA): falha em qualquer sentença = nada aplicado; recuperação =
-- `prisma migrate resolve --rolled-back 20261218120000_legacy_custody_signed_events` + `prisma migrate deploy`.
BEGIN;
CREATE UNIQUE INDEX "custody_events_legacy_import_event_key" ON "custody_events" ("tenant_id", ("payload" ->> 'source_system'), ("payload" ->> 'legacy_event_key')) WHERE "type" = 'LEGACY_IMPORT';
CREATE UNIQUE INDEX "checklist_templates_legacy_yard_v1_key" ON "checklist_templates" ("tenant_id", ("schema" ->> 'vehicleInspectionType')) WHERE ("schema" ->> 'kind') = 'yard_inspection_legacy_v1' AND ("schema" ->> 'legacyBaseline') = 'v1';
COMMIT;
-- down (MANUAL, nunca automático; psql -v ON_ERROR_STOP=1 --single-transaction -f down.sql):
--   DROP INDEX IF EXISTS "custody_events_legacy_import_event_key";
--   DROP INDEX IF EXISTS "checklist_templates_legacy_yard_v1_key";
