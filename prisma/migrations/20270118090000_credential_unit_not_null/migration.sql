-- F13 (B-CADASTROS-DEPOIS · CA-F13-4/T-36) — a unidade da autoridade passa a ser OBRIGATÓRIA na credencial.
-- Sem backfill e sem invenção: nenhuma unidade é inferida (por nome, primeira opção ou pátio único do
-- tenant), nenhuma linha é apagada, desativada ou reescrita. Havendo credencial sem unidade — inclusive
-- SUSPENDED/REVOKED — a migração PARA com o diagnóstico agregado (total e contagem por status) e preserva
-- todas as linhas e status; o vínculo inequívoco tem de ser resolvido antes da janela. A escrita de
-- produção já exige unidade com pátio ativo (requireActiveYard no serviço de credencial; o importador
-- M09 segura órfãos em hold), então o NOT NULL fecha o banco contra regressão, não contra o fluxo atual.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  missing_total bigint;
  missing_by_status text;
BEGIN
  SELECT COALESCE(sum(n::bigint), 0), string_agg(status || ': ' || n, ', ' ORDER BY status)
    INTO missing_total, missing_by_status
    FROM (
      SELECT status, count(*)::text AS n
        FROM authority_credentials
       WHERE authority_unit_id IS NULL
       GROUP BY status
    ) AS sem_unidade;
  IF missing_total > 0 THEN
    RAISE EXCEPTION 'credential_unit_not_null: % credencial(is) sem unidade da autoridade (por status: %). Nenhuma linha foi alterada; resolva o vínculo antes de aplicar.',
      missing_total, COALESCE(missing_by_status, '-')
      USING ERRCODE = '23502';
  END IF;
END
$$;

ALTER TABLE "authority_credentials" ALTER COLUMN "authority_unit_id" SET NOT NULL;
COMMIT;
