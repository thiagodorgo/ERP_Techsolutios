import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";
import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
if (!connectionString) throw new Error("release-content-version-db exige DATABASE_URL de banco descartável");
const applicationName = buildApplicationName("release-content-version");
let admin: any;
let locker: any;
let role: EphemeralRole;
let server: Server;
let baseUrl: string;
let tenantId: string;
let otherTenantId: string;
let profileId: string;
let otherProfileId: string;
let yardA: string;
let yardB: string;
let foreignYard: string;
let actors: { a: string; b: string; blind: string; outsideYard: string; outsideTenant: string };

type Reply = { status: number; body: any };

before(async () => {
  Object.assign(process.env, {
    CORE_SAAS_PERSISTENCE: "prisma", NODE_ENV: "test", LOG_LEVEL: "silent",
    JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me", JWT_EXPIRES_IN: "60m",
  });
  const [{ createPrismaClient, createPgAdapter }, { PrismaClient }] = await Promise.all([
    import("../src/database/pg-connection.js"), import("@prisma/client"),
  ]);
  admin = createPrismaClient(connectionString!);
  locker = createPrismaClient(connectionString!);
  role = await createEphemeralRole(admin, withApplicationName(connectionString!, applicationName), (url) =>
    new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
  const [posture] = await admin.$queryRawUnsafe("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  await assertApplicationNamePropagated(role.client, applicationName);
  (globalThis as { prisma?: unknown }).prisma = role.client;
  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/services/jwt.service.js"),
  ]);
  server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
  baseUrl = await getBaseUrl(server);
  const org = async () => {
    const tag = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Organização de teste", slug: `versao-${tag}`, modules: ["dashboard", "patios"] } });
    const [profile] = await admin.$queryRawUnsafe("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil de teste', 'PRIVATE') RETURNING id", tenant.id);
    return { tenantId: tenant.id as string, profileId: profile.id as string };
  };
  const primary = await org();
  const secondary = await org();
  ({ tenantId, profileId } = primary);
  otherTenantId = secondary.tenantId;
  otherProfileId = secondary.profileId;
  const yard = async (orgId: string) => (await admin.yard.create({ data: { tenant_id: orgId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, orgId), name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" } })).id as string;
  yardA = await yard(tenantId);
  yardB = await yard(tenantId);
  foreignYard = await yard(otherTenantId);
  const persistedRole = await admin.role.findFirst({ where: { tenant_id: null, key: "legacy_unit_manager" } });
  assert.ok(persistedRole, "perfil canônico provisionado");
  // O job backend só migra. O cenário de versão declara as permissões dos seus atores.
  const permissions = await Promise.all([
    ["impound:read", "Ler o processo de custódia"],
    ["release:process", "Montar o dossiê de liberação"],
    ["impound:transition", "Registrar a saída do veículo"],
    ["parties:read_personal", "Ler os dados pessoais do recebedor"],
  ].map(([key, description]) => admin.permission.upsert({
    where: { key },
    update: {},
    create: { key, description },
  })));
  const actor = async (orgId: string, yardId: string, denyPersonal = false) => {
    const email = `teste-${randomUUID()}@example.invalid`;
    const person = await admin.user.create({ data: { tenant_id: orgId, name: "Gestor de teste", email, status: "active" } });
    await admin.userRoleAssignment.create({ data: { tenant_id: orgId, user_id: person.id, role_id: persistedRole.id } });
    await admin.userAccessScope.create({ data: { tenant_id: orgId, user_id: person.id, scope_type: "YARD", yard_id: yardId, created_by: person.id, updated_by: person.id } });
    const grants = await admin.userPermissionGrant.createMany({
      data: permissions.map((permission) => ({
        tenant_id: orgId, user_id: person.id, permission_id: permission.id,
        effect: denyPersonal && permission.key === "parties:read_personal" ? "deny" : "allow",
        reason: "Teste de versão da liberação", created_by: person.id, updated_by: person.id,
      })),
    });
    assert.equal(grants.count, permissions.length, "permissões individuais da fixture provisionadas");
    return signAccessToken({ user_id: person.id, tenant_id: orgId, email, roles: ["legacy_unit_manager"] });
  };
  actors = {
    a: await actor(tenantId, yardA), b: await actor(tenantId, yardA), blind: await actor(tenantId, yardA, true),
    outsideYard: await actor(tenantId, yardB), outsideTenant: await actor(otherTenantId, foreignYard),
  };
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  delete (globalThis as { prisma?: unknown }).prisma;
  await role?.drop();
  await locker?.$disconnect();
  await admin?.$disconnect();
});

async function seed(orgId: string, profile: string, yardId: string) {
  const [process] = await admin.$queryRawUnsafe(
    "INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'RELEASE_IN_PROGRESS', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1, $4) RETURNING id",
    orgId, profile, yardId, "a".repeat(64),
  );
  const release = await admin.impoundRelease.create({ data: {
    tenant_id: orgId, process_id: process.id, kind: "STANDARD", status: "IN_PROGRESS", recipient_name: "Pessoa de teste",
  } });
  return { processId: process.id as string, releaseId: release.id as string };
}

async function request(token: string, processId: string, suffix: string, body?: Record<string, unknown>): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/release${suffix}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function collide(processId: string, releaseId: string, first: () => Promise<Reply>, second: () => Promise<Reply>): Promise<Reply[]> {
  let pending: Promise<Reply[]> | undefined;
  try {
    await locker.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", processId);
      await tx.$queryRawUnsafe("SELECT id FROM impound_releases WHERE id = $1::uuid FOR UPDATE", releaseId);
      pending = Promise.all([first(), second()]);
      const observed = await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 2, loser: pending, label: "as duas gravações esperam a trava" });
      assert.match(observed, /^bloqueado:/);
    }, { maxWait: 60_000, timeout: 60_000 });
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }
  return pending!;
}

