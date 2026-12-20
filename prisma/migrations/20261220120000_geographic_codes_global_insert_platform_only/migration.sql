-- B-LEG-M12-01b-G0 (EMENDA E-GLOBAL.3 do plano B-LEG-M12-01) — endurece SÓ o INSERT de geographic_codes.
-- Antes: a sessão de qualquer organização criava linha global (tenant_id NULL). Depois: só uma transação SEM GUC de
-- organização cria global (o escritor de plataforma `ensureGlobalGeographicCatalog`); a organização continua criando
-- a própria linha. Vale na fronteira de confiança do app (o RLS do projeto confia no GUC que o app define).
-- SELECT e UPDATE não mudam. Nenhum dado, tabela, coluna, índice, grant, papel ou permissão nasce.
-- Reversão (runbook, não executar): recriar a política com o predicado de
-- 20261202000000_add_geographic_codes/migration.sql (WITH CHECK (tenant_id IS NULL OR tenant_id = <GUC>::uuid)).
BEGIN;
DROP POLICY "geographic_codes_tenant_insert" ON "geographic_codes";
CREATE POLICY "geographic_codes_tenant_insert" ON "geographic_codes" FOR INSERT
  WITH CHECK (
    (tenant_id IS NULL AND NULLIF(current_setting('app.current_tenant_id', true), '') IS NULL)
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );
COMMIT;
