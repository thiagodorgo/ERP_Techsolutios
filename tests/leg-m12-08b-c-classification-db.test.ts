import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import test from "node:test";
import { PrismaClassificationActionRepository } from "../src/modules/financial-titles/financial-title-classification-prisma.repository.js";
import { assertApplicationNamePropagated, buildApplicationName, runHarnessDdl, waitForOwnAdvisoryWaiters, withApplicationName } from "./helpers/pg-barrier.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

const applicationName = buildApplicationName("m1208bc");
const adminUrl = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";

let admin: ReturnType<typeof createPrismaClient>;
let runtime: Awaited<ReturnType<typeof createEphemeralRole>>;

test.before(async () => {
  assert.ok(adminUrl, "DATABASE_URL é necessário");
  admin = createPrismaClient(adminUrl);
  runtime = await createEphemeralRole(admin, adminUrl, (url) => {
    process.env.DATABASE_URL = withApplicationName(url, applicationName);
    return createPrismaClient(process.env.DATABASE_URL);
  });
  const { prisma } = await import("../src/database/prisma.js");
  const posture = await prisma.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
});

test.after(async () => {
  try {
    if (runtime) {
      const { prisma } = await import("../src/database/prisma.js");
      await prisma.$disconnect();
      await runtime.drop();
    }
  } finally {
    await admin?.$disconnect();
  }
});

test("T-C6 recibo e conflito são escopados ao ator dentro da transação", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  const { prisma } = await import("../src/database/prisma.js");
  const tenant = randomUUID();
  const actor = randomUUID();
  const secondActor = randomUUID();
  const title = randomUUID();
  const center = randomUUID();
  const origin = randomUUID();
  const action = { tenantId: tenant, actorUserId: actor, clientActionId: randomUUID(), requestHash: "a".repeat(64), titleId: title, costCenterId: center, originCategoryId: origin };
  const abort = new Error("rollback fixture");
  await assert.rejects(prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenant}::uuid, 'classification test', ${tenant})`;
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenant}, true)`;
    await tx.$executeRaw`INSERT INTO cost_centers (id, tenant_id, name, updated_at) VALUES (${center}::uuid, ${tenant}::uuid, 'center', now())`;
    await tx.$executeRaw`INSERT INTO financial_categories (id, tenant_id, kind, name, updated_at) VALUES (${origin}::uuid, ${tenant}::uuid, 'ORIGEM', 'origin', now())`;
    await tx.$executeRaw`INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, amount, currency, due_date, competencia, updated_at) VALUES (${title}::uuid, ${tenant}::uuid, 'payable', 'supplier', 'fixture', 10, 'BRL', now(), '2026-03', now())`;
    const repo = new PrismaClassificationActionRepository(tx);
    assert.ok(await repo.claim(action));
    assert.equal(await repo.claim(action), undefined);
    assert.equal((await repo.findByKey(tenant, actor, action.clientActionId))?.requestHash, action.requestHash);
    assert.ok(await repo.claim({ ...action, actorUserId: secondActor }));
    throw abort;
  }), (error: unknown) => error === abort);
});

