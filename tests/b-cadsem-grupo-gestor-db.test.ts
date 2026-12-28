import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { accountsInOrganization } from "../src/modules/subscription-billing/economic-groups/first-group-account.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { todayBusinessDate } from "../src/modules/subscription-billing/economic-groups/membership.rules.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

const [
  { attachAuthenticatedActor }, { signAccessToken }, { createPlatformRouter },
  { createDefaultPlatformOrganizationsService }, { PrismaEconomicGroupManagersRepository },
  { setEconomicGroupManagersRepositoryForTests },
] = await Promise.all([
  import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
  import("../src/modules/auth/services/jwt.service.js"),
  import("../src/modules/platform/platform.routes.js"),
  import("../src/modules/platform/platform-organizations.service.js"),
  import("../src/modules/subscription-billing/economic-groups/economic-group-managers.prisma.js"),
  import("../src/modules/subscription-billing/economic-groups/economic-group-managers.factory.js"),
]);
type ManagersRepository = InstanceType<typeof PrismaEconomicGroupManagersRepository>;

const BASE = "/api/v1/platform";
const GROUPS = BASE + "/billing/economic-groups";
const TENANTS = BASE + "/tenants";
const today = todayBusinessDate(new Date());
const fixturePrefix = `gestor-${randomUUID()}-`;
const tag = () => fixturePrefix + randomUUID();
const day = new Date(`${today}T00:00:00Z`);
let db: PrismaClient;
let platformId: string;
let adminRoleId: string;
let token: string;
let limitedToken: string;
let actorId: string;
let core: ICoreSaasService;
let credential: Awaited<ReturnType<typeof import("../src/modules/auth/services/password.service.js").hashPassword>>;

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  const { prisma } = await import("../src/database/prisma.js");
  db = prisma;
  const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
  credential = await hashPassword("SenhaValidaParaFixture!123");
  platformId = (await db.tenant.upsert({
    where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" },
  })).id;
  adminRoleId = await seedRole("tenant_admin");
  const platformRoleId = await seedRole("super_admin");
  for (const key of ["platform:billing:manage", "platform:tenants:create", "platform:users:create_admin"]) {
    const permission = await db.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
    await db.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: platformRoleId, permission_id: permission.id } },
      update: {}, create: { role_id: platformRoleId, permission_id: permission.id },
    });
  }
  const admin = await seedAccount(platformId, { roleId: platformRoleId });
  actorId = admin.userId;
  token = await session(admin);
  const limited = await seedAccount(platformId, { roleId: platformRoleId });
  limitedToken = await session(limited);
  const permission = await db.permission.findUniqueOrThrow({ where: { key: "platform:users:create_admin" } });
  await db.userPermissionGrant.create({
    data: {
      tenant_id: platformId, user_id: limited.userId, permission_id: permission.id,
      effect: "deny", reason: "Fixture sem autorização para nomeação", created_by: actorId, updated_by: actorId,
    },
  });
  const [{ PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
  ]);
  core = new PrismaCoreSaasService(new PrismaCoreSaasStore(
    db, new repositories.TenantRepository(db), new repositories.UserRepository(db), new repositories.RoleRepository(db),
    new repositories.UserRoleRepository(db), new repositories.AuditLogRepository(db),
  ));
});

after(async () => {
  setEconomicGroupManagersRepositoryForTests(undefined);
  await db?.$disconnect();
});

async function seedRole(key: string): Promise<string> {
  return (await ensureSharedGlobalRole(db, { key, name: key })).id;
}

async function seedTenant(status = "active") {
  const name = tag();
  return (await db.tenant.create({ data: { name, slug: name, status } })).id;
}