test("T-02 parcial: duas pessoas no mesmo cartão serializam e outro pátio/organização não acessam", async () => {
  const target = await seed(tenantId, profileId, yardA);
  const otherYard = await seed(tenantId, profileId, yardB);
  const foreign = await seed(otherTenantId, otherProfileId, foreignYard);
  const read = await request(actors.a, target.processId, "");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const expectedVersion = read.body.data.version as string;
  for (const token of [actors.outsideYard, actors.outsideTenant]) {
    const denied = await request(token, target.processId, "/recipient", { expected_version: expectedVersion, recipient_phone: "11888880000" });
    assert.equal(denied.status, 404, JSON.stringify(denied.body));
  }
  const otherBefore = await admin.impoundRelease.findUnique({ where: { id: otherYard.releaseId } });
  const foreignBefore = await admin.impoundRelease.findUnique({ where: { id: foreign.releaseId } });
  const replies = await collide(target.processId, target.releaseId,
    () => request(actors.a, target.processId, "/recipient", { expected_version: expectedVersion, recipient_phone: "11911112222" }),
    () => request(actors.b, target.processId, "/recipient", { expected_version: expectedVersion, recipient_phone: "11933334444" }),
  );
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
  assert.equal(replies.find((reply) => reply.status === 409)!.body.error.reason, "release_version_stale");
  const stored = await admin.impoundRelease.findUnique({ where: { id: target.releaseId } });
  assert.equal(stored.content_version, 2);
  assert.ok(["11911112222", "11933334444"].includes(stored.recipient_phone));
  assert.equal(stored.field_versions.recipientPhone.v, 2);
  assert.deepEqual(await admin.impoundRelease.findUnique({ where: { id: otherYard.releaseId } }), otherBefore);
  assert.deepEqual(await admin.impoundRelease.findUnique({ where: { id: foreign.releaseId } }), foreignBefore);
});

test("T-02 parcial: cartões independentes aceitam a mesma versão e preservam os dois valores", async () => {
  const target = await seed(tenantId, profileId, yardA);
  const read = await request(actors.a, target.processId, "");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const expectedVersion = read.body.data.version as string;
  const replies = await collide(target.processId, target.releaseId,
    () => request(actors.a, target.processId, "/recipient", { expected_version: expectedVersion, recipient_phone: "11911112222" }),
    () => request(actors.b, target.processId, "/transport", { expected_version: expectedVersion, transport_mode: "CONVENIADO" }),
  );
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200]);
  const stored = await admin.impoundRelease.findUnique({ where: { id: target.releaseId } });
  assert.equal(stored.content_version, 3);
  assert.equal(stored.recipient_phone, "11911112222");
  assert.equal(stored.transport_mode, "CONVENIADO");
});