test("T-C2/T-C3/T-C7 rota classifica no pátio permitido e reverte falha de histórico", async (t) => {
  const [{ prisma }, { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] = await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
    import("../src/modules/auth/index.js"),
  ]);
  const tenants: string[] = [];
  t.after(async () => {
    for (const tenant of tenants) await cleanupTenant(tenant);
  });

  async function organization() {
    const slug = randomUUID();
    const { id } = await admin.tenant.create({ data: { slug, name: "Classificação", modules: [...TODOS_OS_MODULOS] } });
    tenants.push(id);
    const branch = await admin.branch.create({ data: { tenant_id: id, name: "Filial", code: "TEST" } });
    const yard = async (name: string) => (await admin.yard.create({
      data: { tenant_id: id, branch_id: branch.id, name, address: "Endereço de teste" },
    })).id;
    const center = await admin.costCenter.create({ data: { tenant_id: id, name: "Centro" } });
    const origin = await admin.financialCategory.create({ data: { tenant_id: id, kind: "ORIGEM", name: "Origem" } });
    const history = await admin.financialCategory.create({ data: { tenant_id: id, kind: "HISTORICO", name: "Histórico" } });
    const title = async (yardId: string) => (await admin.financialTitle.create({
      data: {
        tenant_id: id, yard_id: yardId, direction: "payable", party_type: "supplier", party_name: "Fornecedor",
        amount: 10, currency: "BRL", due_date: new Date(), competencia: "2026-03",
        financial_category_id: history.id, category: "Snapshot bancário",
      },
    })).id;
    return { id, yard, center: center.id, origin: origin.id, history: history.id, title };
  }

  const a = await organization();
  const b = await organization();
  const yard = await a.yard("Pátio autorizado");
  const title = await a.title(yard);
  const otherYardTitle = await a.title(await a.yard("Outro pátio"));
  const otherTenantTitle = await b.title(await b.yard("Pátio da segunda organização"));
  const email = randomUUID() + "@example.invalid";
  const { id: user } = await admin.user.create({ data: { tenant_id: a.id, email, name: "Financeiro" } });
  await admin.userAccessScope.create({
    data: { tenant_id: a.id, user_id: user, scope_type: "YARD", yard_id: yard, created_by: user, updated_by: user },
  });
  const role = await admin.role.create({ data: { tenant_id: a.id, key: "finance", name: "Financeiro", scope: "tenant" } });
  const permission = await ensurePermission(admin, "financial_titles:update");
  await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
  await admin.userRoleAssignment.create({ data: { tenant_id: a.id, user_id: user, role_id: role.id } });

  const store = new PrismaCoreSaasStore(prisma, new repositories.TenantRepository(prisma), new repositories.UserRepository(prisma), new repositories.RoleRepository(prisma), new repositories.UserRoleRepository(prisma), new repositories.AuditLogRepository(prisma));
  const server = createApp(new PrismaCoreSaasService(store)).listen(0, "127.0.0.1");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const token = await signAccessToken({ user_id: user, tenant_id: a.id, email, roles: ["finance"] });
  const endpoint = "http://127.0.0.1:" + address.port + "/api/v1/financial-titles/";
  const input = { cost_center_id: a.center, origin_category_id: a.origin, client_action_id: randomUUID() };

  async function classify(id: string, body: Record<string, string>, status: number) {
    const response = await fetch(endpoint + id + "/classification", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return json;
  }

  async function snapshot(id: string, tenant: string) {
    const [row] = await admin.$queryRaw<Array<{
      cost_center_id: string | null;
      origin_category_id: string | null;
      financial_category_id: string;
      category: string;
      history: number;
      actions: number;
    }>>`
      SELECT cost_center_id::text, origin_category_id::text, financial_category_id::text, category,
        (SELECT count(*)::int FROM financial_title_changes WHERE tenant_id = ${tenant}::uuid AND title_id = ${id}::uuid) AS history,
        (SELECT count(*)::int FROM financial_title_classification_actions WHERE tenant_id = ${tenant}::uuid AND title_id = ${id}::uuid) AS actions
      FROM financial_titles WHERE tenant_id = ${tenant}::uuid AND id = ${id}::uuid
    `;
    assert.ok(row);
    return row;
  }

  const before = await snapshot(title, a.id);
  const otherYardBefore = await snapshot(otherYardTitle, a.id);
  const otherTenantBefore = await snapshot(otherTenantTitle, b.id);
  await classify(otherYardTitle, input, 404);
  await classify(otherTenantTitle, input, 404);
  await classify(title, { ...input, cost_center_id: b.center }, 400);
  await classify(title, { ...input, origin_category_id: b.origin }, 400);
  await classify(title, { ...input, origin_category_id: a.history }, 400);
  await classify(title, { ...input, financial_category_id: a.history }, 400);
  assert.deepEqual(await snapshot(title, a.id), before);
  assert.deepEqual(await snapshot(otherYardTitle, a.id), otherYardBefore);
  assert.deepEqual(await snapshot(otherTenantTitle, b.id), otherTenantBefore);

  const mark = randomUUID().replaceAll("-", "");
  const fn = "m1208bc_fail_" + mark;
  const trigger = "m1208bc_trigger_" + mark;
  await runHarnessDdl(admin, 'CREATE FUNCTION "' + fn + '"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title_id = ' + "'" + title + "'::uuid THEN RAISE EXCEPTION 'injected history failure'; END IF; RETURN NEW; END $$");
  try {
    await runHarnessDdl(admin, 'CREATE TRIGGER "' + trigger + '" BEFORE INSERT ON financial_title_changes FOR EACH ROW EXECUTE FUNCTION "' + fn + '"()');
    try {
      await classify(title, input, 400);
      assert.deepEqual(await snapshot(title, a.id), before);
    } finally {
      await runHarnessDdl(admin, 'DROP TRIGGER "' + trigger + '" ON financial_title_changes');
    }
  } finally {
    await runHarnessDdl(admin, 'DROP FUNCTION "' + fn + '"()');
  }

  const first = await classify(title, input, 200);
  assert.deepEqual(await classify(title, input, 200), first);
  assert.deepEqual(await snapshot(title, a.id), {
    ...before,
    cost_center_id: a.center,
    origin_category_id: a.origin,
    history: before.history + 1,
    actions: before.actions + 1,
  });
});