async function seedAccount(tenantId: string, options: {
  status?: string; roleId?: string; identityId?: string; createdAt?: string; restricted?: boolean; organizationWide?: boolean;
} = {}) {
  const email = `${randomUUID()}@example.invalid`;
  const user = await db.user.create({ data: {
    tenant_id: tenantId, name: "Conta de teste", email, status: options.status ?? "active",
    created_at: new Date(options.createdAt ?? "2026-01-01T12:00:00Z"),
  } });
  const identityId = options.identityId ?? randomUUID();
  if (!options.identityId) await db.authIdentity.create({ data: { id: identityId } });
  await db.authIdentityLink.create({ data: { tenant_id: tenantId, user_id: user.id, identity_id: identityId, attached_via: "backfill" } });
  await db.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: options.roleId ?? adminRoleId } });
  await db.localAuthCredential.create({ data: { tenant_id: tenantId, user_id: user.id, email,
    password_hash: credential.password_hash, password_algorithm: credential.password_algorithm,
  } });
  if (options.restricted) {
    const branch = await db.branch.create({ data: { tenant_id: tenantId, name: "Filial da conta", code: user.id } });
    await db.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.id, scope_type: "BRANCH", branch_id: branch.id, created_by: user.id, updated_by: user.id,
    } });
  }
  if (options.organizationWide) {
    await db.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
    } });
  }
  return { tenantId, userId: user.id, identityId, email };
}

async function session(account: Awaited<ReturnType<typeof seedAccount>>) {
  const stored = await db.authSession.create({
    data: {
      tenant_id: account.tenantId, user_id: account.userId,
      refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 600_000),
    },
  });
  return signAccessToken({
    user_id: account.userId, tenant_id: account.tenantId, email: account.email,
    roles: ["super_admin"], session_id: stored.id,
  });
}

async function seedGroup(tenantIds: readonly string[]) {
  const group = await db.economicGroup.create({ data: { name: tag() } });
  await db.economicGroupMember.createMany({ data: tenantIds.map((tenant_id) => ({ tenant_id, group_id: group.id, valid_from: day })) });
  return group.id;
}

test("T-N9-3 · accountsInOrganization devolve só a organização pedida sob papel sem BYPASSRLS", async () => {
  const tenantA = await seedTenant();
  const tenantB = await seedTenant();
  const outsideTenant = await seedTenant();
  await seedGroup([tenantA, tenantB]);
  const accountA = await seedAccount(tenantA);
  const accountB = await seedAccount(tenantB, { identityId: accountA.identityId });
  await seedAccount(outsideTenant, { identityId: accountA.identityId });

  const role = await createEphemeralRole(db, process.env.DATABASE_URL!);
  try {
    await role.client.$transaction(async (tx) => {
      const roles = await tx.$queryRaw<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
        SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(roles, [{ rolname: role.roleName, rolsuper: false, rolbypassrls: false }]);
      for (const account of [accountA, accountB]) {
        const organization = { id: account.tenantId, name: "Organização de teste", status: "active" };
        const accounts = await accountsInOrganization(tx, organization, day, { identityId: account.identityId });
        assert.deepEqual(accounts.map(({ tenantId, userId, identityId }) => ({ tenantId, userId, identityId })), [
          { tenantId: account.tenantId, userId: account.userId, identityId: account.identityId },
        ]);
      }
    });
  } finally {
    await role.drop();
  }
});

