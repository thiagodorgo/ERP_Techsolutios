-- Block B-APP-AUTORIDADE-a (fatia a — BFF MÓVEL da AUTORIDADE): tabela NOVA "authority_mobile_sessions" — a SESSÃO
-- PERSISTENTE do PWA mobile (D-APP-AUTH). O jti cunhado no login móvel vive numa LINHA (revoked_at NULL) e o logout
-- a carimba; a revogação é o ÚNICO grampo de invalidação server-side (o token JWE sozinho NÃO prova vida).
--
-- ADITIVA / UP-ONLY (C7.5) — NENHUM DROP/ALTER destrutivo em tabela viva. Só CREATE TABLE (NOVA) + índices
-- tenant-first + UNIQUE(tenant_id,jti) + FK tenant RESTRICT (I9) + RLS ENABLE+FORCE+POLICY. Back-relation no schema
-- Prisma (Tenant.authority_mobile_sessions) é metadata-only; nenhuma coluna nova em tabela existente.
--
-- TABELA MUTÁVEL — SEM TRIGGER APPEND-ONLY (justificado, D-APP-AUTH): a sessão MÓVEL é ESTADO OPERACIONAL que muda
-- por desenho (revoked_at no logout). A trilha PROBATÓRIA do ACESSO vive no PortalAccessLog (append-only, ação
-- LOGIN). Integridade = RLS FORCE + jti/credential nunca em claro fora da JWE.
--
-- tenant_id 1º em todo índice composto (I9). RLS clona 20260849000000_add_authority_credential (o BFF móvel só
-- escreve/lê sob o tenant vinculado via withTenantRls — mata o cross-tenant no findByJti/revoke).
--
-- Rollback (runbook — tabela NOVA, nada mais criado):
--   DROP TABLE IF EXISTS "authority_mobile_sessions" CASCADE;

BEGIN;

-- CreateTable
CREATE TABLE "authority_mobile_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "jti" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "authority_mobile_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (tenant_id 1º em todos)
CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_id_key" ON "authority_mobile_sessions"("tenant_id", "id");
-- Chave natural da SESSÃO: no máx. 1 linha por (tenant, jti) — viva ou revogada (anti-duplicata atômica).
CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_jti_key" ON "authority_mobile_sessions"("tenant_id", "jti");
-- Varredura de sessões ATIVAS (revoked_at NULL) por tenant.
CREATE INDEX "authority_mobile_sessions_tenant_id_revoked_at_idx" ON "authority_mobile_sessions"("tenant_id", "revoked_at");

-- AddForeignKey (tenant-first; RESTRICT — I9: nada cascateia; a sessão some só por revogação lógica/DROP do PR)
ALTER TABLE "authority_mobile_sessions" ADD CONSTRAINT "authority_mobile_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS (clona 20260849000000_add_authority_credential). O BFF móvel escreve/lê SEMPRE sob withTenantRls(tenant
-- vinculado); jamais vê a sessão de outro tenant (mata o cross-tenant no findByJti/revoke/logout).
ALTER TABLE "authority_mobile_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "authority_mobile_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "authority_mobile_sessions_tenant_isolation" ON "authority_mobile_sessions"
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
