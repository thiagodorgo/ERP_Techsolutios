-- B-LEG-M14-05 — resolve a coluna *_empresa do legado para a filial dentro da organização (D-M02-7).
ALTER TABLE "historical_records" ADD COLUMN "branch_id" UUID;