async function cleanupTenant(tenant: string): Promise<void> {
  await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRaw`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = ${tenant}::uuid)`;
    for (const table of [
      "user_role_assignments", "roles", "financial_title_changes", "financial_title_classification_actions",
      "financial_titles", "financial_categories", "cost_centers", "user_access_scopes", "audit_logs",
      "cloud_usage_events", "users", "yards", "branches",
    ]) {
      await tx.$executeRawUnsafe('DELETE FROM "' + table + '" WHERE tenant_id = $1::uuid', tenant);
    }
    await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenant}::uuid`;
  });
}

test("T-C6 duas ações concorrentes na mesma chave produzem uma escrita e um replay", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessário");
  const [{ prisma }, { createDefaultFinancialTitleService }, { acquirePeriodLockExclusive }] = await Promise.all([
    import("../src/database/prisma.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/database/financial-period-lock.js"),
  ]);
  await assertApplicationNamePropagated(prisma, applicationName);
  const tenant = randomUUID();
  const actorId = randomUUID();
  const title = randomUUID();
  const center = randomUUID();
  const origin = randomUUID();
  const action = randomUUID();
  const period = "2026-03";
  const actor = { tenantId: tenant, userId: actorId, roles: ["finance"], permissions: ["financial_titles:read", "financial_titles:update"] };
  const body = { cost_center_id: center, origin_category_id: origin, client_action_id: action };
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenant}::uuid, 'classification race', ${tenant})`;
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenant}, true)`;
    await tx.$executeRaw`INSERT INTO users (id, tenant_id, name, email) VALUES (${actorId}::uuid, ${tenant}::uuid, 'actor', ${`${actorId}@example.invalid`})`;
    await tx.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES (${tenant}::uuid, ${actorId}::uuid, 'ORGANIZATION', ${actorId}::uuid, ${actorId}::uuid)`;
    await tx.$executeRaw`INSERT INTO cost_centers (id, tenant_id, name, updated_at) VALUES (${center}::uuid, ${tenant}::uuid, 'center', now())`;
    await tx.$executeRaw`INSERT INTO financial_categories (id, tenant_id, kind, name, updated_at) VALUES (${origin}::uuid, ${tenant}::uuid, 'ORIGEM', 'origin', now())`;
    await tx.$executeRaw`INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, amount, currency, due_date, competencia, updated_at) VALUES (${title}::uuid, ${tenant}::uuid, 'payable', 'supplier', 'fixture', 10, 'BRL', now(), ${period}, now())`;
  });
  try {
    const service = await createDefaultFinancialTitleService();
    let release!: () => void;
    let signal!: () => void;
    const held = new Promise<void>((resolve) => { signal = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holder = prisma.$transaction(async (tx) => { await acquirePeriodLockExclusive(tx, tenant, period); signal(); await gate; }, { timeout: 30000 });
    await held;
    const first = service.classify(actor, title, body);
    const second = service.classify(actor, title, body);
    try {
      await waitForOwnAdvisoryWaiters(prisma, { applicationName, lockKey: `${tenant}:${period}`, minWaiters: 2, label: "duas classificações concorrentes" });
    } finally {
      release();
    }
    await holder;
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a, b);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenant}, true)`;
      const rows = await tx.$queryRaw<Array<{ actions: number; history: number }>>`SELECT (SELECT count(*)::int FROM financial_title_classification_actions WHERE tenant_id = ${tenant}::uuid AND title_id = ${title}::uuid) AS actions, (SELECT count(*)::int FROM financial_title_changes WHERE tenant_id = ${tenant}::uuid AND title_id = ${title}::uuid) AS history`;
      assert.deepEqual(rows, [{ actions: 1, history: 1 }]);
    });
  } finally {
    await cleanupTenant(tenant);
  }
});