test("T-14 parcial: terceiro com versão velha não cria papel nem altera a liberação", async () => {
  const target = await seed(tenantId, profileId, yardA);
  const third = await admin.party.create({ data: { tenant_id: tenantId, kind: "PERSON", display_name: "Terceiro de teste", document_type: "NONE" } });
  const read = await request(actors.a, target.processId, "");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const stale = read.body.data.version as string;
  const winner = await request(actors.a, target.processId, "/recipient", { expected_version: stale, recipient_city: "Cidade atual" });
  assert.equal(winner.status, 200, JSON.stringify(winner.body));
  const before = await admin.impoundRelease.findUnique({ where: { id: target.releaseId } });
  const [countsBefore] = await admin.$queryRawUnsafe(`SELECT
    (SELECT count(*)::int FROM process_party_roles WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS roles,
    (SELECT count(*)::int FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS events,
    (SELECT count(*)::int FROM impound_outbox_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS outbox,
    (SELECT count(*)::int FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS charges`, tenantId, target.processId);
  let pending: Promise<Reply> | undefined;
  try {
    await locker.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", target.processId);
      pending = request(actors.b, target.processId, "/recipient", {
        expected_version: stale, recipient_party_id: third.id, recipient_authorization: "Autorização de teste", recipient_city: "Cidade do terceiro",
      });
      const observed = await waitForOwnBlockedOrSettled(admin, { applicationName, loser: pending, label: "terceiro espera a trava do processo" });
      assert.match(observed, /^bloqueado:/);
    }, { maxWait: 60_000, timeout: 60_000 });
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }
  const refused = await pending!;
  assert.deepEqual([refused.status, refused.body.error.reason], [409, "release_version_stale"]);
  assert.deepEqual(refused.body.error.details, { currentVersion: winner.body.data.version, changedFields: ["recipientCity"] });
  assert.deepEqual(await admin.impoundRelease.findUnique({ where: { id: target.releaseId } }), before);
  const [countsAfter] = await admin.$queryRawUnsafe(`SELECT
    (SELECT count(*)::int FROM process_party_roles WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS roles,
    (SELECT count(*)::int FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS events,
    (SELECT count(*)::int FROM impound_outbox_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS outbox,
    (SELECT count(*)::int FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid) AS charges`, tenantId, target.processId);
  assert.deepEqual(countsAfter, countsBefore);
});

test("T-04 parcial: token de uma liberação substituída não edita a linha nova", async () => {
  const target = await seed(tenantId, profileId, yardA);
  const oldView = await request(actors.a, target.processId, "");
  assert.equal(oldView.status, 200, JSON.stringify(oldView.body));
  const oldVersion = oldView.body.data.version as string;
  // Fixture de substituição: o fluxo HTTP de revogar/reabrir e a corrida real ainda precisam de prova separada.
  await admin.$transaction(async (tx: any) => {
    await tx.impoundRelease.update({ where: { id: target.releaseId }, data: { status: "REVOKED" } });
    await tx.impoundRelease.create({ data: {
      tenant_id: tenantId, process_id: target.processId, kind: "STANDARD", status: "IN_PROGRESS", recipient_name: "Nova pessoa de teste",
    } });
  });
  const current = await request(actors.a, target.processId, "");
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.notEqual(current.body.data.version, oldVersion);
  const before = await admin.impoundRelease.findUnique({ where: { id: current.body.data.id } });
  const refused = await request(actors.a, target.processId, "/recipient", { expected_version: oldVersion, recipient_name: "Não deve gravar" });
  assert.deepEqual([refused.status, refused.body.error.reason], [409, "release_replaced"]);
  assert.deepEqual(await admin.impoundRelease.findUnique({ where: { id: current.body.data.id } }), before);
});

