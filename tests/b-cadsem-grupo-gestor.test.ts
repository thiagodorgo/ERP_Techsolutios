// F20 (CA-F20-2) · T-65 funcional — o grupo econômico nasce com gestor responsável (sem banco; o banco é
// `tests/b-cadsem-grupo-gestor-db.test.ts`). Cobre: o 422 `manager_required` sem gestor (nada grava); o 422
// `manager_not_eligible` para identidade inexistente/sem conta ativa (recusa única, sem revelar qual caso é); o
// nascimento com gestor elegível (grupo + marca na mesma movimentação); a porta dupla da rota (criar grupo exige
// `platform:billing:manage` E nomear gestor exige `platform:users:create_admin` — item 2 do orquestrador de 26/12,
// cada uma sozinha → 403 e nada grava); e o item 5: organização cujo grupo NASCE JUNTO nomeia o admin criado com
// ela; organização que entra em grupo JÁ EXISTENTE não nomeia ninguém.
//
// MUTAÇÃO LITERAL QUE ESTE ARQUIVO MATA (com o -db): M-65 `manager_required` → `_manager_required` em
// `economic-groups.service.ts` → o caso "grupo sem gestor é recusado sem gravar" e o HTTP "sem gestor" falham.

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

import { InMemoryEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.repository.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";
import { InMemoryPlatformOrganizationsRepository } from "../src/modules/platform/platform-organizations.repository.js";
import { PlatformOrganizationsService, type GroupManagerNominator } from "../src/modules/platform/platform-organizations.service.js";
import { InMemoryBillingProfileRepository } from "../src/modules/subscription-billing/billing-profile/billing-profile.js";
import type { SubscriptionsService } from "../src/modules/subscription-billing/plans/subscriptions.service.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import * as factory from "../src/modules/subscription-billing/overview/overview.factory.js";

process.env.CORE_SAAS_PERSISTENCE = process.env.CORE_SAAS_PERSISTENCE ?? "memory";
process.env.NODE_ENV = process.env.NODE_ENV ?? "test";

const ORG_A = "00000000-0000-4000-8000-00000000000a";
const MANAGER_IDENTITY = "00000000-0000-4000-8000-0000000000e1";
const ADMIN_USER_ID = "00000000-0000-4000-8000-00000000ad01";
const ACTOR_USER_ID = "00000000-0000-4000-8000-0000000000ff";

function setup() {
  const repository = new InMemoryEconomicGroupsRepository();
  repository.addEligibleManager({ identityId: MANAGER_IDENTITY, organizationId: ORG_A, userId: "00000000-0000-4000-8000-0000000000u1" });
  const service = new EconomicGroupsService(repository, { getTenant: async () => null, listTenantIds: async () => [] });
  return { repository, service };
}

test("grupo sem gestor é recusado sem gravar", async () => {
  const repository = new InMemoryEconomicGroupsRepository();
  const service = new EconomicGroupsService(repository, { getTenant: async () => null, listTenantIds: async () => [] });
  await assert.rejects(() => service.createGroup({ name: "Grupo", actorId: null }), (error: any) => error.statusCode === 422 && error.reason === "manager_required");
  assert.deepEqual(await repository.listGroups(), []);
});

test("gestor em branco ou ausente é a mesma recusa: 422 manager_required, nada grava", async () => {
  const { repository, service } = setup();
  for (const managerIdentityId of [undefined, null, "", "   "]) {
    await assert.rejects(
      () => service.createGroup({ name: `Grupo ${managerIdentityId ?? "nulo"}`, actorId: null, managerIdentityId }),
      (error: any) => error.statusCode === 422 && error.reason === "manager_required",
    );
  }
  assert.deepEqual(await repository.listGroups(), []);
});

test("identidade inelegível (não existe / sem conta ativa) é recusada sem gravar nada e sem revelar o caso", async () => {
  const { repository, service } = setup();
  const unknownIdentity = randomUUID();
  let caught: any;
  await assert.rejects(
    () => service.createGroup({ name: "Grupo Órfão", actorId: null, managerIdentityId: unknownIdentity }),
    (error: any) => {
      caught = error;
      return error.statusCode === 422 && error.reason === "manager_not_eligible";
    },
  );
  // A recusa não carrega organização, usuário nem existência da identidade: um reason só para os três casos.
  assert.equal(caught.reason, "manager_not_eligible");
  assert.ok(!String(caught.message).includes(ORG_A), "a mensagem não revela organização");
  assert.equal(caught.organizationId, undefined);
  assert.deepEqual(await repository.listGroups(), []);
});

test("grupo nasce com gestor elegível: grupo e marca do gestor gravados juntos", async () => {
  const { repository, service } = setup();
  const group = await service.createGroup({ name: "Grupo Com Gestor", notes: "nota", actorId: ACTOR_USER_ID, managerIdentityId: MANAGER_IDENTITY });
  const groups = await repository.listGroups();
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.id, group.id);
  const managers = repository.listBirthManagers(group.id);
  assert.equal(managers.length, 1);
  assert.equal(managers[0]!.identityId, MANAGER_IDENTITY);
  assert.equal(managers[0]!.organizationId, ORG_A);
  assert.equal(managers[0]!.grantedBy, ACTOR_USER_ID);
});

