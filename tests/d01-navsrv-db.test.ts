import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { PrismaNavigationSettingsStore } from "../src/modules/mobile-navigation/navigation-settings.prisma.js";

// O banco é injetado explicitamente no store; o contexto JWT do teste não consulta cadastros de produção.
process.env.CORE_SAAS_PERSISTENCE = "memory";

// Banco descartável explicitamente indicado; no CI, o próprio banco do runner. Fora dele, sem fallback para DATABASE_URL.
const connection = process.env.NAVIGATION_TEST_DATABASE_URL ?? (process.env.CI === "true" ? process.env.DATABASE_URL : undefined);
test("T-NAV-db-01: versão e auditoria crítica são atômicas no Postgres", { skip: !connection && "Janela: exige NAVIGATION_TEST_DATABASE_URL descartável." }, async () => {
  const url = new URL(connection!);
  assert.ok(["127.0.0.1", "localhost", "postgres"].includes(url.hostname), "banco de teste local/CI");
  assert.ok(url.port !== "5432" || process.env.CI === "true", "não usar a base viva");
  const prisma = new PrismaClient({ adapter: createPgAdapter(connection!) });
  const group = randomUUID();
  try {
    await prisma.$executeRaw`INSERT INTO economic_groups (id,name,updated_at) VALUES (${group}::uuid, ${`navigation-test-${group}`}, now())`;
    const store = new PrismaNavigationSettingsStore(prisma);
    const constraints = await prisma.$queryRaw<{ conname: string; definition: string }[]>`
      SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid='economic_group_navigation_settings'::regclass AND contype='c' ORDER BY conname`;
    assert.deepEqual(constraints.map(row => ({ ...row, definition: row.definition.replace(/\s+/g, " ") })), [
      { conname: "economic_group_navigation_mode_check", definition: "CHECK ((mode = ANY (ARRAY['off'::text, 'open'::text, 'aws'::text])))" },
      { conname: "economic_group_navigation_reason_check", definition: "CHECK (((char_length(btrim(reason)) >= 5) AND (char_length(btrim(reason)) <= 300)))" },
      { conname: "economic_group_navigation_version_check", definition: "CHECK ((version > 0))" },
    ]);
    const first = await store.put(group, { mode: "open", version: 0, reason: "Teste de navegação", actorId: randomUUID() });
    assert.equal(first.version, 1);
    const results = await Promise.allSettled([
      store.put(group, { mode: "aws", version: 1, reason: "Troca de fornecedor", actorId: randomUUID() }),
      store.put(group, { mode: "off", version: 1, reason: "Desligar navegação", actorId: randomUUID() }),
    ]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const loser = results.find(r => r.status === "rejected") as PromiseRejectedResult;
    assert.equal(loser.reason.reason, "navigation_version_conflict");
    const before = await prisma.$queryRaw`SELECT * FROM economic_group_navigation_settings WHERE group_id=${group}::uuid`;
    const [{ default: express }, { once }, { attachAuthenticatedActor }, { signAccessToken }, { createNavigationSettingsRouter }, { NavigationSettingsService }, { NavigationError }] = await Promise.all([
      import("express"), import("node:events"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/mobile-navigation/navigation-settings.routes.js"),
      import("../src/modules/mobile-navigation/navigation-settings.js"), import("../src/modules/mobile-navigation/navigation.types.js"),
    ]);
    const failing = new PrismaNavigationSettingsStore(prisma, async () => { throw new NavigationError(503, "navigation_audit_unavailable"); });
    const settings = new NavigationSettingsService(failing, { openRoutingBaseUrl: "http://routing:8002", awsServerKey: "", awsMobileMapKey: "", awsRegion: "sa-east-1", awsRoutesEnabled: false, awsTenantIds: [], dailyTenantCap: 5, dailyGlobalCap: 10, minIntervalSeconds: 30 });
    const app = express(); app.use(express.json()); app.use(attachAuthenticatedActor());
    app.use("/api/v1/platform", createNavigationSettingsRouter(async () => settings));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    try {
      const token = await signAccessToken({ user_id: randomUUID(), tenant_id: "platform", email: "audit@example.test", roles: ["platform_admin"] });
      const port = (server.address() as import("node:net").AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/platform/mobile-navigation/${group}`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ mode: "open", version: 2, reason: "Trilha indisponível" }) });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error.reason, "navigation_audit_unavailable");
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
    assert.deepEqual(await prisma.$queryRaw`SELECT * FROM economic_group_navigation_settings WHERE group_id=${group}::uuid`, before);
    const audits = await prisma.platformAuditLog.findMany({ where: { entity: "economic_group_navigation", entity_id: group }, orderBy: { created_at: "asc" } });
    assert.equal(audits.length, 2);
    assert.equal((audits[0]!.metadata as Record<string, unknown>).severity, "critical");
    assert.equal(JSON.stringify(audits).includes("latitude"), false);
  } finally {
    await prisma.platformAuditLog.deleteMany({ where: { entity: "economic_group_navigation", entity_id: group } });
    await prisma.$executeRaw`DELETE FROM economic_group_navigation_settings WHERE group_id=${group}::uuid`;
    await prisma.$executeRaw`DELETE FROM economic_groups WHERE id=${group}::uuid`;
    await prisma.$disconnect();
  }
});

const redisUrl = process.env.NAVIGATION_TEST_REDIS_URL ?? (process.env.CI === "true" ? process.env.REDIS_URL : undefined);
test("T-NAV-db-02: reserva real de Redis fecha teto e intervalo sem consumir orçamento recusado", { skip: !redisUrl && "Janela: exige NAVIGATION_TEST_REDIS_URL descartável." }, async () => {
  const parsed = new URL(redisUrl!);
  assert.ok(["127.0.0.1", "localhost", "redis"].includes(parsed.hostname));
  assert.ok(parsed.port !== "6379" || process.env.CI === "true");
  const [{ RedisClient }, { consumeNavigationAllowance }, { deriveBusinessDate }] = await Promise.all([import("../src/infra/redis/redis.client.js"), import("../src/modules/mobile-navigation/navigation-limits.js"), import("../src/config/business-time.js")]);
  const redis = new RedisClient(redisUrl!);
  const tenant = randomUUID(), user = randomUUID(), wo = randomUUID();
  const date = deriveBusinessDate(new Date());
  const tenantKey = `mobile-navigation:daily:${date}:${tenant}`, globalKey = `mobile-navigation:daily:${date}:global`, cooldown = `mobile-navigation:interval:${tenant}:${user}:${wo}`;
  assert.equal(await redis.command("GET", globalKey), null, "Redis deve ser exclusivo e estar limpo para esta prova");
  const limits = { dailyTenantCap: 1, dailyGlobalCap: 2, minIntervalSeconds: 30 };
  let crowdKeys: string[] = [];
  const secondTenant = randomUUID(), secondKey = `mobile-navigation:daily:${date}:${secondTenant}`;
  try {
    assert.equal(await consumeNavigationAllowance(redis, tenant, user, wo, limits), "granted");
    assert.equal(await consumeNavigationAllowance(redis, tenant, user, wo, { ...limits, dailyTenantCap: 2 }), "interval", "cedo demais");
    assert.equal(await consumeNavigationAllowance(redis, tenant, user, wo, limits), "daily_cap", "o motivo definitivo prevalece");
    assert.equal(await consumeNavigationAllowance(redis, tenant, user, "another", limits), "daily_cap");
    assert.equal(Number(await redis.command("GET", tenantKey)), 1);
    assert.equal(Number(await redis.command("GET", globalKey)), 1);
    assert.ok(Number(await redis.command("TTL", cooldown)) > 0);
    assert.equal(await consumeNavigationAllowance(redis, secondTenant, user, wo, limits), "granted");
    assert.equal(await consumeNavigationAllowance(redis, randomUUID(), user, wo, limits), "daily_cap", "teto global");
    assert.equal(Number(await redis.command("GET", globalKey)), 2);
    // Trava real: pedidos simultâneos de organizações diferentes não passam do teto global.
    const crowd = Array.from({ length: 20 }, () => randomUUID());
    crowdKeys = crowd.flatMap(id => [`mobile-navigation:daily:${date}:${id}`, `mobile-navigation:interval:${id}:${user}:${wo}`]);
    const results = await Promise.all(crowd.map(id => consumeNavigationAllowance(redis, id, user, wo, { dailyTenantCap: 50, dailyGlobalCap: 7, minIntervalSeconds: 30 })));
    assert.equal(results.filter(result => result === "granted").length, 5, "2 já usadas + 5 = teto de 7");
    assert.equal(results.filter(result => result === "daily_cap").length, 15);
    assert.equal(Number(await redis.command("GET", globalKey)), 7);
  } finally {
    if (crowdKeys.length) await redis.command("DEL", ...crowdKeys);
    await redis.command("DEL", tenantKey, globalKey, cooldown, secondKey, `mobile-navigation:interval:${secondTenant}:${user}:${wo}`);
  }
});

test("T-NAV-db-03: associação vigente determina o grupo; organização vizinha e vínculo encerrado ficam off", { skip: !connection && "Janela: exige NAVIGATION_TEST_DATABASE_URL descartável." }, async () => {
  const url = new URL(connection!);
  assert.ok(["127.0.0.1", "localhost", "postgres"].includes(url.hostname));
  assert.ok(url.port !== "5432" || process.env.CI === "true");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  const prisma = new PrismaClient({ adapter: createPgAdapter(connection!) });
  const suffix = randomUUID(), groupA = randomUUID(), groupB = randomUUID();
  const tenants: string[] = [];
  try {
    for (const id of [groupA, groupB]) await prisma.economicGroup.create({ data: { id, name: `navigation-${id}` } });
    for (const letter of ["a", "b"]) tenants.push((await prisma.tenant.create({ data: { name: `Navigation ${letter}`, slug: `nav-${letter}-${suffix}` } })).id);
    for (const [index, group] of [groupA, groupB].entries()) {
      const tenantId = tenants[index]!;
      await withTenantRls(prisma, tenantId, tx => tx.economicGroupMember.create({ data: { tenant_id: tenantId, group_id: group, valid_from: new Date("2000-01-01T00:00:00Z") } }));
    }
    const store = new PrismaNavigationSettingsStore(prisma);
    await store.put(groupA, { mode: "open", version: 0, reason: "Navegação do primeiro grupo", actorId: randomUUID() });
    assert.equal(await store.forTenant(tenants[0]!), "open");
    assert.equal(await store.forTenant(tenants[1]!), "off");
    assert.equal(await store.forTenant(randomUUID()), "off");
    const today = deriveBusinessDate(new Date());
    await withTenantRls(prisma, tenants[0]!, tx => tx.$executeRaw`UPDATE economic_group_members SET valid_to=${today}::date WHERE tenant_id=${tenants[0]}::uuid`);
    assert.equal(await store.forTenant(tenants[0]!), "off");
  } finally {
    for (const tenantId of tenants) await withTenantRls(prisma, tenantId, tx => tx.economicGroupMember.deleteMany({ where: { tenant_id: tenantId } }));
    for (const id of [groupA, groupB]) {
      await prisma.platformAuditLog.deleteMany({ where: { entity: "economic_group_navigation", entity_id: id } });
      await prisma.$executeRaw`DELETE FROM economic_group_navigation_settings WHERE group_id=${id}::uuid`;
      await prisma.economicGroup.deleteMany({ where: { id } });
    }
    for (const id of tenants) await prisma.tenant.delete({ where: { id } });
    await prisma.$disconnect();
  }
});

test("T-NAV-db-04: organização nova posta no grupo ligado fica sem mapa e sem rota até entrar na lista do servidor", { skip: !connection && "Janela: exige NAVIGATION_TEST_DATABASE_URL descartável." }, async () => {
  const url = new URL(connection!);
  assert.ok(["127.0.0.1", "localhost", "postgres"].includes(url.hostname));
  assert.ok(url.port !== "5432" || process.env.CI === "true");
  const [{ withTenantRls }, { NavigationSettingsService }, { NavigationService }] = await Promise.all([
    import("../src/database/rls.js"), import("../src/modules/mobile-navigation/navigation-settings.js"), import("../src/modules/mobile-navigation/navigation.service.js"),
  ]);
  const prisma = new PrismaClient({ adapter: createPgAdapter(connection!) });
  const suffix = randomUUID(), group = randomUUID();
  const tenants: string[] = [];
  const join = async (label: string) => {
    const { id } = await prisma.tenant.create({ data: { name: `Navigation ${label}`, slug: `nav-${label}-${suffix}` } });
    tenants.push(id);
    await withTenantRls(prisma, id, tx => tx.economicGroupMember.create({ data: { tenant_id: id, group_id: group, valid_from: new Date("2000-01-01T00:00:00Z") } }));
    return id;
  };
  try {
    await prisma.economicGroup.create({ data: { id: group, name: `navigation-${group}` } });
    const allowed = await join("liberada");
    const store = new PrismaNavigationSettingsStore(prisma);
    await store.put(group, { mode: "aws", version: 0, reason: "Navegação da organização liberada", actorId: randomUUID() });
    const settings = new NavigationSettingsService(store, { openRoutingBaseUrl: "", awsServerKey: "falsa-rota", awsMobileMapKey: "falsa-mapa", awsRegion: "sa-east-1", awsRoutesEnabled: true, awsTenantIds: [allowed], dailyTenantCap: 5, dailyGlobalCap: 10, minIntervalSeconds: 30 });
    let reserves = 0, calls = 0;
    const service = new NavigationService(settings, {
      authorize: async () => undefined, loadDestination: async () => [-46, -23],
      consume: async () => { reserves++; return "granted"; },
      calculate: async () => { calls++; return { route_id: "r", distance_meters: 1, duration_seconds: 1, geometry: [[-46, -23], [-46, -23]], steps: [], attribution: "teste" }; },
    });
    const ask = (tenantId: string) => service.route({ tenantId, userId: randomUUID(), roles: [], permissions: [] }, "wo", { leg: "pickup", position: { latitude: -23, longitude: -46 }, reason: "start" });

    const added = await join("nova");
    assert.equal(await store.forTenant(added), "aws", "controle: pelo grupo ela estaria ligada");
    assert.deepEqual(await settings.bootstrap(added), { mode: "off", map_style_url: null });
    await assert.rejects(ask(added), { statusCode: 409, reason: "navigation_disabled" });
    assert.deepEqual([reserves, calls], [0, 0]);

    assert.equal((await settings.bootstrap(allowed)).mode, "aws");
    await ask(allowed);
    assert.deepEqual([reserves, calls], [1, 1]);
  } finally {
    for (const id of tenants) await withTenantRls(prisma, id, tx => tx.economicGroupMember.deleteMany({ where: { tenant_id: id } }));
    await prisma.platformAuditLog.deleteMany({ where: { entity: "economic_group_navigation", entity_id: group } });
    await prisma.$executeRaw`DELETE FROM economic_group_navigation_settings WHERE group_id=${group}::uuid`;
    await prisma.economicGroup.deleteMany({ where: { id: group } });
    for (const id of tenants) await prisma.tenant.delete({ where: { id } });
    await prisma.$disconnect();
  }
});