async function withApp(
  work: (call: (method: string, path: string, body?: unknown, authorization?: string) => Promise<{ status: number; body: any }>) => Promise<void>,
  dependencies: { core?: ICoreSaasService; organizationsClient?: PrismaClient; managers?: ManagersRepository } = {},
) {
  const globalClient = globalThis as { prisma?: PrismaClient };
  const previous = globalClient.prisma;
  if (dependencies.organizationsClient) globalClient.prisma = dependencies.organizationsClient;
  const organizations = await createDefaultPlatformOrganizationsService(dependencies.core ?? core);
  globalClient.prisma = previous;
  setEconomicGroupManagersRepositoryForTests(dependencies.managers);
  const app = express();
  app.use(express.json());
  app.use(BASE, attachAuthenticatedActor(), createPlatformRouter(core, undefined, async () => organizations));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await work(async (method, path, body, authorization = token) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method, headers: { authorization: `Bearer ${authorization}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : {} };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setEconomicGroupManagersRepositoryForTests(undefined);
  }
}

function choose(account: { tenantId: string; userId: string }, reason = " Troca autorizada ") {
  return { organizationId: account.tenantId, userId: account.userId, reason };
}

async function live(groupId: string) {
  return db.economicGroupManager.findMany({ where: { group_id: groupId, revoked_at: null } });
}

async function counts() {
  const groups = await db.economicGroup.findMany({ where: { name: { startsWith: fixturePrefix } }, select: { id: true } });
  const groupIds = groups.map(({ id }) => id);
  const tenants = await db.tenant.findMany({ where: { name: { startsWith: fixturePrefix } }, select: { id: true } });
  const tenantIds = tenants.map(({ id }) => id);
  return {
    groups: groups.length,
    memberships: await db.economicGroupMember.count({ where: { OR: [{ group_id: { in: groupIds } }, { tenant_id: { in: tenantIds } }] } }),
    marks: await db.economicGroupManager.count({ where: { group_id: { in: groupIds } } }),
    orgTrail: await db.auditLog.count({ where: { tenant_id: { in: tenantIds }, action: { startsWith: "economic_group." } } }),
    platformTrail: await db.platformAuditLog.count({ where: { actor_user_id: actorId, action: { startsWith: "economic_group." } } }),
    invitations: await db.userInvitation.count({ where: { tenant_id: { in: tenantIds } } }),
  };
}

test("CA-2/3 e T-7A · nascimento real, recusas sem efeitos e persistência do par", async () => {
  const first = await seedAccount(await seedTenant());
  const inactive = await seedAccount(await seedTenant(), { status: "inactive", organizationWide: true });
  const restricted = await seedAccount(await seedTenant(), { restricted: true });
  const suspended = await seedAccount(await seedTenant("suspended"));
  const later = await seedAccount(await seedTenant(), { createdAt: "2026-02-01T12:00:00Z" });
  await withApp(async (call) => {
    const initial = await counts();
    for (const [tenantIds, reason] of [
      [[], "first_organization_required"],
      [[inactive.tenantId, later.tenantId], "first_account_inactive"],
      [[suspended.tenantId, later.tenantId], "first_account_inactive"],
      [[restricted.tenantId, later.tenantId], "first_account_not_admin"],
    ] as const) {
      const response = await call("POST", GROUPS, { name: tag(), tenantIds });
      assert.deepEqual([response.status, response.body.error?.reason], [422, reason], JSON.stringify(response.body));
      assert.deepEqual(await counts(), initial);
    }
    const response = await call("POST", GROUPS, { name: tag(), tenantIds: [first.tenantId] });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const groupId = response.body.data.id;
    const [mark] = await live(groupId);
    assert.deepEqual([mark?.origin_tenant_id, mark?.origin_user_id, mark?.identity_id], [first.tenantId, first.userId, first.identityId]);
    assert.equal(await db.economicGroupMember.count({ where: { group_id: groupId, tenant_id: first.tenantId } }), 1);
    assert.equal(await db.auditLog.count({ where: { tenant_id: first.tenantId, entity_id: groupId, action: "economic_group.manager_granted" } }), 1);
    assert.equal(await db.platformAuditLog.count({ where: { tenant_id: first.tenantId, entity_id: mark!.id, action: "economic_group.manager_granted" } }), 1);
    const intentionalRollback = new Error("reverter a prova do CHECK");
    await assert.rejects(db.$transaction(async (tx) => {
      await assert.rejects(tx.economicGroupManager.create({
        data: { tenant_id: platformId, group_id: groupId, identity_id: first.identityId, revoked_at: new Date(), origin_tenant_id: first.tenantId },
      }), /economic_group_managers_origin_pair_check/);
      throw intentionalRollback;
    }), (error) => error === intentionalRollback);
    const constraints = await db.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'economic_group_managers'::regclass AND conname = 'economic_group_managers_origin_pair_check'
    `;
    assert.deepEqual(constraints.map(({ name, definition }) => ({ name, definition: definition.replace(/\s+/g, " ").trim() })), [{
      name: "economic_group_managers_origin_pair_check",
      definition: "CHECK (((origin_tenant_id IS NULL) = (origin_user_id IS NULL)))",
    }]);
  });
});

