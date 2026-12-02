-- B-LEG-M14-05 — registra no lote a versão aprovada do de-para empresa antiga → filial (D-M02-7).
ALTER TABLE "legacy_import_batches" ADD COLUMN "source_organization_map_version" TEXT;