test("T-15 parcial: escrita igual carimba versão e duas abas sem leitura pessoal são indistinguíveis", async () => {
  const target = await seed(tenantId, profileId, yardA);
  const read = await request(actors.a, target.processId, "");
  const blindRead = await request(actors.blind, target.processId, "");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(blindRead.status, 200, JSON.stringify(blindRead.body));
  const initial = read.body.data.version as string;
  assert.equal(blindRead.body.data.version, initial);
  assert.notEqual(blindRead.body.data.recipientName, "Pessoa de teste");
  const sameValue = await request(actors.a, target.processId, "/recipient", { expected_version: initial, recipient_name: "Pessoa de teste" });
  assert.equal(sameValue.status, 200, JSON.stringify(sameValue.body));
  assert.notEqual(sameValue.body.data.version, initial);
  const saved = await admin.impoundRelease.findUnique({ where: { id: target.releaseId } });
  assert.equal(saved.content_version, 2);
  assert.equal(saved.field_versions.recipientName.v, 2);
  assert.equal(typeof saved.field_versions.recipientName.by, "string");
  assert.equal(JSON.stringify(saved.field_versions).includes("Pessoa de teste"), false);
  const sameBlind = await request(actors.blind, target.processId, "/recipient", { expected_version: initial, recipient_name: "Pessoa de teste" });
  const otherBlind = await request(actors.blind, target.processId, "/recipient", { expected_version: initial, recipient_name: "Outra pessoa" });
  assert.deepEqual([sameBlind.status, otherBlind.status], [409, 409]);
  assert.deepEqual(sameBlind.body, otherBlind.body);
  assert.deepEqual(sameBlind.body.error.details, { currentVersion: sameValue.body.data.version, changedFields: ["recipientName"] });
  assert.equal(JSON.stringify(sameBlind.body).includes("Pessoa de teste"), false);
  assert.deepEqual(await admin.impoundRelease.findUnique({ where: { id: target.releaseId } }), saved);
});

// T-04: a leitura da conclusão ocorre antes de a outra pessoa confirmar o contato.
// A fila de locks também permite tirar um retrato depois da gravação vencedora e antes da conclusão.
async function seedVersionRace(kind: "STANDARD" | "FOR_REPAIR") {
  const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: `Perfil ${randomUUID()}`, scope: "PUBLIC_AGREEMENT" } });
  const service = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Remocao ${randomUUID()}`, service_type: "reboque", custody_profile_id: profile.id } });
  const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela ${randomUUID()}`, currency: "BRL", status: "published", is_active: true } });
  const tariff = await admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, name: "Remocao", unit_price: "70.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
  const now = new Date();
  const actorId = JSON.parse(Buffer.from(actors.a.split(".")[1]!, "base64url").toString("utf8")).sub as string;
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: tenantId, profile_id: profile.id, yard_id: yardA, origin_authority: "Autoridade", vehicle_unidentified: true,
    unidentified_reason: "Teste", status: kind === "STANDARD" ? "RELEASE_IN_PROGRESS" : "ACTIVE_CUSTODY",
    entered_at: now, frozen_at: kind === "STANDARD" ? now : null, custody_seq_head: 1, custody_hash_head: "b".repeat(64),
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
    regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
    regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const area = await admin.yardArea.create({ data: { tenant_id: tenantId, yard_id: yardA, kind: "SECTION", name: `Area ${randomUUID()}` } });
  await admin.yardSpot.create({ data: { tenant_id: tenantId, area_id: area.id, code: "T04", status: "OCCUPIED", current_process_id: process.id } });
  await admin.custodyEvent.create({ data: { tenant_id: tenantId, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: process.status }, occurred_at: now, prev_hash: "a".repeat(64), hash: "b".repeat(64) } });
  await admin.processCharge.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "70.00", total_amount: "70.00", currency: "BRL", tariff_id: tariff.id, service_catalog_id: service.id, client_action_id: randomUUID(), settled_at: now } });
  const release = await admin.impoundRelease.create({ data: {
    tenant_id: tenantId, process_id: process.id, kind, status: "AUTHORIZED", recipient_name: "Pessoa de teste",
    recipient_phone: "11911112222", recipient_street: "Rua de teste", authority_approved_at: now, authority_approved_by: actorId,
    repair_deadline: kind === "FOR_REPAIR" ? new Date(now.getTime() + 20 * 86400_000) : null,
  } });
  // A tarifa mudou depois da abertura; a cobrança de remoção quitada continua em 70.
  const pivot = new Date(Date.now() - 1_000);
  await admin.tariff.update({ where: { id: tariff.id }, data: { valid_to: pivot } });
  const exitTable = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela saida ${randomUUID()}`, currency: "BRL", status: "published", is_active: true } });
  await admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: exitTable.id, service_catalog_id: service.id, name: "Remocao saida", unit_price: "100.00", currency: "BRL", origin: "test", status: "active", is_active: true, valid_from: pivot } });
  return { processId: process.id as string, releaseId: release.id as string };
}

async function versionRaceSnapshot(tx: any, processId: string) {
  const [snapshot] = await tx.$queryRawUnsafe(`SELECT
    (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id), '[]'::jsonb) FROM process_charges c WHERE c.tenant_id=$1::uuid AND c.process_id=$2::uuid) charges,
    (SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id), '[]'::jsonb) FROM custody_events e WHERE e.tenant_id=$1::uuid AND e.process_id=$2::uuid) events,
    (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id), '[]'::jsonb) FROM audit_logs a WHERE a.tenant_id=$1::uuid) audits,
    (SELECT to_jsonb(p) FROM impound_processes p WHERE p.tenant_id=$1::uuid AND p.id=$2::uuid) process,
    (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]'::jsonb) FROM yard_spots s WHERE s.tenant_id=$1::uuid AND s.current_process_id=$2::uuid) spots,
    (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]'::jsonb) FROM impound_releases r WHERE r.tenant_id=$1::uuid AND r.process_id=$2::uuid) releases`, tenantId, processId);
  return snapshot;
}