test("T-4A/T-7B · autorização persistida, par inelegível, ambiguidade e repetição conservam estado", async () => {
  const a = await seedAccount(await seedTenant());
  const outside = await seedAccount(await seedTenant());
  await seedGroup([outside.tenantId]);
  const inactive = await seedAccount(await seedTenant(), { status: "inactive", createdAt: "2026-02-01T12:00:00Z" });
  const restricted = await seedAccount(await seedTenant(), { restricted: true, createdAt: "2026-02-01T12:00:00Z" });
  const same = await seedAccount(await seedTenant(), { identityId: a.identityId });
  const groupId = await seedGroup([a.tenantId, inactive.tenantId, restricted.tenantId, same.tenantId]);
  const url = `${GROUPS}/${groupId}/managers`;
  await withApp(async (call) => {
    const before = await counts();
    const denied = await call("POST", url, choose(a), limitedToken);
    assert.deepEqual([denied.status, denied.body.error?.reason], [403, "platform_permission_required"]);
    for (const candidate of [outside, inactive, restricted]) {
      const refused = await call("POST", url, choose(candidate));
      assert.deepEqual([refused.status, refused.body.error?.reason], [409, "group_manager_origin_invalid"]);
      assert.deepEqual(await counts(), before);
    }
    assert.deepEqual(await live(groupId), []);
    const nominated = await call("POST", url);
    assert.equal(nominated.status, 201, JSON.stringify(nominated.body));
    const [mark] = await live(groupId);
    const expected = [a, same].sort((left, right) => left.userId.localeCompare(right.userId))[0]!;
    assert.deepEqual([mark?.origin_tenant_id, mark?.origin_user_id, mark?.identity_id], [expected.tenantId, expected.userId, expected.identityId]);
    const withMark = await counts();
    for (const command of [choose(same), {}]) {
      const response = await call("POST", url, command);
      assert.deepEqual([response.status, response.body.error?.reason], [409, "already_group_manager"]);
      assert.deepEqual(await counts(), withMark);
    }
    await legacyMark(groupId, restricted);
    const ambiguous = await counts();
    const refused = await call("POST", url, choose(a));
    assert.deepEqual([refused.status, refused.body.error?.reason], [409, "group_manager_origin_ambiguous"]);
    assert.deepEqual(await counts(), ambiguous);
  });
});

test("T-4B/T-7A · troca com e sem anterior, trilha na origem e rollback", async () => {
  const a = await seedAccount(await seedTenant());
  const b = await seedAccount(await seedTenant());
  const groupId = await seedGroup([a.tenantId, b.tenantId]);
  const url = `${GROUPS}/${groupId}/managers`;
  let initialId: string;
  await withApp(async (call) => {
    const first = await call("POST", url, choose(a, "   Nomeação expressa   "));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    initialId = first.body.data.managerId;
    assert.deepEqual(await auditOf(initialId, "granted"), { tenant_id: a.tenantId, actor_user_id: actorId, metadata: {
      group_id: groupId, previous_manager_id: null, reason: "Nomeação expressa",
    } });
  });
  const before = await counts();
  await withApp(async (call) => {
    const broken = await call("POST", url, choose(b));
    assert.notEqual(broken.status, 201);
    assert.deepEqual((await live(groupId)).map((row) => row.id), [initialId]);
    assert.deepEqual(await counts(), before);
  }, { managers: new PrismaEconomicGroupManagersRepository(failManagerTrail(db)) });
  await withApp(async (call) => {
    const next = await call("POST", url, choose(b));
    assert.equal(next.status, 201, JSON.stringify(next.body));
    const nextId = next.body.data.managerId;
    assert.deepEqual((await live(groupId)).map((row) => [row.id, row.origin_tenant_id, row.origin_user_id, row.identity_id]), [[nextId, b.tenantId, b.userId, b.identityId]]);
    assert.deepEqual(await auditOf(nextId, "granted"), { tenant_id: b.tenantId, actor_user_id: actorId, metadata: {
      group_id: groupId, previous_manager_id: initialId, reason: "Troca autorizada",
    } });
    assert.equal((await auditOf(initialId, "revoked")).tenant_id, a.tenantId);
    assert.equal(await db.auditLog.count({ where: { tenant_id: a.tenantId, entity_id: groupId, action: "economic_group.manager_revoked" } }), 1);
  });
});

