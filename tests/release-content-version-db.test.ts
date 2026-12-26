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
  const yard = async (orgId: string) => (await admin.yard.create({ data: { tenant_id: orgId, name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" } })).id as string;
  yardA = await yard(tenantId);
  yardB = await yard(tenantId);
  foreignYard = await yard(otherTenantId);
  const persistedRole = await admin.role.findFirst({ where: { tenant_id: null, key: "legacy_unit_manager" } });
  assert.ok(persistedRole, "perfil canônico provisionado");
  const actor = async (orgId: string, yardId: string, denyPersonal = false) => {
    const email = `teste-${randomUUID()}@example.invalid`;
    const person = await admin.user.create({ data: { tenant_id: orgId, name: "Gestor de teste", email, status: "active" } });
    await admin.userRoleAssignment.create({ data: { tenant_id: orgId, user_id: person.id, role_id: persistedRole.id } });
    await admin.userAccessScope.create({ data: { tenant_id: orgId, user_id: person.id, scope_type: "YARD", yard_id: yardId, created_by: person.id, updated_by: person.id } });
    if (denyPersonal) {
      const inserted = await admin.$executeRawUnsafe(
        "INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, reason, created_by, updated_by) SELECT $1::uuid, $2::uuid, id, 'deny', 'Teste sem leitura pessoal', $2::uuid, $2::uuid FROM permissions WHERE key = 'parties:read_personal'", orgId, person.id,
      );
      assert.equal(inserted, 1, "negação de leitura pessoal aplicada");
    }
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
    assert.equal(denied.status, 404);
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
        expected_version: stale, recipient_party_id: third.id, recipient_authorization: "Autorização de teste",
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
