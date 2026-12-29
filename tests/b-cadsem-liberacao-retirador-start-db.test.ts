import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";
import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL?.trim();
if (!connectionString) throw new Error("release-content-version-db exige DATABASE_URL de banco descartável");
const applicationName = buildApplicationName("cadsem-release-start");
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
  // O job `backend` só migra: as permissões dos perfis nascem do provisionamento do deploy (idempotente, sob trava).
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: process.env, stdio: "pipe" });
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
  const yard = async (orgId: string) => (await admin.yard.create({ data: { tenant_id: orgId, branch_id: await insertFilialSql(admin, orgId), name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" } })).id as string;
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


const complete = { recipient_name: "Pessoa de teste", recipient_phone: "11987654321", recipient_street: "Rua Um", recipient_number: "1", recipient_city: "Cidade", recipient_state: "SP" };

async function seedStart() {
  const [process] = await admin.$queryRawUnsafe(
    "INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'ACTIVE_CUSTODY', now(), 0) RETURNING id",
    tenantId, profileId, yardA,
  );
  await admin.$executeRawUnsafe("INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 1, 1, 'BRL')", tenantId, process.id);
  return process.id as string;
}

test("T-71: start recusa campos ausentes sem efeitos e persiste retrato completo", async () => {
  const processId = await seedStart();
  const before = await admin.impoundProcess.findUnique({ where: { id: processId } });
  const rejected = await request(actors.a, processId, "/start", {});
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.reason ?? rejected.body.error?.reason, "release_recipient_incomplete");
  assert.deepEqual(await admin.impoundProcess.findUnique({ where: { id: processId } }), before);
  assert.equal(await admin.impoundRelease.count({ where: { process_id: processId } }), 0);
  const opened = await request(actors.a, processId, "/start", complete);
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const row = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: processId } });
  assert.deepEqual([row.recipient_name, row.recipient_phone, row.recipient_street, row.recipient_number, row.recipient_city, row.recipient_state], Object.values(complete));
});

test("T-71: liberação antiga incompleta permanece disponível para completar", async () => {
  const old = await seed(tenantId, profileId, yardA);
  const read = await request(actors.a, old.processId, "");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const version = read.body.data.version;
  const updated = await request(actors.a, old.processId, "/recipient", { ...complete, expected_version: version });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  const row = await admin.impoundRelease.findUniqueOrThrow({ where: { id: old.releaseId } });
  assert.equal(row.recipient_phone, complete.recipient_phone);
  assert.equal(row.recipient_street, complete.recipient_street);
});