async function auditOf(id: string, kind: "granted" | "revoked") {
  return db.platformAuditLog.findFirstOrThrow({
    where: { entity_id: id, action: `economic_group.manager_${kind}` }, select: { tenant_id: true, actor_user_id: true, metadata: true },
  });
}

test("CA-2/T-7A · console valida antes de gravar, adia convite e reverte o nascimento", async () => {
  const request = () => ({
    name: tag(), group: { name: tag() }, admin: { name: "Admin", email: `${randomUUID()}@example.invalid` },
  });
  await withApp(async (call) => {
    const initial = await counts();
    const { admin: _admin, ...without } = request();
    const missing = await call("POST", TENANTS, without);
    assert.deepEqual([missing.status, missing.body.error?.reason], [422, "first_account_required"]);
    const missingWhileLimited = await call("POST", TENANTS, without, limitedToken);
    assert.deepEqual([missingWhileLimited.status, missingWhileLimited.body.error?.reason], [422, "first_account_required"]);
    const wanted = request();
    const denied = await call("POST", TENANTS, wanted, limitedToken);
    assert.deepEqual([denied.status, denied.body.error?.reason], [403, "platform_permission_required"]);
    assert.equal(await db.tenant.count({ where: { name: { in: [without.name, wanted.name] } } }), 0);
    assert.deepEqual(await counts(), initial);
  });
  for (const fail of ["account", "trail"] as const) {
    const initial = await counts();
    const brokenCore = new Proxy(core, {
      get(target, key) {
        if (key === "createUser" && fail === "account") return async () => { throw new Error("falha no cadastro"); };
        return bound(target, key);
      },
    });
    await withApp(async (call) => {
      const response = await call("POST", TENANTS, request());
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.data.provisioning.group.status, "failed");
      assert.equal(response.body.data.provisioning.admin.status, "failed");
      assert.equal(response.body.data.organization.group, null);
      assert.equal(response.body.data.invitation, undefined);
      assert.deepEqual(await counts(), initial);
    }, { core: brokenCore, ...(fail === "trail" ? { organizationsClient: failManagerTrail(db) } : {}) });
  }
  await withApp(async (call) => {
    const created = await call("POST", TENANTS, request());
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { organization, provisioning } = created.body.data;
    assert.deepEqual([provisioning.group.status, provisioning.admin.status], ["done", "done"]);
    const link = await db.authIdentityLink.findFirstOrThrow({ where: { tenant_id: organization.id } });
    const [mark] = await live(organization.group.id);
    assert.deepEqual([mark?.origin_tenant_id, mark?.origin_user_id, mark?.identity_id], [organization.id, link.user_id, link.identity_id]);
    assert.equal(await db.economicGroupMember.count({ where: { group_id: organization.group.id, tenant_id: organization.id } }), 1);

    const legacyTenant = await seedTenant();
    const legacy = await seedGroup([legacyTenant]);
    const result = await call("POST", `${TENANTS}/${legacyTenant}/admin-user`, { name: "Primeiro admin", email: `${randomUUID()}@example.invalid`, accessScope: "ORGANIZATION" });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const legacyLink = await db.authIdentityLink.findFirstOrThrow({ where: { tenant_id: legacyTenant } });
    const [legacyManager] = await live(legacy);
    assert.deepEqual([legacyManager?.origin_tenant_id, legacyManager?.origin_user_id, legacyManager?.identity_id], [legacyTenant, legacyLink.user_id, legacyLink.identity_id]);
  });
});

