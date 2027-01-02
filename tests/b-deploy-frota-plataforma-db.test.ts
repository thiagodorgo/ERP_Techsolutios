import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import test from "node:test";
import assert from "node:assert/strict";
import { parsePlatformFleetAccessDto } from "../src/modules/platform/platform-fleet-access.validator.js";

const screens = [
  "screen:registry.vehicles", "screen:fleet.fuel", "screen:fleet.maintenance",
  "screen:fleet.purchase-orders", "screen:fleet.fines", "screen:fleet.insurance",
  "screen:fleet.damages", "screen:fleet.statement", "screen:fleet.statementDetail",
  "screen:telemetry.rastreamento", "screen:telemetry.quilometragem",
];

test("CA-19 aceita cada uma das onze telas e várias telas explícitas", () => {
  for (const screen of screens) {
    assert.deepEqual(parsePlatformFleetAccessDto({ screens: [screen], reason: " motivo " }), { screens: [screen], reason: "motivo" });
  }
  assert.deepEqual(parsePlatformFleetAccessDto({ screens, reason: "motivo" }), { screens, reason: "motivo" });
});

test("CA-19 recusa integralmente chave desconhecida ou atalho todas", () => {
  for (const list of [[screens[0], "screen:fleet.invalid"], ["todas"], ["*"]]) {
    assert.throws(() => parsePlatformFleetAccessDto({ screens: list, reason: "motivo" }), { reason: "fleet_screen_unknown" });
  }
});

test("CA-19 recusa formato inválido, lista vazia e motivo branco", () => {
  for (const body of [null, [], {}, { screens: [] }, { screens: "todas", reason: "motivo" },
    { screens: [screens[0], 1], reason: "motivo" }, { screens: [screens[0]], reason: "   " },
    { screens: [screens[0]], reason: 1 }]) {
    assert.throws(() => parsePlatformFleetAccessDto(body), { reason: "invalid_field" });
  }
});

test("CA-19 recusa campos adicionais inclusive ator, organização e validade", () => {
  for (const key of ["actor", "tenantId", "expiresAt", "extra"]) {
    assert.throws(() => parsePlatformFleetAccessDto({ screens: [screens[0]], reason: "motivo", [key]: "x" }), { reason: "unknown_field" });
  }
});

