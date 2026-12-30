import assert from "node:assert/strict";
import type { Server } from "node:http";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import {
  getMemoryUserAccessScopeStoreForTests,
  resetUserAccessScopeRuntimeForTests,
} from "../src/modules/core-saas/services/user-access-scope.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { PlatformOrganizationsService } from "../src/modules/platform/platform-organizations.service.js";
import { InMemoryPlatformOrganizationsRepository } from "../src/modules/platform/platform-organizations.repository.js";
import { InMemoryBillingProfileRepository } from "../src/modules/subscription-billing/billing-profile/billing-profile.js";
import { InMemoryEconomicGroupsRepository, readMemoryLinkedAccounts } from "../src/modules/subscription-billing/economic-groups/economic-groups.repository.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";
import { createDefaultSubscriptionsService } from "../src/modules/subscription-billing/subscription-billing.service.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";

// B-SEG-ADMIN-ESCOPO no modo em memória: CA-01 e CA-02, sem a corrida (essa é do Postgres, na suíte -db).

const PLATAFORMA = "usr_platform_test";

async function montar() {
  resetUserAccessScopeRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const registry = new CoreSaasRegistry(store);
  const core = new MemoryCoreSaasAdapter(registry, async () => undefined);
  const organizations = new InMemoryPlatformOrganizationsRepository();
  const groupsRepository = new InMemoryEconomicGroupsRepository((id) => readMemoryLinkedAccounts(registry, id));
  const groups = new EconomicGroupsService(groupsRepository, {
    getTenant: async (id: string) => {
      const row = await organizations.findById(id);
      return row ? { id: row.id, slug: row.slug, name: row.name } : null;
    },
    listTenantIds: async () => (await organizations.list()).map((row) => row.id),
  });
  const platform = new PlatformOrganizationsService(
    organizations,
    groups,
    await createDefaultSubscriptionsService(),
    new InMemoryBillingProfileRepository(),
    core,
    // O console e o Core SaaS usam armazéns diferentes em memória: a organização nasce nos dois com o mesmo id.
    (row) => {
      store.saveTenant({ id: row.id, name: row.name, status: "active", modules: [], createdAt: row.createdAt });
    },
    undefined,
    async () => undefined,
  );
  return { core, registry, platform, store, groupsRepository, groups, organizations };
}

const escopos = async (tenantId: string, userId: string) =>
  (await getMemoryUserAccessScopeStoreForTests().listByUserForTenant(userId, tenantId)).map((row) => row.scope_type);

const cabecalhos = (tenantId: string, userId: string) => ({
  "x-tenant-id": tenantId,
  "x-user-id": userId,
  "x-role": "tenant_admin",
});

async function comServidor(core: MemoryCoreSaasAdapter, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = createApp(core).listen(0);
  try {
    await run(await getBaseUrl(server));
  } finally {
    await closeServer(server);
  }
}

test("B-SEG-ADMIN-ESCOPO CA-01 em memória: o primeiro administrador nasce com a organização inteira, nos dois caminhos", async () => {
  const { core, platform, registry, groupsRepository, groups, organizations, store } = await montar();

  const comAdmin = await platform.createTenant(
    { name: "Filial Um", group: { name: "Grupo Um" }, admin: { name: "Admin Um", email: "um@example.invalid" } },
    PLATAFORMA,
  );
  assert.equal(comAdmin.provisioning.admin.status, "done");
  const [adminUm] = registry.listUsersForTenant(comAdmin.organization.id);
  assert.ok(adminUm);
  assert.deepEqual(await escopos(comAdmin.organization.id, adminUm.id), ["ORGANIZATION"]);

  const grupoExistente = await groupsRepository.createGroup({ name: "Grupo Dois", notes: null, createdBy: null });
  const filialDois = await platform.createTenant(
    { name: "Filial Dois", group: { id: grupoExistente.id }, admin: { name: "Admin Dois", email: "dois@example.invalid" } },
    PLATAFORMA,
  );
  assert.equal(filialDois.provisioning.admin.status, "done");
  assert.equal(filialDois.organization.group?.id, grupoExistente.id);
  const [adminDois] = registry.listUsersForTenant(filialDois.organization.id);
  assert.ok(adminDois);
  assert.deepEqual(await escopos(filialDois.organization.id, adminDois.id), ["ORGANIZATION"]);

  // O cadastro antigo já existia sem admin antes de receber o primeiro pela porta avulsa.
  const grupoLegado = await groupsRepository.createGroup({ name: "Grupo Legado", notes: null, createdBy: null });
  const { organization: legada } = await organizations.create({ name: "Filial Legada", group: null, actorUserId: PLATAFORMA });
  store.saveTenant({ id: legada.id, name: legada.name, status: "active", modules: [], createdAt: legada.createdAt });
  await groups.addMember(grupoLegado.id, { tenantId: legada.id, actorId: PLATAFORMA });
  const { user: adminLegado } = await platform.createTenantAdminUser(
    legada.id,
    { name: "Admin Legado", email: "legado@example.invalid", accessScope: "ORGANIZATION" },
    PLATAFORMA,
  );
  assert.deepEqual(await escopos(legada.id, adminLegado.id), ["ORGANIZATION"]);

  await comServidor(core, async (baseUrl) => {
    for (const [tenantId, adminId] of [
      [comAdmin.organization.id, adminUm.id],
      [filialDois.organization.id, adminDois.id],
      [legada.id, adminLegado.id],
    ] as const) {
      const alvo = registry.createUser({
        tenantId,
        name: "Operador",
        email: `operador-${adminId}@example.invalid`,
        roles: ["operator"],
      });
      const path = `/api/v1/users/${alvo.id}/access-scope`;
      const gravado = await requestJson(baseUrl, path, {
        method: "PUT",
        headers: cabecalhos(tenantId, adminId),
        body: { expected_scopes: [], scopes: [{ scope_type: "ORGANIZATION" }] },
      });
      assert.equal(gravado.status, 200, JSON.stringify(gravado.body));
      const lido = await requestJson(baseUrl, path, { headers: cabecalhos(tenantId, adminId) });
      assert.equal(lido.status, 200, JSON.stringify(lido.body));
    }
  });
});