async function legacyMark(groupId: string, account: { tenantId: string; userId: string; identityId: string }) {
  return db.economicGroupManager.create({
    data: { tenant_id: platformId, group_id: groupId, identity_id: account.identityId, origin_tenant_id: account.tenantId, origin_user_id: account.userId },
  });
}

test("CA-5 · DELETEs em conexões distintas usam a mesma trava e conservam uma marca viva", async () => {
  const a = await seedAccount(await seedTenant());
  const b = await seedAccount(await seedTenant());
  const groupId = await seedGroup([a.tenantId, b.tenantId]);
  const first = await legacyMark(groupId, a);
  const second = await legacyMark(groupId, b);
  const url = `${GROUPS}/${groupId}/managers`;
  await withConcurrentManagers(async (call, barrier) => {
    const result = await barrier(() => call("DELETE", url + "/" + first.id), () => call("DELETE", url + "/" + second.id));
    assert.deepEqual(result.map((response) => response.status), [204, 409]);
    assert.equal(result[1]!.body.error.reason, "group_manager_required");
    assert.deepEqual((await live(groupId)).map((row) => row.id), [second.id]);
  });
});

test("T-7A · revogação de legado só usa organização comprovada pela trilha original", async () => {
  const a = await seedAccount(await seedTenant());
  const b = await seedAccount(await seedTenant());
  const groupId = await seedGroup([a.tenantId, b.tenantId]);
  const legacy = await db.economicGroupManager.create({
    data: { tenant_id: platformId, group_id: groupId, identity_id: a.identityId },
  });
  const survivor = await legacyMark(groupId, b);
  const evidence = { entity: "economic_group_manager", entity_id: legacy.id, action: "economic_group.manager_granted" };
  const proof = await db.platformAuditLog.create({ data: { ...evidence, tenant_id: a.tenantId } });
  const ambiguous = await db.platformAuditLog.create({ data: { ...evidence, tenant_id: b.tenantId } });
  const url = `${GROUPS}/${groupId}/managers/${legacy.id}`;

  await withApp(async (call) => {
    const before = await counts();
    const refused = await call("DELETE", url);
    assert.deepEqual([refused.status, refused.body.error?.reason], [409, "group_manager_origin_invalid"]);
    assert.deepEqual(await counts(), before);
    assert.equal((await live(groupId)).length, 2);

    await db.platformAuditLog.delete({ where: { id: ambiguous.id } });
    await db.platformAuditLog.update({ where: { id: proof.id }, data: { tenant_id: randomUUID() } });
    const missingOrigin = await call("DELETE", url);
    assert.deepEqual([missingOrigin.status, missingOrigin.body.error?.reason], [409, "group_manager_origin_invalid"]);
    assert.deepEqual(await counts(), before);
    assert.equal((await live(groupId)).length, 2);

    await db.platformAuditLog.update({ where: { id: proof.id }, data: { tenant_id: a.tenantId } });
    const revoked = await call("DELETE", url);
    assert.equal(revoked.status, 204, JSON.stringify(revoked.body));
    assert.deepEqual((await live(groupId)).map((row) => row.id), [survivor.id]);
    assert.equal((await auditOf(legacy.id, "revoked")).tenant_id, a.tenantId);
    assert.equal(await db.auditLog.count({ where: { tenant_id: a.tenantId, entity_id: groupId, action: "economic_group.manager_revoked" } }), 1);
  });
});

test("T-4B · trocas em duas conexões serializam e conservam uma marca viva", async () => {
  const a = await seedAccount(await seedTenant());
  const b = await seedAccount(await seedTenant());
  const c = await seedAccount(await seedTenant());
  const groupId = await seedGroup([a.tenantId, b.tenantId, c.tenantId]);
  await legacyMark(groupId, a);
  const url = `${GROUPS}/${groupId}/managers`;
  await withConcurrentManagers(async (call, barrier) => {
    const [left, right] = await barrier(() => call("POST", url, choose(b)), () => call("POST", url, choose(c)));
    assert.deepEqual([left.status, right.status], [201, 201]);
    assert.deepEqual((await live(groupId)).map((row) => row.identity_id), [c.identityId]);
    assert.equal(((await auditOf(right.body.data.managerId, "granted")).metadata as any).previous_manager_id, left.body.data.managerId);
  });
});

