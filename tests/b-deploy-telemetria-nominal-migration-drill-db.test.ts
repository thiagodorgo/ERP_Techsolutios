import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("F8 drill: revoga só herança das duas telas e preserva concessões pessoais", async () => {
  assert.ok(process.env.DATABASE_URL, "PostgreSQL do CI obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const sql = await readFile(new URL("../prisma/migrations/20270118180000_telemetry_location_nominal_screens/migration.sql", import.meta.url), "utf8");
    const statements = sql.split(";").map((s) => s.trim()).filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
    await db.$transaction(async (tx) => {
      // Tabelas temporárias sombreiam as públicas somente nesta conexão; a migração literal é executada.
      await tx.$executeRawUnsafe("CREATE TEMP TABLE permissions (id int PRIMARY KEY, key text) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE role_permissions (role_id int, permission_id int) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE user_permission_grants (user_id int, permission_id int) ON COMMIT DROP");
      await tx.$executeRawUnsafe("INSERT INTO permissions VALUES (1, 'screen:telemetry.rastreamento'), (2, 'screen:telemetry.quilometragem'), (3, 'telemetry:read')");
      await tx.$executeRawUnsafe("INSERT INTO role_permissions VALUES (1,1), (1,2), (1,3), (2,1), (2,2), (2,3)");
      await tx.$executeRawUnsafe("INSERT INTO user_permission_grants VALUES (1,1), (1,2)");
      for (let run = 0; run < 2; run++) {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        assert.deepEqual(await tx.$queryRaw`SELECT role_id, permission_id FROM role_permissions ORDER BY role_id`, [
          { role_id: 1, permission_id: 3 }, { role_id: 2, permission_id: 3 },
        ]);
        assert.deepEqual(await tx.$queryRaw`SELECT user_id, permission_id FROM user_permission_grants ORDER BY permission_id`, [
          { user_id: 1, permission_id: 1 }, { user_id: 1, permission_id: 2 },
        ]);
      }
    });
  } finally { await db.$disconnect(); }
});