test("B-SEG-ADMIN-ESCOPO CA-02 em memória: só o primeiro ativo, só pelo console e só administrador", async () => {
  const { core, platform, registry } = await montar();
  const { organization } = await platform.createTenant(
    { name: "Filial Três", group: { name: "Grupo Três" }, admin: { name: "Admin A", email: "a@example.invalid" } },
    PLATAFORMA,
  );
  const tenantId = organization.id;
  const [primeiro] = registry.listUsersForTenant(tenantId);
  assert.ok(primeiro);

  await assert.rejects(
    platform.createTenantAdminUser(tenantId, { name: "Admin B", email: "b@example.invalid" }, PLATAFORMA),
    (error: unknown) => (error as { reason?: string }).reason === "access_scope_required",
  );
  assert.equal(registry.listUsersForTenant(tenantId).length, 1);
  const segundo = await platform.createTenantAdminUser(tenantId, { name: "Admin B", email: "b@example.invalid", accessScope: "ORGANIZATION" }, PLATAFORMA);
  assert.deepEqual(await escopos(tenantId, segundo.user.id), ["ORGANIZATION"]);

  // Pela rota da organização, o campo do corpo é ignorado — com alcance total já concedido e também sem ninguém com ele.
  await comServidor(core, async (baseUrl) => {
    const criar = async (email: string, role: string, cpf: string) => {
      const response = await requestJson(baseUrl, "/api/v1/users", {
        method: "POST",
        headers: cabecalhos(tenantId, primeiro.id),
        body: { name: "Pela rota", email, cpf, roles: [role], firstManagerScope: "organization", platformActorUserId: "forjado" },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return (response.body.data as { id: string }).id;
    };
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: primeiro.id, actorUserId: primeiro.id, scopes: [] });
    assert.deepEqual(await escopos(tenantId, await criar("rota-admin@example.invalid", "tenant_admin", "11144477735")), []);
    assert.deepEqual(await escopos(tenantId, await criar("rota-operador@example.invalid", "operator", "52998224725")), []);
  });

  // O único com alcance total está inativo: o próximo do console recebe.
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: primeiro.id, actorUserId: primeiro.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  registry.updateUser({ tenantId, userId: primeiro.id, status: "inactive" });
  const terceiro = await platform.createTenantAdminUser(tenantId, { name: "Admin C", email: "c@example.invalid", accessScope: "ORGANIZATION" }, PLATAFORMA);
  assert.deepEqual(await escopos(tenantId, terceiro.user.id), ["ORGANIZATION"]);

  await assert.rejects(
    core.createUser({
      tenantId, name: "Gestor", email: "gestor@example.invalid", roles: ["manager"], firstManagerScope: "organization",
    }),
    (error: unknown) => (error as { reason?: string }).reason === "first_manager_scope_requires_admin",
  );
  assert.equal(registry.listUsersForTenant(tenantId).some((user) => user.email === "gestor@example.invalid"), false);
});
