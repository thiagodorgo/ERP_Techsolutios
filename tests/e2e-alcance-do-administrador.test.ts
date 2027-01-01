import assert from "node:assert/strict";
import test from "node:test";

import { garantirAlcanceDaDemonstracao, liberarViaturasDaDemonstracao } from "./e2e/apoio/banco.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { InMemoryPriceTableRepository } from "../src/modules/price-tables/price-table.repository.js";
import { PriceTableService } from "../src/modules/price-tables/price-table.service.js";

// O administrador da organização demo do e2e cria a tabela de preços geral (jornadas-onda1). A regra (B-SEG-RECORTE-PATIO
// F02, PP-SEG-FILIAL-RECURSO) exige a organização inteira GRAVADA; a semente cria a pessoa sem alcance, e o preparo o grava.
const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const actor = { tenantId, userId, roles: ["tenant_admin" as const], permissions: [] };
const tabela = { name: "Tabela E2E", currency: "BRL", valid_from: "2026-12-01T00:00:00.000Z", scope: "PUBLIC_AGREEMENT" };

function servico(gravados: readonly PersistedUserAccessScope[]) {
  return new PriceTableService(
    new InMemoryPriceTableRepository(),
    undefined,
    { listByUserForTenant: async () => gravados },
    { listYardBranches: async () => [] },
  );
}

test("o preparo do e2e grava a organização inteira ao administrador demo, e só com ela a tabela geral nasce", async () => {
  await assert.rejects(servico([]).create(actor, tabela), { statusCode: 403, reason: "branch_scope_forbidden" });

  const gravados: Array<PersistedUserAccessScope & { tenant_id: string; user_id: string }> = [];
  await garantirAlcanceDaDemonstracao("admin.demo@example.com", {
    user: { findMany: async () => [{ id: userId, tenant_id: tenantId }] },
    userAccessScope: { createMany: async ({ data }) => { gravados.push(...data); } },
  });

  assert.deepEqual(gravados.map((linha) => [linha.tenant_id, linha.user_id, linha.scope_type]), [[tenantId, userId, "ORGANIZATION"]]);
  assert.equal((await servico(gravados).create(actor, tabela)).name, tabela.name);
});

test("o administrador recebe Veículos no perfil e o preparo preserva a liberação explícita do e2e", async () => {
  const tela = "screen:registry.vehicles";
  const plataformaId = "33333333-3333-4333-8333-333333333333";
  type Liberacao = { tenant_id: string; user_id: string; permission_id: string; effect: string; created_by_platform: string; updated_by_platform: string };
  const liberacoes: Liberacao[] = [];
  const permissoes = async () => (await new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "papel", key: "tenant_admin" } }] },
    { listPermissionsByRoleId: async () => ROLE_PERMISSIONS.tenant_admin.map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () => liberacoes.map(({ effect, permission_id }) => ({
        effect, starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key: permission_id },
      })),
    },
  ).resolveForActor({ tenantId, userId })).permissions;

  assert.equal((await permissoes()).includes(tela), true, "D-DONO-0101-FROTA-TABELA-APROVADA: administrador recebe Frota no perfil");
  await liberarViaturasDaDemonstracao("admin.demo@example.com", {
    user: { findMany: async ({ where }) => [{ id: where.email === "admin.demo@example.com" ? userId : plataformaId, tenant_id: tenantId }] },
    permission: { findUniqueOrThrow: async ({ where }) => ({ id: where.key }) },
    userPermissionGrant: { createMany: async ({ data }) => { liberacoes.push(...data); } },
  });

  assert.deepEqual(liberacoes.map((l) => [l.tenant_id, l.user_id, l.created_by_platform, l.updated_by_platform]), [[tenantId, userId, plataformaId, plataformaId]]);
  assert.equal((await permissoes()).includes(tela), true);
});