const databaseUrl = process.env.DATABASE_URL;
test("T-19 o Admin da Plataforma abre e fecha a Frota de uma pessoa", {
  skip: databaseUrl ? false : "PostgreSQL migrado necessário",
}, async (t) => {
  assert.ok(databaseUrl);
  process.env.NODE_ENV = "test";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "frota-platform-postgres-test-secret";

  const { randomUUID } = await import("node:crypto");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { closeServer, createEphemeralRole, getBaseUrl, withRoleCatalogLock } = await import("./helpers/auth-identity-fixture.js");
  const { ensurePermission } = await import("./helpers/db-permissions.js");
  const { withTenantRls } = await import("../src/database/rls.js");

  const db = createPrismaClient(databaseUrl);
  const tenantIds: string[] = [];
  const runtime = await createEphemeralRole(db, databaseUrl);
  const prismaGlobal = globalThis as typeof globalThis & { prisma?: typeof db };
  prismaGlobal.prisma = runtime.client;
  t.after(async () => {
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.auditLog.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.authSession.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.userRoleAssignment.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.user.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.role.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      });
    } finally {
      delete prismaGlobal.prisma;
      try { await runtime.drop(); } finally { await db.$disconnect(); }
    }
  });

  const [{ createApp }, { PrismaCoreSaasStore }, { PrismaCoreSaasService }, { signAccessToken }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const [runtimePosture] = await runtime.client.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(runtimePosture, { rolsuper: false, rolbypassrls: false });

  const fuel = "screen:fleet.fuel";
  const maintenance = "screen:fleet.maintenance";
  const insurance = "screen:fleet.insurance";
  const olderPermanent = "mobile:tow:intake";
  const powers = ["fuel_logs:read", "maintenance_orders:read"];
  const ids = new Map<string, string>();
  for (const key of [...screens, ...powers, "platform:tenants:read", "platform:modules:manage", olderPermanent]) {
    ids.set(key, (await ensurePermission(db, key)).id);
  }
  const permissionId = (key: string) => {
    const id = ids.get(key);
    assert.ok(id, key);
    return id;
  };

  async function organization(name: string) {
    const tenant = await db.tenant.create({
      data: { name, slug: `t19-${randomUUID()}`, status: "active", modules: ["vehicles"] },
    });
    tenantIds.push(tenant.id);
    return tenant.id;
  }
  async function person(tenantId: string, name: string, key: string, permissions: string[], status = "active") {
    return withTenantRls(db, tenantId, async (tx) => {
      const role = await tx.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
      await tx.rolePermission.createMany({
        data: permissions.map((permission) => ({ role_id: role.id, permission_id: permissionId(permission) })),
      });
      const user = await tx.user.create({
        data: { tenant_id: tenantId, name, email: `t19-${randomUUID()}@example.invalid`, status },
      });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
      await tx.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      });
      return { tenantId, userId: user.id, email: user.email, key };
    });
  }
  const tenantA = await organization("Pátio A");
  const tenantB = await organization("Pátio B");
  const home = await organization("Plataforma");
  const platform = await person(home, "Admin da Plataforma", "platform_admin", ["platform:tenants:read", "platform:modules:manage"]);
  const readOnly = await person(home, "Leitura de plataforma", "super_admin", ["platform:tenants:read"]);
  const adminA = await person(tenantA, "Admin do Pátio A", "tenant_admin", powers);
  const target = await person(tenantA, "Pessoa com perfil legado", "legacy_unit_manager", powers);
  const inactive = await person(tenantA, "Pessoa inativa", "field_technician", [], "inactive");
  const neighbor = await person(tenantB, "Pessoa do Pátio B", "tenant_admin", powers);

  async function session(user: typeof target) {
    const row = await withTenantRls(db, user.tenantId, (tx) => tx.authSession.create({
      data: {
        tenant_id: user.tenantId, user_id: user.userId,
        refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
      },
    }));
    return { authorization: `Bearer ${await signAccessToken({
      user_id: user.userId, tenant_id: user.tenantId, email: user.email, roles: [user.key], session_id: row.id,
    })}` };
  }

  const oldRows = await withTenantRls(db, tenantA, async (tx) => {
    const startsAt = new Date(Date.now() - 60_000);
    const oldGrant = (key: string, effect: "allow" | "deny", expiresAt: Date | null) => tx.userPermissionGrant.create({
      data: {
        tenant_id: tenantA, user_id: target.userId, permission_id: permissionId(key), effect,
        starts_at: startsAt, expires_at: expiresAt, reason: "Concessão anterior",
        created_by: adminA.userId, updated_by: adminA.userId,
      },
    });
    return [
      await oldGrant(maintenance, "deny", null),
      await oldGrant(insurance, "allow", new Date(Date.now() + 3_600_000)),
      await oldGrant(olderPermanent, "allow", null),
    ];
  });

  const app = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime.client), runtime.client));
  const server = app.listen(0, "127.0.0.1");
  const base = await getBaseUrl(server);
  try {
    async function call(method: string, path: string, headers: { authorization: string }, body?: Record<string, unknown>) {
      const response = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { "content-type": "application/json", ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      const json = text && response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : undefined;
      return { status: response.status, json, text };
    }

    const operator = await session(platform);
    const reader = await session(readOnly);
    const tenantAdmin = await session(adminA);
    const foreignSession = await session(neighbor);
    const firstSession = await session(target);
    const fleetPath = (tenantId: string) => `/platform/tenants/${tenantId}/fleet-access`;
    const url = (userId: string) => `${fleetPath(tenantA)}/${userId}`;
    const body = { screens: [fuel], reason: "Habilitar abastecimento" };
    const fuelStatus = async (auth: typeof operator) => (await call("GET", "/fuel-logs", auth)).status;
    const snapshot = () => Promise.all([tenantA, tenantB].map((tenantId) => withTenantRls(db, tenantId, async (tx) => ({
      grants: await tx.userPermissionGrant.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      sessions: await tx.authSession.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: tenantId, action: { startsWith: "fleet_access." } }, orderBy: { action: "asc" } }),
    }))));

    const get = await call("GET", fleetPath(tenantA), reader);
    assert.equal(get.status, 200, get.text);
    assert.equal(get.json.data.length, 2);
    const listed = get.json.data.find((personRow: { userId: string }) => personRow.userId === target.userId);
    assert.equal(listed.name, "Pessoa com perfil legado");
    assert.deepEqual(listed.roles, ["legacy_unit_manager"]);
    assert.deepEqual(listed.grantedScreens, []);
    assert.deepEqual(listed.revocableScreens, [insurance]);
    assert.ok(listed.deniedScreens.includes(maintenance));
    assert.ok(listed.inaccessibleScreens.includes(insurance));
    assert.ok(get.json.data.every((p: { userId: string }) => ![inactive.userId, neighbor.userId].includes(p.userId)));
    assert.equal((await call("GET", fleetPath(tenantA), tenantAdmin)).status, 403);
    assert.deepEqual((await call("GET", fleetPath(tenantB), operator)).json.data.map((p: { userId: string }) => p.userId), [neighbor.userId]);
    assert.equal(await fuelStatus(firstSession), 403);

    const before = await snapshot();
    for (const method of ["PUT", "DELETE"]) {
      for (const unauthorized of [tenantAdmin, reader]) {
        const response = await call(method, url(target.userId), unauthorized, body);
        assert.equal(response.status, 403, response.text);
        assert.equal(response.json.error.reason, "platform_permission_required");
      }
      const missing = await call(method, url(randomUUID()), operator, body);
      const foreign = await call(method, url(neighbor.userId), operator, body);
      assert.equal(missing.status, 404, missing.text);
      assert.deepEqual(foreign, missing);
      const invalid = await call(method, url(target.userId), operator, { ...body, screens: [fuel, olderPermanent] });
      assert.equal(invalid.status, 422, invalid.text);
      assert.equal(invalid.json.error.reason, "fleet_screen_unknown");
      assert.equal((await call(method, url(target.userId), operator, { ...body, reason: " " })).status, 400);
    }
    assert.deepEqual(await snapshot(), before);

    // O CHECK falha na última escrita, após grants e sessões. Só esta pessoa do teste pode dispará-lo.
    const constraint = `t19_${randomUUID().replaceAll("-", "")}`;
    await withRoleCatalogLock(db, (tx) => tx.$executeRawUnsafe(`ALTER TABLE audit_logs ADD CONSTRAINT "${constraint}" CHECK (
      NOT (tenant_id = '${tenantA}'::uuid AND entity_id = '${target.userId}' AND action = 'fleet_access.granted')
    ) NOT VALID`));
    try {
      const failure = await call("PUT", url(target.userId), operator, { ...body, screens: [fuel, maintenance] });
      assert.ok(failure.status >= 400, failure.text);
      assert.deepEqual(await snapshot(), before);
      assert.equal(await fuelStatus(firstSession), 403);
    } finally {
      await withRoleCatalogLock(db, (tx) => tx.$executeRawUnsafe(`ALTER TABLE audit_logs DROP CONSTRAINT "${constraint}"`));
    }

    const added = await call("PUT", url(target.userId), operator, body);
    assert.equal(added.status, 204, added.text);
    assert.equal(await fuelStatus(firstSession), 401, "a sessão antiga caiu");
    const afterGrant = await snapshot();
    const [afterA, afterB] = afterGrant;
    assert.deepEqual(afterB, before[1]);
    for (const old of oldRows) assert.deepEqual(afterA.grants.find((row) => row.id === old.id), old);
    const grant = afterA.grants.find((row) => row.permission_id === permissionId(fuel));
    assert.ok(grant);
    assert.equal(grant.effect, "allow");
    assert.equal(grant.expires_at, null);
    assert.equal(grant.created_by, null);
    assert.equal(grant.updated_by, null);
    assert.equal(grant.created_by_platform, platform.userId);
    assert.equal(grant.updated_by_platform, platform.userId);
    assert.equal(afterA.audit.length, 1);
    const [audit] = afterA.audit;
    assert.equal(audit.action, "fleet_access.granted");
    assert.equal(audit.actor_user_id, platform.userId);
    assert.equal(audit.entity_id, target.userId);
    assert.deepEqual(audit.metadata, { ...body, changed: 1, revoked_sessions: 1, before: [] });

    const currentSession = await session(target);
    assert.equal(await fuelStatus(currentSession), 200, "o perfil legado recebe a tela nominal");
    assert.equal((await call("GET", "/maintenance-orders", currentSession)).status, 403);
    // D-DONO-0101-FROTA-TABELA-APROVADA: administrador do outro pátio
    // consulta a Frota da própria organização; plataforma não entra nos dados.
    assert.equal(await fuelStatus(foreignSession), 200);
    assert.equal(await fuelStatus(operator), 403);
    const grantedList = await call("GET", fleetPath(tenantA), operator);
    assert.equal(grantedList.status, 200, grantedList.text);
    assert.deepEqual(grantedList.json.data.find((p: { userId: string }) => p.userId === target.userId).grantedScreens, [fuel]);

    const removed = await call("DELETE", url(target.userId), operator, { ...body, reason: "Revogar abastecimento" });
    assert.equal(removed.status, 204, removed.text);
    assert.equal(await fuelStatus(currentSession), 401);
    assert.equal(await fuelStatus(await session(target)), 403);

    const [finalA, finalB] = await snapshot();
    const revoked = finalA.grants.find((row) => row.id === grant.id);
    assert.ok(revoked?.revoked_at);
    assert.equal(revoked.updated_by_platform, platform.userId);
    assert.equal(revoked.created_by_platform, platform.userId);
    for (const old of oldRows) assert.deepEqual(finalA.grants.find((row) => row.id === old.id), old);
    assert.deepEqual(finalB, before[1]);
    assert.deepEqual(finalA.audit.map((row) => [row.action, row.actor_user_id, row.entity_id]), [
      ["fleet_access.granted", platform.userId, target.userId],
      ["fleet_access.revoked", platform.userId, target.userId],
    ]);
    assert.equal((finalA.audit[1].metadata as { reason: string }).reason, "Revogar abastecimento");

    const multi = await call("PUT", url(target.userId), operator, { ...body, screens: [fuel, maintenance] });
    assert.equal(multi.status, 204, multi.text);
    const [afterMulti] = await snapshot();
    const selectedIds = new Set([permissionId(fuel), permissionId(maintenance)]);
    const activeAllows = afterMulti.grants.filter((row) =>
      selectedIds.has(row.permission_id) && row.effect === "allow" && row.revoked_at === null,
    );
    assert.deepEqual(activeAllows.map((row) => row.permission_id).sort(), [...selectedIds].sort());
    assert.deepEqual(afterMulti.grants.find((row) => row.id === oldRows[0].id), oldRows[0]);

    const withDenial = await call("GET", fleetPath(tenantA), operator);
    assert.equal(withDenial.status, 200, withDenial.text);
    const withDenialPerson = withDenial.json.data.find((p: { userId: string }) => p.userId === target.userId);
    assert.deepEqual(withDenialPerson.grantedScreens, [fuel]);
    assert.deepEqual([...withDenialPerson.revocableScreens].sort(), [fuel, insurance, maintenance].sort());
    assert.ok(withDenialPerson.deniedScreens.includes(maintenance));

    const removedDenied = await call("DELETE", url(target.userId), operator, { screens: [maintenance], reason: "Revogar liberação que não abre" });
    assert.equal(removedDenied.status, 204, removedDenied.text);
    const afterDenial = await call("GET", fleetPath(tenantA), operator);
    assert.equal(afterDenial.status, 200, afterDenial.text);
    const afterDenialPerson = afterDenial.json.data.find((p: { userId: string }) => p.userId === target.userId);
    assert.deepEqual([...afterDenialPerson.revocableScreens].sort(), [fuel, insurance].sort());
    assert.ok(afterDenialPerson.deniedScreens.includes(maintenance));
  } finally {
    await closeServer(server);
  }
});
