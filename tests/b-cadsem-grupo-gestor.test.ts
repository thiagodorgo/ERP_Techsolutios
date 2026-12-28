import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { createPlatformRouter } from "../src/modules/platform/platform.routes.js";
import { InMemoryPlatformTenantDetailRepository } from "../src/modules/platform/platform-tenant-detail.repository.js";
import { PlatformTenantDetailService } from "../src/modules/platform/platform-tenant-detail.service.js";

import { InMemoryEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.repository.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";
import { firstGroupAccount, type GroupAccount } from "../src/modules/subscription-billing/economic-groups/first-group-account.js";
import { createEconomicGroupManagersPlatformRouter } from "../src/modules/subscription-billing/economic-groups/economic-group-managers.routes.js";
import { setEconomicGroupManagersRepositoryForTests } from "../src/modules/subscription-billing/economic-groups/economic-group-managers.factory.js";
import { createEconomicGroupsPlatformRouter } from "../src/modules/subscription-billing/economic-groups/economic-groups.routes.js";
import { getMemoryOverviewTenantListForTests, resetOverviewRuntimeForTests, setOverviewRuntimeOverridesForTests } from "../src/modules/subscription-billing/overview/overview.factory.js";

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const ACTOR = randomUUID();
const TODAY = "2026-03-01";
const NOW = new Date(`${TODAY}T15:00:00Z`);

function account(tenantId: string, created = "2026-01-01", patch: Partial<Omit<GroupAccount, "memberSince">> = {}) {
  return {
    tenantId, userId: randomUUID(), identityId: randomUUID(), name: "Gestor", organizationName: "Organização",
    status: "active", organizationWideAdmin: true, createdAt: new Date(created), ...patch,
  };
}

function setup() {
  const repository = new InMemoryEconomicGroupsRepository();
  const find = (id: string) => id === ORG_A || id === ORG_B ? { id, name: "Organização", slug: "org" } : null;
  const service = new EconomicGroupsService(repository, {
    getTenant: async (id) => find(id), listTenantIds: async () => [ORG_A, ORG_B],
  }, () => NOW);
  return { repository, service };
}

test("CA-1 · primeira conta pela entrada efetiva, criação e id", () => {
  const a = { ...account(ORG_A), userId: "a", memberSince: new Date("2026-03-01") };
  const b = { ...account(ORG_B, "2026-02-01"), userId: "b", memberSince: new Date("2026-02-01") };
  const tie = { ...a, userId: "z" };
  assert.equal(firstGroupAccount([b, a]), b, "organização com conta mais antiga entrou depois");
  assert.equal(firstGroupAccount([{ ...b, memberSince: a.memberSince }, a]), a, "empate na entrada efetiva usa criação");
  assert.equal(firstGroupAccount([tie, a]), a, "empate na entrada e criação usa id");
  const inactive = { ...b, status: "inactive", createdAt: new Date("2026-01-01") };
  assert.equal(firstGroupAccount([a, inactive]), inactive, "conta inativa permanece na ordenação");
});

test("CA-3 · primeira inativa, restrita ou ausente impede nascimento sem efeitos", async () => {
  for (const [reason, first] of [
    ["first_account_inactive", account(ORG_A, "2026-01-01", { status: "inactive" })],
    ["first_account_not_admin", account(ORG_A, "2026-01-01", { organizationWideAdmin: false })],
    ["group_without_account", undefined],
  ] as const) {
    const { repository, service } = setup();
    if (first) {
      repository.addAccount(first);
      repository.addAccount(account(ORG_A, "2026-02-01"));
    }
    await assert.rejects(service.createGroup({ name: "Grupo", tenantIds: [ORG_A], actorId: ACTOR }), { reason, statusCode: 422 });
    assert.deepEqual(await repository.listGroups(), []);
    assert.deepEqual(await repository.listMembershipsOfTenants([ORG_A]), []);
    assert.deepEqual(repository.managers.listAuditEvents(), []);
    assert.deepEqual(repository.listCreationTrails(), []);
  }
});

const detailUsers = new Map<string, { id: string; name: string; email: string }[]>();

async function withRoutes(
  repository: InMemoryEconomicGroupsRepository,
  work: (call: (method: string, suffix: string, body?: unknown, permissions?: string) => Promise<{ status: number; body: any }>) => Promise<void>,
) {
  resetOverviewRuntimeForTests();
  for (const tenantId of [ORG_A, ORG_B]) getMemoryOverviewTenantListForTests().upsert({ tenantId, tenantName: "Organização", slug: "org" });
  setOverviewRuntimeOverridesForTests({ groupsRepository: repository, clock: () => NOW });
  setEconomicGroupManagersRepositoryForTests(repository.managers);
  const app = express();
  app.use(express.json({ strict: false }));
  app.use((req, _res, next) => {
    if (req.header("x-synthetic-auth") === "enabled") {
      req.actor = { tenantId: ORG_A, userId: ACTOR, email: "platform@example.invalid", roles: ["super_admin"],
        authType: "jwt" };
    }
    next();
  });
  const detailService = new PlatformTenantDetailService(new InMemoryPlatformTenantDetailRepository(
    [ORG_A, ORG_B].map((id) => ({ id, name: "Organização", status: "active", users: detailUsers.get(id) ?? [] })),
  ));
  app.use(createPlatformRouter(undefined, undefined, undefined, async () => detailService));
  app.use(createEconomicGroupsPlatformRouter(), createEconomicGroupManagersPlatformRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/economic-groups`;
  try {
    await work(async (method, suffix, body, permissions) => {
      const headers = permissions === undefined ? { "x-synthetic-auth": "enabled" } : {
        "x-tenant-id": ORG_A, "x-user-id": ACTOR, "x-role": "super_admin", "x-permissions": permissions,
      };
      const response = await fetch(base + suffix, {
        method,
        headers: { ...headers, "content-type": "application/json" } as Record<string, string>,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : {} };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setEconomicGroupManagersRepositoryForTests(undefined);
    resetOverviewRuntimeForTests();
    detailUsers.clear();
  }
}

test("CA-2 · POST sem primeira organização devolve 422 sem criar grupo", async () => {
  const { repository } = setup();
  await withRoutes(repository, async (call) => {
    for (const tenantIds of [undefined, []]) {
      const { status, body } = await call("POST", "", { name: "Grupo sem organização", tenantIds });
      assert.equal(status, 422);
      assert.equal(body.error.reason, "first_organization_required");
      assert.deepEqual(await repository.listGroups(), []);
    }
    for (const permission of ["platform:billing:manage", "platform:users:create_admin"]) {
      const refused = await call("POST", "", { name: "Grupo", tenantIds: [ORG_A] }, permission);
      assert.equal(refused.status, 403);
      assert.equal(refused.body.error.reason, "platform_permission_required");
    }
    assert.deepEqual(await repository.listMembershipsOfTenants([ORG_A]), []);
    assert.deepEqual(repository.managers.listAuditEvents(), []);
  });
});

test("CA-2/T-7A · grupo, vínculo, par e trilhas, com projeção pública sem identidade", async () => {
  const { repository, service } = setup();
  const first = account(ORG_A);
  repository.addAccount(first);
  await withRoutes(repository, async (call) => {
    const result = await call("POST", "", { name: "Grupo", tenantIds: [ORG_A] });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const id = result.body.data.id;
    assert.equal(result.body.data.memberCount, 1);
    const marks = repository.managers.listMarks(id);
    assert.deepEqual(marks.map((row) => [row.originTenantId, row.originUserId, row.identityId]), [[ORG_A, first.userId, first.identityId]]);
    assert.equal(repository.managers.listAuditEvents().length, 2);
    assert.equal(repository.listCreationTrails().length, 1);
    assert.equal(repository.listAuditEvents().length, 1);
    const detail = await call("GET", `/${id}`);
    assert.deepEqual(detail.body.data.manager, { name: first.name, organizationName: first.organizationName });
    repository.addAccount(account(ORG_B, "2026-02-01", { identityId: first.identityId }));
    await service.putMembers(id, { tenantIds: [ORG_A, ORG_B], actorId: ACTOR });
    repository.addAccount({ ...first, status: "inactive" });
    assert.equal((await call("GET", `/${id}`)).body.data.manager, null);
  });
});

test("T-4A/T-7B/CA-5 · corpo exato, ator, repetição e último gestor", async () => {
  const { repository, service } = setup();
  const first = account(ORG_A);
  repository.addAccount(first);
  const group = await repository.createGroup({ name: "Legado", createdBy: null, notes: null });
  await service.putMembers(group.id, { tenantIds: [ORG_A], actorId: ACTOR });
  const path = `/${group.id}/managers`;
  await withRoutes(repository, async (call) => {
    const selection = { organizationId: ORG_A, userId: first.userId, reason: "Regularização" };
    const denied = await call("POST", path, selection, "platform:billing:read");
    assert.deepEqual([denied.status, denied.body.error.reason], [403, "platform_permission_required"]);
    const unauthenticated = await call("POST", path, selection, "platform:users:create_admin");
    assert.deepEqual([unauthenticated.status, unauthenticated.body.error.reason], [403, "platform_actor_required"]);
    for (const body of [null, [], "texto", { organizationId: ORG_A }, { ...selection, userId: "inválido" }, { ...selection, reason: " \t " }, { ...selection, resumePendingAccess: true }]) {
      const result = await call("POST", path, body);
      assert.deepEqual([result.status, result.body.error?.reason], [422, "invalid_group_manager_body"]);
    }
    assert.deepEqual(repository.managers.listMarks(group.id), []);
    assert.deepEqual(repository.managers.listAuditEvents(), []);

    const initial = await call("POST", path);
    assert.equal(initial.status, 201, JSON.stringify(initial.body));
    const before = repository.managers.listAuditEvents().length;
    const same = await call("POST", path, selection);
    assert.deepEqual([same.status, same.body.error.reason], [409, "already_group_manager"]);
    const repeated = await call("POST", path, {});
    assert.deepEqual([repeated.status, repeated.body.error.reason], [409, "already_group_manager"]);
    const removed = await call("DELETE", `${path}/${initial.body.data.managerId}`);
    assert.deepEqual([removed.status, removed.body.error.reason], [409, "group_manager_required"]);
    assert.equal(repository.managers.listAuditEvents().length, before);
    assert.equal(repository.managers.listMarks(group.id)[0]?.revokedAt, null);
    const removedRoute = await call("GET", "/manager" + "-candidates");
    assert.deepEqual([removedRoute.status, removedRoute.body.error.reason], [404, "group_not_found"]);
  });
});

test("CA-2/T-7A · console em memória cria a marca e mantém o convite depois da nomeação", async (t) => {
  resetOverviewRuntimeForTests();
  const [{ createDefaultPlatformOrganizationsService }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, factory] = await Promise.all([
    import("../src/modules/platform/platform-organizations.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/subscription-billing/overview/overview.factory.js"),
  ]);
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const service = await createDefaultPlatformOrganizationsService(new MemoryCoreSaasAdapter(registry));
  const repository = factory.getMemoryOverviewEconomicGroupsForTests();
  await assert.rejects(service.createTenant({ name: "Organização", group: { name: "Grupo" } }, ACTOR), { reason: "first_account_required" });
  const failedNomination = t.mock.method(repository.managers, "recordInitial", () => { throw new Error("falha na nomeação"); });
  const failed = await service.createTenant({
    name: "Organização com falha", group: { name: "Grupo com falha" },
    admin: { name: "Primeiro admin", email: "failed@example.invalid" },
  }, ACTOR);
  assert.equal(failed.provisioning.group.status, "failed");
  assert.equal(failed.organization.group, null);
  assert.deepEqual(await repository.listGroups(), []);
  assert.deepEqual(await repository.listMembershipsOfTenants([failed.organization.id]), []);
  assert.deepEqual(repository.listAuditEvents(), []);
  assert.deepEqual(repository.managers.listAuditEvents(), []);
  assert.deepEqual(repository.listCreationTrails(), []);
  failedNomination.mock.restore();
  const created = await service.createTenant({
    name: "Organização", group: { name: "Grupo" }, admin: { name: "Primeiro admin", email: "first@example.invalid" },
  }, ACTOR);
  assert.deepEqual([created.provisioning.group.status, created.provisioning.admin.status], ["done", "done"]);
  const groupId = created.organization.group!.id;
  const mark = repository.managers.listMarks(groupId)[0]!;
  assert.equal(mark.originTenantId, created.organization.id);
  assert.equal(mark.identityId, registry.findLinkedIdentityForUser({ tenantId: mark.originTenantId!, userId: mark.originUserId! }));
  assert.equal(repository.managers.listAuditEvents().length, 2);
  assert.equal(created.invitation, undefined);
  const joined = await service.createTenant({
    name: "Outra organização", group: { id: groupId },
    admin: { name: "Admin da filial", email: "filial@example.invalid" },
  }, ACTOR);
  assert.equal(joined.organization.group?.id, groupId);
  assert.deepEqual(repository.managers.listMarks(groupId).map((row) => row.id), [mark.id]);
});


test("detalhe fornece id da conta aceito na sucessão e rejeita conta de outra organização", async () => {
  const { repository, service } = setup();
  const first = account(ORG_A, "2026-01-01");
  const next = account(ORG_A, "2026-02-01");
  const other = account(ORG_B, "2026-01-01");
  repository.addAccount(first);
  repository.addAccount(next);
  repository.addAccount(other);
  const group = await service.createGroup({ name: "Grupo", tenantIds: [ORG_A], actorId: ACTOR });
  detailUsers.set(ORG_A, [{ id: next.userId, name: "Gestor", email: "gestor@example.invalid" }]);
  detailUsers.set(ORG_B, [{ id: other.userId, name: "Outro", email: "outro@example.invalid" }]);
  await withRoutes(repository, async (call) => {
    const a = await call("GET", `/../tenants/${ORG_A}/detail`);
    const b = await call("GET", `/../tenants/${ORG_B}/detail`);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.data.users[0].id, next.userId);
    assert.notEqual(a.body.data.users[0].id, next.identityId);
    const invalid = await call("POST", `/${group.id}/managers`, { organizationId: ORG_A, userId: b.body.data.users[0].id, reason: "Sucessão" });
    assert.equal(invalid.status, 409);
    assert.equal(invalid.body.error.reason, "group_manager_origin_invalid");
    const valid = await call("POST", `/${group.id}/managers`, { organizationId: ORG_A, userId: a.body.data.users[0].id, reason: "Sucessão" });
    assert.equal(valid.status, 201);
    assert.equal(valid.body.data.accounts[0].userId, next.userId);
  });
});