// T-28 complementar: somente na janela PostgreSQL. Usa login e aplicação reais;
// não substitui sessão por cabeçalhos nem injeta autorização no roteador.
test("T-28 / CA-28 -db: sessão real, quatro papéis e concessão por tela", async (t) => {
  assert.ok(process.env.DATABASE_URL, "PostgreSQL migrado da janela obrigatório");
  process.env.NODE_ENV = "test";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "telemetry-nominal-window-test-only";
  const db = createPrismaClient(process.env.DATABASE_URL);
  const globalClient = globalThis as typeof globalThis & { prisma?: typeof db };
  globalClient.prisma = db;
  const tenantIds: string[] = [];
  const planIds: string[] = [];
  let server: import("node:http").Server | undefined;
  const { createOrgWithUser, cleanupIdentityFixture, getBaseUrl, closeServer } = await import("./helpers/auth-identity-fixture.js");
  const { completarSegundoFator } = await import("./helpers/users-seg-desativado-sessao.js");
  t.after(async () => {
    try {
      if (server) await closeServer(server);
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      await db.operatorProfile.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await db.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await db.tenantSubscriptionAddon.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await db.tenantSubscription.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      await db.subscriptionPlan.deleteMany({ where: { id: { in: planIds } } });
      await cleanupIdentityFixture(db, tenantIds);
    } finally {
      delete globalClient.prisma;
      await db.$disconnect();
    }
  });
  const [{ randomUUID }, { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }] = await Promise.all([
    import("node:crypto"), import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
  ]);
  const screens = [
    { path: "/telemetry/track", key: "screen:telemetry.rastreamento" },
    { path: "/telemetry/km", key: "screen:telemetry.quilometragem" },
  ];
  const permissions = await db.permission.findMany({
    where: { key: { in: ["telemetry:read", "operator_profiles:read", ...screens.map(({ key }) => key)] } },
    select: { id: true, key: true },
  });
  assert.equal(permissions.length, 4, "catálogo migrado contém as duas telas e as leituras");
  const permissionId = (key: string) => {
    const permission = permissions.find((item) => item.key === key);
    assert.ok(permission, key);
    return permission.id;
  };
  const platform = await createOrgWithUser(db, {
    name: "Plataforma sintética F8", slug: `f8-platform-${randomUUID()}`,
    email: `f8-${randomUUID()}@example.invalid`, password: "SyntheticF8!2027", roleKey: "platform_admin",
  });
  tenantIds.push(platform.tenantId);
  const plans = [];
  for (const kind of ["base", "addon_tracking"]) {
    const plan = await db.subscriptionPlan.create({ data: { code: `f8-${randomUUID()}`, kind, name: "Plano sintético F8" } });
    planIds.push(plan.id);
    plans.push(plan);
  }
  server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db)).listen(0, "127.0.0.1");
  const base = await getBaseUrl(server);
  for (const role of ["tenant_admin", "manager", "field_dispatcher", "auditor"]) {
    const org = await createOrgWithUser(db, {
      name: "Organização sintética F8", slug: `f8-${randomUUID()}`,
      email: `f8-${randomUUID()}@example.invalid`, password: "SyntheticF8!2027", roleKey: role,
    });
    tenantIds.push(org.tenantId);
    await db.rolePermission.createMany({ data: ["telemetry:read", "operator_profiles:read"].map((key) => ({ role_id: org.roleId, permission_id: permissionId(key) })) });
    await db.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
    const profile = await db.operatorProfile.create({ data: { tenant_id: org.tenantId, user_id: org.userId, full_name: "Profissional sintético F8" } });
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: org.tenantId, email: org.email, password: org.password }),
    });
    let status = login.status;
    let session = await login.json();
    // O perfil que administra a organização é obrigado ao segundo fator: o teste faz o cadastro e o código, como a pessoa faria.
    if (status === 401 && session.error?.code === "MFA_ENROLLMENT_REQUIRED") {
      ({ status, body: session } = await completarSegundoFator(base, org.email, session.error));
    }
    assert.equal(status, 200, `${role}: login real`);
    assert.equal(typeof session.data.access_token, "string");
    const headers = { authorization: `Bearer ${session.data.access_token}` };
    for (const { path, key } of screens) {
      for (const fleet of [false, true]) {
        for (const tracking of [false, true]) {
          for (const access of ["deny", "default", "allow"] as const) {
            await db.tenant.update({ where: { id: org.tenantId }, data: { modules: [...(fleet ? ["vehicles"] : []), ...(tracking ? ["telemetry"] : [])] } });
            await db.userPermissionGrant.deleteMany({ where: { tenant_id: org.tenantId, user_id: org.userId } });
            if (access !== "default") await db.userPermissionGrant.create({ data: {
              tenant_id: org.tenantId, user_id: org.userId, permission_id: permissionId(key), effect: access === "deny" ? "deny" : "allow",
              starts_at: new Date("2026-01-01T00:00:00Z"), expires_at: null, reason: "Liberação sintética F8",
              created_by_platform: platform.userId, updated_by_platform: platform.userId,
            } });
            const query = `?professionalId=${profile.id}&from=2027-01-01T00:00:00Z&to=2027-01-02T00:00:00Z`;
            const response = await fetch(`${base}/api/v1${path}${query}`, { headers });
            const body = await response.json();
            // Tabela aprovada em 01/01: Rastreamento nos quatro perfis;
            // Quilometragem não vem para Operação de Campo. Deny sempre vence.
            const profileHas = (screen: string) => screen === "screen:telemetry.rastreamento" || role !== "field_dispatcher";
            const opens = fleet && tracking && access !== "deny" && (profileHas(key) || access === "allow");
            assert.equal(response.status, opens ? 200 : 403, JSON.stringify({ role, path, fleet, tracking, access, body }));
            if (opens) {
              assert.deepEqual(body.data, []);
              const other = screens.find((screen) => screen.key !== key)!;
              const otherResponse = await fetch(`${base}/api/v1${other.path}${query}`, { headers });
              const otherBody = await otherResponse.json();
              assert.equal(otherResponse.status, profileHas(other.key) ? 200 : 403);
              if (profileHas(other.key)) assert.deepEqual(otherBody.data, []);
              else assert.equal(otherBody.error.reason, "permission_required");
            } else assert.equal(body.data, undefined);
          }
        }
      }
    }
    // Com os dois módulos ligados, o plano base não substitui o adicional.
    // O último cenário deixou a tela Quilometragem explicitamente liberada.
    const subscription = await db.tenantSubscription.create({ data: {
      tenant_id: org.tenantId, plan_id: plans[0].id, valid_from: new Date("2020-01-01T00:00:00Z"),
    } });
    const query = `?professionalId=${profile.id}&from=2027-01-01T00:00:00Z&to=2027-01-02T00:00:00Z`;
    for (const state of ["absent", "expired", "future", "active"] as const) {
      await db.tenantSubscriptionAddon.deleteMany({ where: { tenant_id: org.tenantId } });
      if (state !== "absent") await db.tenantSubscriptionAddon.create({ data: {
        tenant_id: org.tenantId, subscription_id: subscription.id, plan_id: plans[1].id,
        valid_from: new Date(state === "future" ? "2090-01-01T00:00:00Z" : "2020-01-01T00:00:00Z"),
        valid_to: state === "expired" ? new Date("2021-01-01T00:00:00Z") : null,
      } });
      const response = await fetch(`${base}/api/v1/telemetry/km${query}`, { headers });
      const body = await response.json();
      assert.equal(response.status, state === "active" ? 200 : 403, `${role}: adicional ${state}`);
      if (state === "active") assert.deepEqual(body.data, []);
      else assert.equal(body.error.reason, "tracking_not_contracted");
    }
  }
});