test("nome duplicado continua 409 group_name_exists mesmo com gestor elegível", async () => {
  const { repository, service } = setup();
  await service.createGroup({ name: "Grupo Um", actorId: null, managerIdentityId: MANAGER_IDENTITY });
  await assert.rejects(
    () => service.createGroup({ name: "  grupo um ", actorId: null, managerIdentityId: MANAGER_IDENTITY }),
    (error: any) => error.statusCode === 409 && error.reason === "group_name_exists",
  );
  assert.equal((await repository.listGroups()).length, 1);
});

// -----------------------------------------------------------------------------------------------
// Item 2 do orquestrador (26/12) — a porta dupla da rota, por HTTP: criar grupo exige AS DUAS permissões; quem tem
// só uma recebe 403 `platform_permission_required` e nada grava.
// -----------------------------------------------------------------------------------------------

const BASE = "/api/v1/platform/billing/economic-groups";

function headersOf(permissions: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": "ten_f20",
    "x-user-id": ACTOR_USER_ID,
    "x-role": "super_admin",
    "x-permissions": permissions,
  };
}

async function withApp(run: (post: (permissions: string, body: unknown) => Promise<{ status: number; body: any }>) => Promise<void>): Promise<void> {
  factory.resetOverviewRuntimeForTests();
  const { createApp } = await import("../src/app.js");
  const server: Server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${BASE}`;
  try {
    await run(async (permissions, body) => {
      const response = await fetch(baseUrl, { method: "POST", headers: headersOf(permissions), body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    factory.resetOverviewRuntimeForTests();
  }
}

function memoryGroups(): InMemoryEconomicGroupsRepository {
  return factory.getMemoryOverviewEconomicGroupsForTests();
}

test("HTTP · só platform:billing:manage → 403 e nada grava", async () => {
  await withApp(async (post) => {
    const response = await post("platform:billing:manage", { name: "Grupo Sem Create Admin", managerIdentityId: MANAGER_IDENTITY });
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "platform_permission_required");
    assert.match(response.body.error.message, /platform:users:create_admin/);
    assert.deepEqual(await memoryGroups().listGroups(), []);
  });
});

test("HTTP · só platform:users:create_admin → 403 e nada grava", async () => {
  await withApp(async (post) => {
    const response = await post("platform:users:create_admin", { name: "Grupo Sem Billing", managerIdentityId: MANAGER_IDENTITY });
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "platform_permission_required");
    assert.match(response.body.error.message, /platform:billing:manage/);
    assert.deepEqual(await memoryGroups().listGroups(), []);
  });
});

test("HTTP · as duas permissões passam da porta; sem gestor no corpo → 422 manager_required e nada grava", async () => {
  await withApp(async (post) => {
    const both = "platform:billing:manage,platform:users:create_admin";
    const response = await post(both, { name: "Grupo Sem Gestor No Corpo" });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.reason, "manager_required");
    assert.deepEqual(await memoryGroups().listGroups(), []);
  });
});

test("HTTP · as duas permissões + gestor elegível → 201 com o grupo; a marca do gestor fica gravada", async () => {
  await withApp(async (post) => {
    memoryGroups().addEligibleManager({ identityId: MANAGER_IDENTITY, organizationId: ORG_A, userId: "00000000-0000-4000-8000-0000000000u1" });
    const response = await post("platform:billing:manage,platform:users:create_admin", { name: "Grupo Pela Rota", managerIdentityId: MANAGER_IDENTITY });
    assert.equal(response.status, 201);
    const groupId = response.body.data.id as string;
    assert.ok(groupId);
    const managers = memoryGroups().listBirthManagers(groupId);
    assert.equal(managers.length, 1);
    assert.equal(managers[0]!.identityId, MANAGER_IDENTITY);
  });
});

test("HTTP · as duas permissões + gestor inelegível → 422 manager_not_eligible e nada grava", async () => {
  await withApp(async (post) => {
    const response = await post("platform:billing:manage,platform:users:create_admin", { name: "Grupo Inelegível", managerIdentityId: randomUUID() });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.reason, "manager_not_eligible");
    assert.deepEqual(await memoryGroups().listGroups(), []);
  });
});

// -----------------------------------------------------------------------------------------------
// Item 5 do orquestrador (26/12) — criação de organização: o admin criado com ela vira gestor SÓ quando o grupo
// nasce junto; organização que entra em grupo JÁ EXISTENTE nunca torna ninguém gestor dele.
// -----------------------------------------------------------------------------------------------

function makeOrganizationService(nominator?: GroupManagerNominator) {
  const organizations = new InMemoryPlatformOrganizationsRepository();
  const groupRepository = new InMemoryEconomicGroupsRepository();
  const directory = {
    getTenant: async (id: string) => {
      const row = await organizations.findById(id);
      return row ? { id: row.id, slug: row.slug, name: row.name } : null;
    },
    listTenantIds: async () => (await organizations.list()).map((row) => row.id),
  };
  const groups = new EconomicGroupsService(groupRepository, directory);
  const subscriptions = {
    getSubscription: async () => { throw new Error("sem assinatura em memória"); },
    getHistory: async () => [],
    putSubscription: async () => undefined,
    getPlansSummary: async () => [],
  } as unknown as SubscriptionsService;
  const core = {
    createUser: async (input: { name: string; email: string }) => ({ id: ADMIN_USER_ID, name: input.name, email: input.email, roles: ["tenant_admin"], status: "active" }),
  } as unknown as ICoreSaasService;
  const service = new PlatformOrganizationsService(organizations, groups, subscriptions, new InMemoryBillingProfileRepository(), core, () => undefined, undefined, undefined, nominator);
  return { service, groupRepository };
}

test("organização que nasce COM o grupo: o admin criado com ela é nomeado gestor", async () => {
  const calls: Array<{ groupId: string; organizationId: string; userId: string; actorUserId: string }> = [];
  const { service, groupRepository } = makeOrganizationService(async (input) => { calls.push(input); });
  const result = await service.createTenant({ name: "Org Nova", group: { name: "Grupo Nascimento" }, admin: { name: "Admin Nova", email: "admin@orgnova.example" } }, ACTOR_USER_ID);
  assert.equal(result.provisioning.admin.status, "done");
  assert.equal(calls.length, 1);
  const [birth] = await groupRepository.listGroups();
  assert.equal(calls[0]!.groupId, birth!.id);
  assert.equal(calls[0]!.organizationId, result.organization.id);
  assert.equal(calls[0]!.userId, ADMIN_USER_ID);
  assert.equal(calls[0]!.actorUserId, ACTOR_USER_ID);
});

test("organização que entra em grupo JÁ EXISTENTE: ninguém vira gestor", async () => {
  const calls: Array<{ groupId: string }> = [];
  const { service, groupRepository } = makeOrganizationService(async (input) => { calls.push(input); });
  const first = await service.createTenant({ name: "Org Pioneira", group: { name: "Grupo Antigo" }, admin: { name: "Admin Pioneira", email: "admin@pioneira.example" } }, ACTOR_USER_ID);
  assert.equal(first.provisioning.admin.status, "done");
  assert.equal(calls.length, 1);
  calls.length = 0;
  const [group] = await groupRepository.listGroups();
  const second = await service.createTenant({ name: "Org Que Entra", group: { id: group!.id }, admin: { name: "Admin Que Entra", email: "admin@queentra.example" } }, ACTOR_USER_ID);
  assert.equal(second.provisioning.admin.status, "done");
  assert.deepEqual(calls, [], "entrar em grupo existente não nomeia gestor");
});

test("organização sem admin: grupo nasce, ninguém é nomeado", async () => {
  const calls: Array<{ groupId: string }> = [];
  const { service } = makeOrganizationService(async (input) => { calls.push(input); });
  const result = await service.createTenant({ name: "Org Sem Admin", group: { name: "Grupo Sem Admin" } }, ACTOR_USER_ID);
  assert.equal(result.provisioning.admin.status, "skipped");
  assert.deepEqual(calls, []);
});