function bound(target: object, key: PropertyKey): any {
  const value = Reflect.get(target, key);
  return typeof value === "function" ? value.bind(target) : value;
}

function inTransaction(client: PrismaClient, wrap: (tx: Prisma.TransactionClient) => Prisma.TransactionClient): PrismaClient {
  return new Proxy(client, {
    get(target, key) {
      if (key === "$transaction") return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: object) =>
        target.$transaction((tx) => work(wrap(tx)), options);
      return bound(target, key);
    },
  });
}

function failManagerTrail(client: PrismaClient) {
  return inTransaction(client, (tx) => new Proxy(tx, {
    get(target, key) {
      if (key !== "platformAuditLog") return bound(target, key);
      return new Proxy(target.platformAuditLog, {
        get(delegate, method) {
          if (method !== "create") return bound(delegate, method);
          return (args: Prisma.PlatformAuditLogCreateArgs) => {
            if (args.data.action === "economic_group.manager_granted") throw new Error("falha injetada na trilha");
            return delegate.create(args);
          };
        },
      });
    },
  }));
}

type Result = { status: number; body: any };
type Call = (method: string, path: string, body?: unknown) => Promise<Result>;
type Barrier = (first: () => Promise<Result>, second: () => Promise<Result>) => Promise<[Result, Result]>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((release) => { resolve = release; });
  return { promise, resolve };
}

async function withConcurrentManagers(work: (call: Call, barrier: Barrier) => Promise<void>) {
  const other = createPrismaClient(process.env.DATABASE_URL!);
  const firstRead = deferred<void>();
  const secondStarted = deferred<"lock" | "read">();
  const release = deferred<void>();
  const locks: string[] = [];
  const first = new PrismaEconomicGroupManagersRepository(observeReads(db, "first"));
  const second = new PrismaEconomicGroupManagersRepository(observeReads(other, "second"));
  let requests = 0;
  const routed = new Proxy(first, {
    get(target, key) {
      if (key !== "grant" && key !== "revoke") return bound(target, key);
      return (...args: unknown[]) => {
        const repo = requests++ === 0 ? first : second;
        return bound(repo, key)(...args);
      };
    },
  });
  function observeReads(client: PrismaClient, connection: string) {
    return inTransaction(client, (tx) => new Proxy(tx, {
      get(target, key) {
        if (key === "$queryRaw") return (strings: TemplateStringsArray, ...params: unknown[]) => {
          if (strings[0]?.includes("FROM economic_groups") && strings.some((fragment) => fragment.includes("FOR UPDATE"))) {
            locks.push(connection);
            if (connection === "second") secondStarted.resolve("lock");
          }
          return target.$queryRaw(strings, ...params);
        };
        if (key !== "economicGroupManager") return bound(target, key);
        return new Proxy(target.economicGroupManager, {
          get(delegate, method) {
            if (method !== "findMany") return bound(delegate, method);
            return async (args: Prisma.EconomicGroupManagerFindManyArgs) => {
              const rows = await delegate.findMany(args);
              if (connection === "first") {
                firstRead.resolve();
                await release.promise;
              } else {
                secondStarted.resolve("read");
              }
              return rows;
            };
          },
        });
      },
    }));
  }
  try {
    await withApp(async (call) => {
      await work(call, async (runFirst, runSecond) => {
        const left = runFirst();
        await Promise.race([firstRead.promise, left.then((response) => assert.fail(JSON.stringify(response)))]);
        const right = runSecond();
        const arrived = await Promise.race([secondStarted.promise, right.then((response) => assert.fail(JSON.stringify(response)))]);
        release.resolve();
        const results = await Promise.all([left, right]);
        assert.equal(arrived, "lock");
        assert.deepEqual(locks, ["first", "second"]);
        return results;
      });
    }, { managers: routed });
  } finally {
    release.resolve();
    await other.$disconnect();
  }
}