for (const kind of ["STANDARD", "FOR_REPAIR"] as const) {
  test(`T-04 ${kind}: contato concorrente vence e saída velha não deixa efeitos`, async () => {
    const target = await seedVersionRace(kind);
    const initial = await request(actors.a, target.processId, "");
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    const version = initial.body.data.version as string;
    let writer: Promise<Reply> | undefined;
    let reader: Promise<unknown> | undefined;
    let loser: Promise<Reply> | undefined;
    try {
      await locker.$transaction(async (tx: any) => {
        await tx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", target.processId);
        writer = request(actors.a, target.processId, "/recipient", { expected_version: version, recipient_phone: "11933334444" });
        assert.match(await waitForOwnBlockedOrSettled(admin, { applicationName, loser: writer, label: "contato espera processo" }), /^bloqueado:/);
        reader = role.client.$transaction(async (snapshotTx: any) => {
          await snapshotTx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantId);
          await snapshotTx.$queryRawUnsafe("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", target.processId);
          // A auditoria da rota vencedora é posterior ao commit da escrita. Espere a resposta HTTP
          // enquanto a saída continua bloqueada, para incluí-la no retrato anterior à recusa.
          const saved = await writer!;
          assert.equal(saved.status, 200, JSON.stringify(saved.body));
          return versionRaceSnapshot(snapshotTx, target.processId);
        }, { maxWait: 60_000, timeout: 60_000 });
        assert.match(await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 2, loser: reader, label: "retrato espera contato" }), /^bloqueado:/);
        loser = request(actors.b, target.processId, kind === "STANDARD" ? "/consume" : "/for-repair/start", { expected_version: version });
        assert.match(await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 3, loser, label: "saída espera retrato" }), /^bloqueado:/);
      }, { maxWait: 60_000, timeout: 60_000 });
    } catch (error) {
      await Promise.allSettled([writer, reader, loser].filter(Boolean) as Promise<unknown>[]);
      throw error;
    }
    const winner = await writer!;
    assert.equal(winner.status, 200, JSON.stringify(winner.body));
    const before = await reader!;
    const refused = await loser!;
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error.reason, "release_version_stale");
    assert.deepEqual(refused.body.error.details, { currentVersion: winner.body.data.version, changedFields: ["recipientPhone"] });
    assert.deepEqual(await versionRaceSnapshot(admin, target.processId), before);
    if (kind === "STANDARD") {
      const control = await request(actors.b, target.processId, "/consume", { expected_version: winner.body.data.version });
      assert.deepEqual([control.status, control.body.error.reason], [409, "release_debts_unsettled"]);
      const adjustments = await admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: target.processId, kind: "ADJUSTMENT" } });
      assert.equal(adjustments.length, 1);
      assert.equal(adjustments[0].total_amount.toString(), "30");
      const again = await request(actors.b, target.processId, "/consume", { expected_version: winner.body.data.version });
      assert.deepEqual([again.status, again.body.error.reason], [409, "release_debts_unsettled"]);
      assert.equal(await admin.processCharge.count({ where: { tenant_id: tenantId, process_id: target.processId, kind: "ADJUSTMENT" } }), 1);
    }
  });
}
