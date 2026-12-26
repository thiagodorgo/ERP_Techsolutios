// F20 (CA-F20-2) · T-65 -db — o grupo econômico nasce com gestor responsável (Postgres real, RLS real).
// Cobre: recusa sem gestor (422 `manager_required`, nada grava); sucesso (grupo + marca do gestor + as DUAS trilhas
// da concessão, na mesma transação); atomicidade da recusa de elegibilidade (identidade inexistente, conta inativa,
// organização suspensa → 422 `manager_not_eligible`, nada grava); e o item 5 do orquestrador (26/12): organização
// cujo grupo NASCE JUNTO nomeia o admin criado com ela; organização que entra em grupo JÁ EXISTENTE não nomeia.
//
// MUTAÇÃO LITERAL QUE ESTE ARQUIVO MATA: M-65 `manager_required` → `_manager_required` em
// `economic-groups.service.ts` → o primeiro caso falha.

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaEconomicGroupsRepository } from "../src/modules/subscription-billing/economic-groups/economic-groups.prisma.js";
import { EconomicGroupsService } from "../src/modules/subscription-billing/economic-groups/economic-groups.service.js";

const NO_TENANTS = { getTenant: async () => null, listTenantIds: async () => [] };

/** Organização ativa + usuário ativo + identidade + vínculo (o par elegível do orquestrador, 26/12). */
async function seedEligibleIdentity(db: any, tag: string, overrides: { userStatus?: string; tenantStatus?: string } = {}) {
  const identityId = randomUUID();
  const tenantStatus = overrides.tenantStatus ?? "active";
  const userStatus = overrides.userStatus ?? "active";
  const [{ id: tenantId }] = await db.$queryRaw`INSERT INTO tenants (name, slug, status) VALUES (${tag}, ${tag}, ${tenantStatus}) RETURNING id::text`;
  const [{ id: userId }] = await db.$queryRaw`INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, ${tag}, ${`${tag}@example.com`}, ${userStatus}) RETURNING id::text`;
  await db.$executeRaw`INSERT INTO auth_identities (id) VALUES (${identityId}::uuid)`;
  await db.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via) VALUES (${identityId}::uuid, ${tenantId}::uuid, ${userId}::uuid, 'backfill')`;
  return { identityId, tenantId, userId };
}

/**
 * A concessão de gestor grava a marca sob RLS da organização da plataforma (`PLATFORM_ORGANIZATION_SLUG`); o seed do
 * banco descartável não a provisiona, então o teste garante o tenant antes dos casos que chegam até lá — exatamente
 * como a produção o provisiona. Idempotente (slug é único).
 */
async function ensurePlatformTenant(db: any) {
  const existing = (await db.$queryRaw`SELECT id::text FROM tenants WHERE slug = 'platform'`) as Array<{ id: string }>;
  if (existing.length === 0) {
    await db.$executeRaw`INSERT INTO tenants (name, slug, status) VALUES ('Plataforma', 'platform', 'active')`;
  }
}

async function managerRows(db: any, groupId: string) {
  return db.$queryRaw`SELECT identity_id::text, tenant_id::text, revoked_at FROM economic_group_managers WHERE group_id = ${groupId}::uuid`;
}

test("T-65: grupo sem gestor não é gravado", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const name = randomUUID();
    const service = new EconomicGroupsService(new PrismaEconomicGroupsRepository(db), NO_TENANTS);
    await assert.rejects(() => service.createGroup({ name, actorId: null }), (error: any) => error.statusCode === 422 && error.reason === "manager_required");
    assert.equal(await db.economicGroup.count({ where: { name } }), 0);
  } finally {
    await db.$disconnect();
  }
});

test("T-65: grupo nasce com gestor elegível — grupo, marca e as duas trilhas na mesma transação", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL!);
  try {
    const tag = randomUUID();
    const name = randomUUID();
    const { identityId, tenantId } = await seedEligibleIdentity(db as any, tag);
    await ensurePlatformTenant(db);
    const service = new EconomicGroupsService(new PrismaEconomicGroupsRepository(db), NO_TENANTS);
    const group = await service.createGroup({ name, actorId: null, managerIdentityId: identityId });

    assert.equal(await db.economicGroup.count({ where: { name } }), 1, "o grupo foi gravado");
    const managers = (await managerRows(db, group.id)) as Array<{ identity_id: string; revoked_at: Date | null }>;
    assert.equal(managers.length, 1, "a marca do gestor nasceu com o grupo");
    assert.equal(managers[0]!.identity_id, identityId);
    assert.equal(managers[0]!.revoked_at, null);

    const orgTrail = (await db.$queryRaw`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = ${tenantId}::uuid AND action = 'economic_group.manager_granted' AND entity = 'economic_group' AND entity_id = ${group.id}`) as Array<{ n: number }>;
    assert.equal(orgTrail[0]!.n, 1, "a trilha da organização de origem foi gravada");
    const platformTrail = (await db.$queryRaw`SELECT count(*)::int AS n FROM platform_audit_logs WHERE action = 'economic_group.manager_granted' AND entity_id IN (SELECT id::text FROM economic_group_managers WHERE group_id = ${group.id}::uuid)`) as Array<{ n: number }>;
    assert.equal(platformTrail[0]!.n, 1, "a trilha da plataforma foi gravada");
  } finally {
    await db.$disconnect();
  }
});

test("T-65: identidade inexistente → 422 manager_not_eligible, nada grava (nem grupo, nem marca, nem trilha)", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL!);
  try {
    const name = randomUUID();
    const missing = randomUUID();
    const service = new EconomicGroupsService(new PrismaEconomicGroupsRepository(db), NO_TENANTS);
    await assert.rejects(
      () => service.createGroup({ name, actorId: null, managerIdentityId: missing }),
      (error: any) => error.statusCode === 422 && error.reason === "manager_not_eligible",
    );
    assert.equal(await db.economicGroup.count({ where: { name } }), 0, "a transação desfez o grupo");
    const managers = (await db.$queryRaw`SELECT count(*)::int AS n FROM economic_group_managers WHERE identity_id = ${missing}::uuid`) as Array<{ n: number }>;
    assert.equal(managers[0]!.n, 0, "nenhuma marca de gestor");
  } finally {
    await db.$disconnect();
  }
});

test("T-65: conta inativa ou só organização suspensa → a mesma recusa clara, sem revelar o caso", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL!);
  try {
    const service = new EconomicGroupsService(new PrismaEconomicGroupsRepository(db), NO_TENANTS);
    const inactiveUser = await seedEligibleIdentity(db as any, randomUUID(), { userStatus: "inactive" });
    const nameA = randomUUID();
    await assert.rejects(
      () => service.createGroup({ name: nameA, actorId: null, managerIdentityId: inactiveUser.identityId }),
      (error: any) => error.statusCode === 422 && error.reason === "manager_not_eligible",
    );
    assert.equal(await db.economicGroup.count({ where: { name: nameA } }), 0);

    const suspendedOrg = await seedEligibleIdentity(db as any, randomUUID(), { tenantStatus: "suspended" });
    const nameB = randomUUID();
    await assert.rejects(
      () => service.createGroup({ name: nameB, actorId: null, managerIdentityId: suspendedOrg.identityId }),
      (error: any) => error.statusCode === 422 && error.reason === "manager_not_eligible",
    );
    assert.equal(await db.economicGroup.count({ where: { name: nameB } }), 0);
  } finally {
    await db.$disconnect();
  }
});

test("T-65 (item 5): organização que nasce COM o grupo — o admin criado com ela vira gestor; em grupo JÁ EXISTENTE, ninguém vira", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const [
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
    { createDefaultPlatformOrganizationsService },
  ] = await Promise.all([
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
    import("../src/modules/platform/platform-organizations.service.js"),
  ]);
  (globalThis as { prisma?: unknown }).prisma = db;
  try {
    const core = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(db, new TenantRepository(db), new UserRepository(db), new RoleRepository(db), new UserRoleRepository(db), new AuditLogRepository(db)),
    );
    const platform = await createDefaultPlatformOrganizationsService(core);
    // O ator precisa EXISTIR: a trilha de filiação do provisionamento grava `audit_logs.actor_user_id`, que tem FK
    // para `users` (um UUID aleatório qualquer estoura `audit_logs_actor_user_id_fkey`).
    const actor = await seedEligibleIdentity(db as any, randomUUID());
    const actorUserId = actor.userId;
    await ensurePlatformTenant(db);
    const suffix = randomUUID();

    // Caso 1: o grupo nasce junto com a organização, na mesma transação do provisionamento.
    const groupName = `Grupo Nascimento ${suffix}`;
    const adminEmail = `admin-${suffix}@example.com`;
    const born = await platform.createTenant(
      { name: `Org Nascimento ${suffix}`, group: { name: groupName }, admin: { name: "Admin do Nascimento", email: adminEmail } },
      actorUserId,
    );
    assert.equal(born.provisioning.admin.status, "done", `admin provisionado: ${JSON.stringify(born.provisioning.admin)}`);
    assert.ok(born.organization.group, "a organização nasceu com o grupo");
    const bornGroupId = born.organization.group!.id;

    const [adminUser] = (await db.$queryRaw`SELECT id::text FROM users WHERE tenant_id = ${born.organization.id}::uuid AND email = ${adminEmail}`) as Array<{ id: string }>;
    assert.ok(adminUser, "o admin foi criado na organização nova");
    const [link] = (await db.$queryRaw`SELECT identity_id::text FROM auth_identity_links WHERE tenant_id = ${born.organization.id}::uuid AND user_id = ${adminUser!.id}::uuid`) as Array<{ identity_id: string }>;
    assert.ok(link, "o admin nasceu com identidade vinculada (B-O6R-01 §3.4)");
    const bornManagers = (await managerRows(db, bornGroupId)) as Array<{ identity_id: string; revoked_at: Date | null }>;
    assert.equal(bornManagers.length, 1, "o grupo que nasceu junto tem exatamente um gestor");
    assert.equal(bornManagers[0]!.identity_id, link!.identity_id, "o gestor é a identidade do admin criado com a organização");
    assert.equal(bornManagers[0]!.revoked_at, null);

    // Caso 2: organização que entra em grupo JÁ EXISTENTE — nunca torna ninguém gestor dele.
    const joinSuffix = randomUUID();
    const joined = await platform.createTenant(
      { name: `Org Que Entra ${joinSuffix}`, group: { id: bornGroupId }, admin: { name: "Admin Que Entra", email: `admin-${joinSuffix}@example.com` } },
      actorUserId,
    );
    assert.equal(joined.provisioning.admin.status, "done", `admin provisionado: ${JSON.stringify(joined.provisioning.admin)}`);
    const afterJoin = (await managerRows(db, bornGroupId)) as Array<{ identity_id: string }>;
    assert.equal(afterJoin.length, 1, "entrar em grupo existente não cria gestor");
    assert.equal(afterJoin[0]!.identity_id, link!.identity_id, "o único gestor continua sendo o do nascimento");
  } finally {
    delete (globalThis as { prisma?: unknown }).prisma;
    await db.$disconnect();
  }
});
