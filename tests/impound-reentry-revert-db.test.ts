import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { signAccessToken } from "../src/modules/auth/index.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  RlsPrismaImpoundRepository,
  setImpoundReentryFailpointForTests,
} from "../src/modules/impound/impound-prisma.repository.js";
import type { ReenterProcessInput } from "../src/modules/impound/impound.types.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { ReleaseService } from "../src/modules/release/release.service.js";
import type { RevertReleaseInput } from "../src/modules/release/release.types.js";
import { seedVehicleType } from "./helpers/tipo-de-veiculo-db.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M01-05b exige DATABASE_URL no PostgreSQL próprio da tarefa.");
const admin = createPrismaClient(connectionString);
let runtimeRole: EphemeralRole;
let repository: RlsPrismaImpoundRepository;
let releaseRepository: RlsPrismaReleaseRepository;
let appServer: Server;
let appBaseUrl: string;

before(async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? "15m";
  const { env } = await import("../src/config/env.js");
  (env as { CORE_SAAS_PERSISTENCE: "memory" | "prisma" }).CORE_SAAS_PERSISTENCE = "prisma";
  runtimeRole = await createEphemeralRole(admin, connectionString);
  repository = new RlsPrismaImpoundRepository(runtimeRole.client);
  releaseRepository = new RlsPrismaReleaseRepository(runtimeRole.client);
  (globalThis as { prisma?: unknown }).prisma = runtimeRole.client;
  const [posture] = await runtimeRole.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
  ]);
  const client = runtimeRole.client;
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(
    client,
    new repos.TenantRepository(client),
    new repos.UserRepository(client),
    new repos.RoleRepository(client),
    new repos.UserRoleRepository(client),
    new repos.AuditLogRepository(client),
  ));
  appServer = createApp(core).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => appServer.once("listening", resolve));
  appBaseUrl = `http://127.0.0.1:${(appServer.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  setImpoundReentryFailpointForTests(undefined);
  if (appServer) await new Promise<void>((resolve, reject) => appServer.close((error) => error ? reject(error) : resolve()));
  await runtimeRole?.drop();
  await admin.$disconnect();
});

type Seed = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly yardId: string;
  readonly profileId: string;
  readonly processId: string;
  readonly vehicleChassis: string;
  readonly exitAt: Date;
};

async function seedOrigin(
  status = "TRANSFERRED_OUT",
  exitAt = new Date("2026-06-10T16:00:00.000Z"),
  withProcessExit = status !== "RELEASED",
): Promise<Seed> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await admin.tenant.create({ data: { name: `M0105B ${suffix}`, slug: `m0105b-${suffix}`, modules: ["patios"] } });
  assert.equal(await admin.role.count({ where: { tenant_id: tenant.id } }), 0, "organização recém-criada não pode nascer com papel");
  const actor = await admin.user.create({ data: {
    tenant_id: tenant.id, name: "Operador M0105B", email: `${suffix}@example.invalid`,
  } });
  const profile = await admin.jurisdictionProfile.create({ data: {
    tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT",
  } });
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
  const yard = await admin.yard.create({ data: {
    tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${suffix}`, address: "Endereço de teste",
    timezone: "America/Sao_Paulo",
  } });
  const vehicleChassis = `CHASSI-${suffix}`;
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: tenant.id, yard_id: yard.id, profile_id: profile.id,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
    regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "CALENDAR",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    status, entered_at: new Date("2026-06-01T12:00:00.000Z"),
    origin_authority: "Autoridade M0105B", vehicle_plate: `R${suffix.slice(0, 6).toUpperCase()}`,
    vehicle_chassis: vehicleChassis, vehicle_unidentified: false,
  } });
  if (withProcessExit && status !== "ACTIVE_CUSTODY") {
    await admin.processExit.create({ data: {
      tenant_id: tenant.id, process_id: process.id, kind: "OTHER_DESTINATION",
      destination_type: "OTHER", destination_label: "Outro destino",
      exit_at: exitAt, recorded_at: exitAt, created_by: actor.id,
    } });
  }
  return {
    tenantId: tenant.id, actorId: actor.id, yardId: yard.id,
    profileId: profile.id, processId: process.id, vehicleChassis, exitAt,
  };
}

function input(seed: Seed, action = randomUUID(), hash = "a".repeat(64)): ReenterProcessInput {
  return {
    tenantId: seed.tenantId, originProcessId: seed.processId, actorId: seed.actorId,
    yardId: seed.yardId, clientActionId: action, requestHash: hash,
    reason: "NEW_REMOVAL", occurredAt: new Date("2026-06-12T12:00:00.000Z"),
  };
}

const ACTOR_ROLE_PERMISSIONS = {
  operator: ["impound:read", "impound:transition"],
  inventory: ["impound:read", "impound:create"],
  manager: ["impound:read", "impound:create", "impound:transition"],
  auditor: [],
} as const;

function expectedActorRolePermissions(key: keyof typeof ACTOR_ROLE_PERMISSIONS): readonly string[] {
  if (key === "operator") return ["impound:read", "impound:transition"];
  if (key === "inventory") return ["impound:read", "impound:create"];
  if (key === "manager") return ["impound:read", "impound:create", "impound:transition"];
  return [];
}

async function seedActorRole(
  tenantId: string,
  userId: string,
  key: keyof typeof ACTOR_ROLE_PERMISSIONS,
  permissions: readonly string[],
  scopes: readonly ({ type: "ORGANIZATION" } | { type: "YARD"; yardId: string } | { type: "AUTHORITY"; profileId: string })[],
  grantReleaseRevert = false,
): Promise<string> {
  const [role] = await admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO roles (tenant_id, key, name, scope)
    VALUES (${tenantId}::uuid, ${key}, ${`Papel ${key}`}, 'tenant') RETURNING id::text
  `;
  for (const permission of permissions) {
    await admin.$executeRaw`INSERT INTO permissions (key, description) VALUES (${permission}, ${permission}) ON CONFLICT (key) DO NOTHING`;
    await admin.$executeRaw`
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT ${role.id}::uuid, id FROM permissions WHERE key = ${permission}
      ON CONFLICT (role_id, permission_id) DO NOTHING
    `;
  }
  await admin.$executeRaw`
    INSERT INTO user_role_assignments (tenant_id, user_id, role_id)
    VALUES (${tenantId}::uuid, ${userId}::uuid, ${role.id}::uuid)
  `;
  for (const scope of scopes) {
    await admin.$executeRaw`
      INSERT INTO user_access_scopes
        (tenant_id, user_id, scope_type, yard_id, jurisdiction_profile_id, created_by, updated_by)
      VALUES (
        ${tenantId}::uuid, ${userId}::uuid, ${scope.type},
        ${scope.type === "YARD" ? scope.yardId : null}::uuid,
        ${scope.type === "AUTHORITY" ? scope.profileId : null}::uuid,
        ${userId}::uuid, ${userId}::uuid
      )
    `;
  }
  if (grantReleaseRevert) {
    await admin.$executeRaw`INSERT INTO permissions (key, description) VALUES ('release:revert', 'release:revert') ON CONFLICT (key) DO NOTHING`;
    await admin.$executeRaw`
      INSERT INTO user_permission_grants
        (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
      SELECT ${tenantId}::uuid, ${userId}::uuid, id, 'allow', now() - interval '1 minute', now() + interval '1 day',
        'Concessão sintética de teste', ${userId}::uuid, ${userId}::uuid
      FROM permissions WHERE key = 'release:revert'
    `;
  }
  const user = await admin.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  return signAccessToken({ user_id: userId, tenant_id: tenantId, email: user.email, roles: [key] as never });
}

type RevertSeed = Seed & {
  readonly approverId: string;
  readonly revokerId: string;
  readonly releaseId: string;
};

async function seedRevert(): Promise<RevertSeed> {
  const seed = await seedOrigin("ACTIVE_CUSTODY", new Date(), false);
  const revoker = await admin.user.create({ data: {
    tenant_id: seed.tenantId, name: "Revogador M0105B", email: `${randomUUID()}@example.invalid`,
  } });
  // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
  const unit = await admin.authorityUnit.create({ data: {
    tenant_id: seed.tenantId, kind: "ORGAO", name: "Unidade M0105B",
  } });
  const credential = await admin.authorityCredential.create({ data: {
    tenant_id: seed.tenantId, authority_name: "Autoridade M0105B",
    username: `m0105b-${randomUUID()}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
    authority_unit_id: unit.id,
  } });
  const process = await admin.impoundProcess.update({
    where: { id: seed.processId },
    data: { status: "RELEASE_IN_PROGRESS", frozen_at: new Date("2026-06-10T12:00:00.000Z") },
  });
  await admin.custodyEvent.create({ data: {
    tenant_id: seed.tenantId, process_id: seed.processId, seq: 1, type: "STATUS_CHANGE",
    payload: { from: "ACTIVE_CUSTODY", to: "RELEASE_IN_PROGRESS" },
    occurred_at: new Date("2026-06-10T12:00:00.000Z"), prev_hash: "a".repeat(64), hash: "b".repeat(64),
  } });
  await admin.impoundProcess.update({
    where: { id: seed.processId }, data: { custody_seq_head: 1, custody_hash_head: "b".repeat(64) },
  });
  const release = await admin.impoundRelease.create({ data: {
    tenant_id: seed.tenantId, process_id: process.id, status: "AUTHORIZED", kind: "STANDARD",
    recipient_name: "Destinatário M0105B", authority_approved_by: seed.actorId,
    authority_approved_at: new Date("2026-06-10T12:00:00.000Z"),
  } });
  await admin.releaseAuthorityDecision.create({ data: {
    tenant_id: seed.tenantId, release_id: release.id, credential_id: credential.id,
    decision: "APPROVED", decided_at: new Date("2026-06-10T12:00:00.000Z"),
  } });
  return { ...seed, approverId: seed.actorId, revokerId: revoker.id, releaseId: release.id };
}

async function seedRevertInTenant(base: RevertSeed): Promise<RevertSeed> {
  const revoker = await admin.user.create({ data: {
    tenant_id: base.tenantId, name: "Outro revogador M0105B", email: `${randomUUID()}@example.invalid`,
  } });
  // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
  const unit = await admin.authorityUnit.create({ data: {
    tenant_id: base.tenantId, kind: "ORGAO", name: "Unidade M0105B (segundo processo)",
  } });
  const credential = await admin.authorityCredential.create({ data: {
    tenant_id: base.tenantId, authority_name: "Autoridade M0105B",
    username: `m0105b-${randomUUID()}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
    authority_unit_id: unit.id,
  } });
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: base.tenantId, yard_id: base.yardId, profile_id: base.profileId,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
    regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "CALENDAR",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], status: "ACTIVE_CUSTODY",
    entered_at: new Date("2026-06-01T12:00:00.000Z"), origin_authority: "Autoridade M0105B",
    vehicle_plate: "RVT1234", vehicle_unidentified: false,
    custody_seq_head: 1, custody_hash_head: "b".repeat(64),
  } });
  await admin.custodyEvent.create({ data: {
    tenant_id: base.tenantId, process_id: process.id, seq: 1, type: "STATUS_CHANGE",
    payload: { from: "ACTIVE_CUSTODY", to: "RELEASE_IN_PROGRESS" },
    occurred_at: new Date("2026-06-10T12:00:00.000Z"), prev_hash: "a".repeat(64), hash: "b".repeat(64),
  } });
  await admin.impoundProcess.update({
    where: { id: process.id },
    data: { status: "RELEASE_IN_PROGRESS", frozen_at: new Date("2026-06-10T12:00:00.000Z") },
  });
  const release = await admin.impoundRelease.create({ data: {
    tenant_id: base.tenantId, process_id: process.id, status: "AUTHORIZED", kind: "STANDARD",
    recipient_name: "Destinatário M0105B", authority_approved_by: base.approverId,
    authority_approved_at: new Date("2026-06-10T12:00:00.000Z"),
  } });
  await admin.releaseAuthorityDecision.create({ data: {
    tenant_id: base.tenantId, release_id: release.id, credential_id: credential.id,
    decision: "APPROVED", decided_at: new Date("2026-06-10T12:00:00.000Z"),
  } });
  return {
    ...base, processId: process.id, releaseId: release.id, revokerId: revoker.id,
    vehicleChassis: base.vehicleChassis,
  };
}

async function seedExitedInTenant(base: Seed, yardId: string): Promise<Seed> {
  const actor = await admin.user.create({ data: {
    tenant_id: base.tenantId, name: "Ator de saída", email: `${randomUUID()}@example.invalid`,
  } });
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: base.tenantId, yard_id: yardId, profile_id: base.profileId,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
    regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "CALENDAR",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], status: "TRANSFERRED_OUT",
    entered_at: new Date("2026-06-01T12:00:00.000Z"), origin_authority: "Autoridade M0105B",
    vehicle_plate: `X${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`,
    vehicle_unidentified: false,
  } });
  await admin.processExit.create({ data: {
    tenant_id: base.tenantId, process_id: process.id, kind: "OTHER_DESTINATION",
    destination_type: "OTHER", destination_label: "Outro destino", exit_at: base.exitAt,
    recorded_at: base.exitAt, created_by: actor.id,
  } });
  return { ...base, actorId: actor.id, yardId, processId: process.id };
}

async function tenantSnapshot(tenantId: string): Promise<Record<string, unknown>> {
  const [reentries, processes, events, outbox, releases, reversals, suspensions] = await Promise.all([
    admin.impoundReentry.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    admin.impoundProcess.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" }, select: {
      id: true, status: true, frozen_at: true, custody_seq_head: true, origin_process_id: true,
    } }),
    admin.custodyEvent.findMany({ where: { tenant_id: tenantId }, orderBy: [{ process_id: "asc" }, { seq: "asc" }] }),
    admin.impoundOutboxEvent.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    admin.impoundRelease.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" }, select: { id: true, status: true } }),
    admin.releaseAuthorityReversal.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    admin.impoundDailySuspension.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
  ]);
  return { reentries, processes, events, outbox, releases, reversals, suspensions };
}

function revertInput(seed: RevertSeed, overrides: Partial<RevertReleaseInput> = {}): RevertReleaseInput {
  return {
    tenantId: seed.tenantId, processId: seed.processId, releaseId: seed.releaseId,
    expectedFrom: "RELEASE_IN_PROGRESS", reason: "Reanálise", reference: "OF-M0105B",
    actorUserId: seed.revokerId, clientActionId: randomUUID(), requestHash: "d".repeat(64),
    occurredAt: new Date("2026-06-11T12:00:00.000Z"), ...overrides,
  };
}

async function waitForLockWait(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await admin.$queryRaw<Array<{ wait_event_type: string | null }>>`
      SELECT wait_event_type FROM pg_stat_activity
      WHERE usename = ${runtimeRole.roleName} AND wait_event_type = 'Lock'
    `;
    if (rows.length > 0) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("T-N1C não observou wait_event_type = 'Lock' em 30 s");
}

function assertOnlyErrorEnvelope(body: unknown, reference: unknown, forbidden: readonly string[]): void {
  const shape = (value: unknown, path = "$", out: string[] = []): string[] => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => shape(item, `${path}[${index}]`, out));
    } else if (value && typeof value === "object") {
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        out.push(`${path}.${key}`);
        shape((value as Record<string, unknown>)[key], `${path}.${key}`, out);
      }
    }
    return out;
  };
  assert.deepEqual(shape(body), shape(reference));
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes('"release"') && !serialized.includes('"checks"') && !serialized.includes('"data"'));
  for (const value of forbidden) assert.ok(!serialized.includes(value), `envelope vazou ${value}`);
}

async function postJson(route: string, token: string, body: unknown): Promise<{ status: number; json: any; text: string }> {
  const response = await fetch(`${appBaseUrl}${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, json, text };
}

function releaseService(): ReleaseService {
  const chargeState = async () => ({
    debtsSettled: true, reconciliationConsistent: true, settledTotal: "0.00",
    overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0,
    nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 0,
  });
  const closeDailies = async () => ({ errors: 0 });
  return new ReleaseService(
    releaseRepository,
    repository as never,
    chargeState,
    closeDailies,
    undefined,
    { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
  );
}

test("T-05 auto-reversão; T-05R/T-07R1 replay; T-07R2 divergência", async () => {
  const self = await seedRevert();
  await assert.rejects(
    releaseService().revert(
      { tenantId: self.tenantId, userId: self.revokerId }, self.processId,
      { reason: "Reanálise", reference: "OF-M0105B" },
    ),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 400
      && (error as { reason?: string }).reason === "invalid_client_action_id",
  );
  await assert.rejects(
    releaseRepository.revertReleaseAtomic(revertInput(self, { actorUserId: self.approverId })),
    (error: unknown) => (error as { reason?: string }).reason === "release_authority_self_revert",
  );
  assert.equal(await admin.releaseAuthorityReversal.count({ where: { tenant_id: self.tenantId } }), 0);

  const seed = await seedRevert();
  const clientActionId = randomUUID();
  const request = revertInput(seed, { clientActionId });
  const first = await releaseRepository.revertReleaseAtomic(request);
  const replay = await releaseRepository.revertReleaseAtomic(request);
  assert.equal(replay.release.id, first.release.id);
  assert.equal(await admin.releaseAuthorityReversal.count({ where: { tenant_id: seed.tenantId } }), 1);
  assert.equal(await admin.impoundDailySuspension.count({ where: { tenant_id: seed.tenantId, process_id: seed.processId } }), 1);
  assert.equal(await admin.custodyEvent.count({ where: { tenant_id: seed.tenantId, process_id: seed.processId, type: "STATUS_CHANGE" } }), 2);
  await assert.rejects(
    releaseRepository.revertReleaseAtomic({ ...request, requestHash: "e".repeat(64) }),
    (error: unknown) => (error as { reason?: string }).reason === "revert_client_action_payload_mismatch",
  );
  await assert.rejects(
    releaseRepository.revertReleaseAtomic({ ...request, clientActionId: randomUUID() }),
    (error: unknown) => ["concurrent_custody_append", "release_already_revoked"].includes((error as { reason?: string }).reason ?? ""),
  );
});

test("T-N1D direto no repositório: o mesmo client_action_id num segundo processo ainda ativo recusa 409 sem escrever", async () => {
  const third = await seedRevert();
  const fourth = { ...(await seedRevertInTenant(third)), revokerId: third.revokerId };
  const clientActionId = randomUUID();
  const requestHash = "f".repeat(64);
  await releaseRepository.revertReleaseAtomic(revertInput(third, { clientActionId, requestHash }));
  const before = {
    count: await admin.releaseAuthorityReversal.count({ where: { tenant_id: third.tenantId } }),
    release: await admin.impoundRelease.findUniqueOrThrow({ where: { id: fourth.releaseId }, select: { status: true } }),
    process: await admin.impoundProcess.findUniqueOrThrow({ where: { id: fourth.processId }, select: { status: true, frozen_at: true } }),
  };
  await assert.rejects(
    releaseRepository.revertReleaseAtomic(revertInput(fourth, { clientActionId, requestHash })),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "revert_client_action_payload_mismatch",
  );
  assert.deepEqual({
    count: await admin.releaseAuthorityReversal.count({ where: { tenant_id: third.tenantId } }),
    release: await admin.impoundRelease.findUniqueOrThrow({ where: { id: fourth.releaseId }, select: { status: true } }),
    process: await admin.impoundProcess.findUniqueOrThrow({ where: { id: fourth.processId }, select: { status: true, frozen_at: true } }),
  }, before);
});

test("T-N1 revert com o mesmo client_action_id em outro processo recusa 409 sem devolver a liberação anterior nem escrever", async () => {
  const first = await seedRevert();
  const second = { ...(await seedRevertInTenant(first)), revokerId: first.revokerId };
  const token = await seedActorRole(
    first.tenantId, first.revokerId, "manager", ACTOR_ROLE_PERMISSIONS.manager,
    [{ type: "ORGANIZATION" }], true,
  );
  const clientActionId = randomUUID();
  const body = { reason: "Reanálise", reference: "OF-M0105B", client_action_id: clientActionId };
  const firstResponse = await postJson(`/impound-processes/${first.processId}/release/revert`, token, body);
  assert.equal(firstResponse.status, 200, firstResponse.text);
  const before = {
    count: await admin.releaseAuthorityReversal.count({ where: { tenant_id: first.tenantId } }),
    release: await admin.impoundRelease.findUniqueOrThrow({ where: { id: second.releaseId }, select: { status: true } }),
    process: await admin.impoundProcess.findUniqueOrThrow({ where: { id: second.processId }, select: { status: true, frozen_at: true } }),
  };
  const mismatch = await postJson(`/impound-processes/${second.processId}/release/revert`, token, body);
  assert.equal(mismatch.status, 409, mismatch.text);
  assert.equal(mismatch.json?.error?.reason, "revert_client_action_payload_mismatch");
  const reference = await postJson(`/impound-processes/${first.processId}/release/revert`, token, { ...body, reason: "Outro motivo" });
  assert.equal(reference.status, 409, reference.text);
  assertOnlyErrorEnvelope(mismatch.json, reference.json, [first.releaseId, first.processId, second.releaseId, second.processId]);
  assert.deepEqual({
    count: await admin.releaseAuthorityReversal.count({ where: { tenant_id: first.tenantId } }),
    release: await admin.impoundRelease.findUniqueOrThrow({ where: { id: second.releaseId }, select: { status: true } }),
    process: await admin.impoundProcess.findUniqueOrThrow({ where: { id: second.processId }, select: { status: true, frozen_at: true } }),
  }, before);
  assert.equal((await postJson(`/impound-processes/${first.processId}/release/revert`, token, body)).status, 200);
  assert.equal((await postJson(`/impound-processes/${second.processId}/release/revert`, token, { ...body, client_action_id: randomUUID() })).status, 200);
});

test("T-N1C corrida entre processos com barreira: a perdedora recebe 409 revert_client_action_payload_mismatch e fica intacta", async () => {
  const occupied = await seedRevert();
  const contender = { ...(await seedRevertInTenant(occupied)), revokerId: occupied.revokerId };
  const occupiedDecision = await admin.releaseAuthorityDecision.findFirstOrThrow({
    where: { tenant_id: occupied.tenantId, release_id: occupied.releaseId, decision: "APPROVED" },
  });
  const clientActionId = randomUUID();
  const requestHash = "9".repeat(64);
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => { unblock = resolve; });
  let inserted!: () => void;
  const insertedPromise = new Promise<void>((resolve) => { inserted = resolve; });
  const blocker = admin.$transaction(async (tx) => {
    await tx.releaseAuthorityReversal.create({ data: {
      tenant_id: occupied.tenantId,
      release_id: occupied.releaseId,
      reverses_decision_id: occupiedDecision.id,
      decision: "REVOKED",
      actor_user_id: occupied.revokerId,
      client_action_id: clientActionId,
      request_hash: requestHash,
      reason: "Reanálise",
      reference: "OF-M0105B",
      decided_at: new Date("2026-06-11T12:00:00.000Z"),
    } });
    inserted();
    await blocked;
  }, { timeout: 60_000 });
  await insertedPromise;
  const before = await admin.impoundRelease.findUniqueOrThrow({ where: { id: contender.releaseId }, select: { status: true } });
  const rejectedAttempt = assert.rejects(
    releaseRepository.revertReleaseAtomic(revertInput(contender, { clientActionId, requestHash })),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "revert_client_action_payload_mismatch",
  );
  await waitForLockWait(30_000);
  unblock();
  await blocker;
  await rejectedAttempt;
  assert.deepEqual(
    await admin.impoundRelease.findUniqueOrThrow({ where: { id: contender.releaseId }, select: { status: true } }),
    before,
  );
  assert.equal(await admin.releaseAuthorityReversal.count({ where: { tenant_id: occupied.tenantId, client_action_id: clientActionId } }), 1);
});

test("T-N1R dez corridas pela rota: sempre uma 200 e uma 409 do contrato, uma reversão", async () => {
  const base = await seedRevert();
  const token = await seedActorRole(
    base.tenantId, base.revokerId, "manager", ACTOR_ROLE_PERMISSIONS.manager,
    [{ type: "ORGANIZATION" }], true,
  );
  for (let round = 0; round < 10; round += 1) {
    const left = { ...(await seedRevertInTenant(base)), revokerId: base.revokerId };
    const right = { ...(await seedRevertInTenant(base)), revokerId: base.revokerId };
    const clientActionId = randomUUID();
    const body = { reason: "Reanálise", reference: "OF-M0105B", client_action_id: clientActionId };
    const responses = await Promise.all([
      postJson(`/impound-processes/${left.processId}/release/revert`, token, body),
      postJson(`/impound-processes/${right.processId}/release/revert`, token, body),
    ]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const rejected = responses.find((response) => response.status === 409)!;
    assert.equal(rejected.json?.error?.reason, "revert_client_action_payload_mismatch", rejected.text);
    assert.equal(await admin.releaseAuthorityReversal.count({ where: { tenant_id: base.tenantId, client_action_id: clientActionId } }), 1);
    const rejectedSeed = responses[0].status === 409 ? left : right;
    assert.deepEqual(
      await admin.impoundRelease.findUniqueOrThrow({ where: { id: rejectedSeed.releaseId }, select: { status: true } }),
      { status: "AUTHORIZED" },
    );
  }
});

test("T-N1E o verificador de envelope rejeita chave extra e id vazado", () => {
  const forbiddenId = randomUUID();
  const reference = { error: {
    code: "RELEASE_CONFLICT",
    reason: "revert_client_action_payload_mismatch",
    message: "The client action was already used with different data.",
  } };
  assert.doesNotThrow(() => assertOnlyErrorEnvelope(reference, reference, [forbiddenId]));
  assert.throws(() => assertOnlyErrorEnvelope({ ...reference, release: { status: "AUTHORIZED" } }, reference, [forbiddenId]));
  assert.throws(() => assertOnlyErrorEnvelope({ error: { ...reference.error, message: forbiddenId } }, reference, [forbiddenId]));
});

test("T-07R3 ator distinto, T-07R4 tenant distinto e T-07R5 corrida convergem", async () => {
  const action = randomUUID();
  const left = await seedRevert();
  const otherActor = await seedRevertInTenant(left);
  const right = await seedRevert();
  const [leftView, otherActorView, rightView] = await Promise.all([
    releaseRepository.revertReleaseAtomic(revertInput(left, { clientActionId: action })),
    releaseRepository.revertReleaseAtomic(revertInput(otherActor, { clientActionId: action })),
    releaseRepository.revertReleaseAtomic(revertInput(right, { clientActionId: action })),
  ]);
  assert.notEqual(leftView.release.id, otherActorView.release.id);
  assert.notEqual(leftView.release.id, rightView.release.id);
  const race = await seedRevert();
  const raceRequest = revertInput(race, { clientActionId: randomUUID() });
  const [raceA, raceB] = await Promise.all([
    releaseRepository.revertReleaseAtomic(raceRequest),
    releaseRepository.revertReleaseAtomic(raceRequest),
  ]);
  assert.equal(raceA.release.id, raceB.release.id);
  assert.equal(await admin.releaseAuthorityReversal.count({ where: { tenant_id: race.tenantId } }), 1);
});

test("T-06/T-07E1/T-07E2 reentrada preserva dinheiro e replay é estrito", async () => {
  const seed = await seedOrigin("TRANSFERRED_OUT", new Date("2018-11-04T02:30:00.000Z"));
  await admin.processCharge.create({ data: {
    tenant_id: seed.tenantId, process_id: seed.processId, kind: "ADDITIONAL",
    quantity: "1", unit_amount: "27.50", total_amount: "27.50",
  } });
  const action = randomUUID();
  const originBefore = await admin.impoundProcess.findUniqueOrThrow({
    where: { id: seed.processId }, select: { status: true, frozen_at: true, entered_at: true },
  });
  const moneyBefore = await admin.processCharge.findMany({ where: { tenant_id: seed.tenantId }, orderBy: { id: "asc" } });
  const first = await repository.reenterProcessAtomic(input(seed, action));
  const replay = await repository.reenterProcessAtomic(input(seed, action));

  assert.equal(replay.reentry.id, first.reentry.id);
  assert.equal(replay.process.id, first.process.id);
  assert.equal(first.process.originProcessId, seed.processId);
  assert.equal(first.process.status, "IN_REMOVAL");
  assert.equal(first.process.vehicleChassis, seed.vehicleChassis);
  assert.equal(first.reentry.declaredEnteredAt.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(first.process.enteredAt, undefined);
  assert.deepEqual(
    await admin.impoundProcess.findUniqueOrThrow({
      where: { id: seed.processId }, select: { status: true, frozen_at: true, entered_at: true },
    }),
    originBefore,
  );
  assert.deepEqual(await admin.processCharge.findMany({ where: { tenant_id: seed.tenantId }, orderBy: { id: "asc" } }), moneyBefore);
  assert.equal(await admin.processCharge.count({ where: { tenant_id: seed.tenantId, process_id: first.process.id } }), 0);
  assert.equal(await admin.impoundReentry.count({ where: { tenant_id: seed.tenantId, origin_process_id: seed.processId } }), 1);
  assert.equal(await admin.custodyEvent.count({ where: { tenant_id: seed.tenantId, process_id: seed.processId, type: "REENTRY_LINKED" } }), 1);

  await assert.rejects(
    repository.reenterProcessAtomic(input(seed, action, "b".repeat(64))),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
      && (error as { reason?: string }).reason === "reentry_client_action_payload_mismatch",
  );
  await assert.rejects(
    repository.reenterProcessAtomic(input(seed, randomUUID(), "c".repeat(64))),
    (error: unknown) => (error as { reason?: string }).reason === "reentry_origin_already_reentered",
  );
});

test("T-06R reentrada após liberação comum usa released_at quando não existe ProcessExit", async () => {
  const releasedAt = new Date("2026-07-01T15:45:00.000Z");
  const seed = await seedOrigin("RELEASED", releasedAt, false);
  await admin.impoundRelease.create({ data: {
    tenant_id: seed.tenantId, process_id: seed.processId, kind: "STANDARD", status: "COMPLETED",
    recipient_name: "Destinatário M0105B", released_at: releasedAt, settled_total: "0.00",
  } });
  const result = await repository.reenterProcessAtomic(input(seed));
  assert.equal(result.reentry.originExitAt.toISOString(), releasedAt.toISOString());
  assert.equal(result.reentry.declaredEnteredAt.toISOString(), "2026-07-02T03:00:00.000Z");
});

test("T-06DB falha depois do ato inicial reverte ato, processo novo e eventos", async () => {
  const seed = await seedOrigin();
  const before = {
    reentries: await admin.impoundReentry.count({ where: { tenant_id: seed.tenantId } }),
    processes: await admin.impoundProcess.count({ where: { tenant_id: seed.tenantId } }),
    events: await admin.custodyEvent.count({ where: { tenant_id: seed.tenantId } }),
  };
  setImpoundReentryFailpointForTests((phase) => {
    if (phase === "after_first_write") throw new Error("m0105b_after_first_write");
  });
  await assert.rejects(repository.reenterProcessAtomic(input(seed)), /m0105b_after_first_write/);
  setImpoundReentryFailpointForTests(undefined);
  assert.deepEqual({
    reentries: await admin.impoundReentry.count({ where: { tenant_id: seed.tenantId } }),
    processes: await admin.impoundProcess.count({ where: { tenant_id: seed.tenantId } }),
    events: await admin.custodyEvent.count({ where: { tenant_id: seed.tenantId } }),
  }, before);
});

test("T-06C/T-07E5/T-07E6 corrida converge e origem inválida ou com filha é recusada", async () => {
  const raceSeed = await seedOrigin();
  const action = randomUUID();
  const [left, right] = await Promise.all([
    repository.reenterProcessAtomic(input(raceSeed, action)),
    repository.reenterProcessAtomic(input(raceSeed, action)),
  ]);
  assert.equal(left.reentry.id, right.reentry.id);
  assert.equal(await admin.impoundReentry.count({ where: { tenant_id: raceSeed.tenantId } }), 1);

  for (const status of ["ACTIVE_CUSTODY", "CANCELLED", "AUCTION_CLOSED", "CLOSED"]) {
    const openSeed = await seedOrigin(status, new Date(), false);
    const before = await admin.impoundProcess.count({ where: { tenant_id: openSeed.tenantId } });
    await assert.rejects(
      repository.reenterProcessAtomic(input(openSeed)),
      (error: unknown) => (error as { reason?: string }).reason === "reentry_origin_not_exited",
    );
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: openSeed.tenantId } }), before);
    assert.equal(await admin.impoundReentry.count({ where: { tenant_id: openSeed.tenantId } }), 0);
  }

  const childSeed = await seedOrigin();
  await admin.impoundProcess.create({ data: {
    tenant_id: childSeed.tenantId, yard_id: childSeed.yardId, profile_id: childSeed.profileId,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
    regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "CALENDAR",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], status: "IN_REMOVAL",
    origin_authority: "Autoridade M0105B", vehicle_plate: "CHD1234", vehicle_unidentified: false,
    origin_process_id: childSeed.processId,
  } });
  await assert.rejects(
    repository.reenterProcessAtomic(input(childSeed)),
    (error: unknown) => (error as { reason?: string }).reason === "reentry_origin_already_reentered",
  );
});

test("T-07E3 ator distinto e T-07E4 tenant distinto aceitam o mesmo client_action_id", async () => {
  const action = randomUUID();
  const first = await seedOrigin();
  const secondActor = await admin.user.create({ data: {
    tenant_id: first.tenantId, name: "Segundo ator M0105B", email: `${randomUUID()}@example.invalid`,
  } });
  const secondProcess = await admin.impoundProcess.create({ data: {
    tenant_id: first.tenantId, yard_id: first.yardId, profile_id: first.profileId,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
    regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "CALENDAR",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], status: "TRANSFERRED_OUT",
    origin_authority: "Autoridade M0105B", vehicle_plate: "ATR1234", vehicle_unidentified: false,
  } });
  await admin.processExit.create({ data: {
    tenant_id: first.tenantId, process_id: secondProcess.id, kind: "OTHER_DESTINATION",
    destination_type: "OTHER", destination_label: "Outro destino", exit_at: first.exitAt,
    recorded_at: first.exitAt, created_by: secondActor.id,
  } });
  const firstActorResult = await repository.reenterProcessAtomic(input(first, action));
  const otherActorResult = await repository.reenterProcessAtomic({
    ...input(first, action), originProcessId: secondProcess.id, actorId: secondActor.id,
  });
  assert.equal(otherActorResult.reentry.actorId, secondActor.id);
  assert.notEqual(otherActorResult.reentry.id, firstActorResult.reentry.id);

  const otherTenant = await seedOrigin();
  const otherTenantResult = await repository.reenterProcessAtomic(input(otherTenant, action));
  assert.equal(otherTenantResult.reentry.clientActionId, action);
  assert.notEqual(otherTenantResult.reentry.tenantId, otherActorResult.reentry.tenantId);
});

test("T-08 três organizações: autoridade coincidente não amplia o pátio, outra organização recebe 404 uniforme e nada se escreve", async () => {
  const releaseA2 = await seedRevert();
  const branchA2 = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, releaseA2.tenantId);
  const yardA2 = await admin.yard.create({ data: {
    tenant_id: releaseA2.tenantId, branch_id: branchA2, name: `Pátio A2 ${randomUUID()}`, address: "Endereço A2", timezone: "America/Sao_Paulo",
  } });
  await admin.impoundProcess.update({ where: { id: releaseA2.processId }, data: { yard_id: yardA2.id } });
  const originA1 = await seedExitedInTenant(releaseA2, releaseA2.yardId);
  const originA2 = await seedExitedInTenant(releaseA2, yardA2.id);
  const userYA = await admin.user.create({ data: {
    tenant_id: releaseA2.tenantId, name: "YA", email: `ya-${randomUUID()}@example.invalid`,
  } });
  const userY = await admin.user.create({ data: {
    tenant_id: releaseA2.tenantId, name: "Y", email: `y-${randomUUID()}@example.invalid`,
  } });
  const tokenYA = await seedActorRole(
    releaseA2.tenantId, userYA.id, "manager", ACTOR_ROLE_PERMISSIONS.manager,
    [{ type: "YARD", yardId: releaseA2.yardId }, { type: "AUTHORITY", profileId: releaseA2.profileId }],
  );
  const tokenY = await seedActorRole(
    releaseA2.tenantId, userY.id, "operator", ACTOR_ROLE_PERMISSIONS.operator,
    [{ type: "YARD", yardId: releaseA2.yardId }], true,
  );

  const orgB = await seedOrigin();
  const userB = await admin.user.create({ data: {
    tenant_id: orgB.tenantId, name: "B", email: `b-${randomUUID()}@example.invalid`,
  } });
  const tokenB = await seedActorRole(
    orgB.tenantId, userB.id, "manager", ACTOR_ROLE_PERMISSIONS.manager, [{ type: "ORGANIZATION" }], true,
  );
  const orgC = await seedOrigin();
  const action = randomUUID();
  await repository.reenterProcessAtomic(input(orgC, action));

  const orgD = await seedOrigin();
  await admin.tenant.update({ where: { id: orgD.tenantId }, data: { modules: [] } });
  const userD = await admin.user.create({ data: {
    tenant_id: orgD.tenantId, name: "D", email: `d-${randomUUID()}@example.invalid`,
  } });
  const tokenD = await seedActorRole(
    orgD.tenantId, userD.id, "manager", ACTOR_ROLE_PERMISSIONS.manager, [{ type: "ORGANIZATION" }],
  );

  const before = await Promise.all([tenantSnapshot(releaseA2.tenantId), tenantSnapshot(orgB.tenantId), tenantSnapshot(orgC.tenantId)]);
  const unknown = await postJson(`/impound-processes/${randomUUID()}/reentry`, tokenYA, {
    reason: "NEW_REMOVAL", client_action_id: randomUUID(),
  });
  const unknownRelease = await postJson(`/impound-processes/${randomUUID()}/release/revert`, tokenY, {
    reason: "Reanálise", reference: "OF-M0105B", client_action_id: randomUUID(),
  });
  const negatives = await Promise.all([
    postJson(`/impound-processes/${originA2.processId}/reentry`, tokenYA, {
      reason: "NEW_REMOVAL", client_action_id: randomUUID(), tenant_id: releaseA2.tenantId, yard_id: releaseA2.yardId,
    }),
    postJson(`/impound-processes/${originA2.processId}/reentry`, tokenB, {
      reason: "NEW_REMOVAL", client_action_id: randomUUID(), tenant_id: releaseA2.tenantId, yard_id: yardA2.id,
    }),
    postJson(`/impound-processes/${releaseA2.processId}/release/revert`, tokenB, {
      reason: "Reanálise", reference: "OF-M0105B", client_action_id: randomUUID(), tenant_id: releaseA2.tenantId,
    }),
    postJson(`/impound-processes/${releaseA2.processId}/release/revert`, tokenY, {
      reason: "Reanálise", reference: "OF-M0105B", client_action_id: randomUUID(),
    }),
  ]);
  for (const [index, response] of negatives.entries()) {
    assert.equal(response.status, 404, response.text);
    assert.equal(response.json?.error?.reason, (index < 2 ? unknown : unknownRelease).json?.error?.reason);
  }
  assert.deepEqual(
    await Promise.all([tenantSnapshot(releaseA2.tenantId), tenantSnapshot(orgB.tenantId), tenantSnapshot(orgC.tenantId)]),
    before,
  );
  const noModule = await postJson(`/impound-processes/${orgD.processId}/reentry`, tokenD, {
    reason: "NEW_REMOVAL", client_action_id: randomUUID(),
  });
  assert.equal(noModule.status, 403, noModule.text);
  assert.equal(noModule.json?.error?.reason, "module_not_enabled");
  const positive = await postJson(`/impound-processes/${originA1.processId}/reentry`, tokenYA, {
    reason: "NEW_REMOVAL", client_action_id: action,
  });
  assert.equal(positive.status, 201, positive.text);
  assert.equal(await admin.impoundReentry.count({ where: { tenant_id: orgC.tenantId, client_action_id: action } }), 1);
});

test("T-11R0 · CA-N2 · organização A tem quatro papéis canônicos distintos com as permissões exatas de cada ator", async () => {
  const origin = await seedOrigin();
  const users = await Promise.all(Object.keys(ACTOR_ROLE_PERMISSIONS).map((key) => admin.user.create({ data: {
    tenant_id: origin.tenantId, name: `Ator ${key}`, email: `${key}-${randomUUID()}@example.invalid`,
  } })));
  for (const [index, key] of (Object.keys(ACTOR_ROLE_PERMISSIONS) as Array<keyof typeof ACTOR_ROLE_PERMISSIONS>).entries()) {
    await seedActorRole(origin.tenantId, users[index].id, key, ACTOR_ROLE_PERMISSIONS[key], [{ type: "ORGANIZATION" }]);
  }
  const rows = await admin.$queryRaw<Array<{ key: string; permissions: string[] }>>`
    SELECT r.key, COALESCE(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), ARRAY[]::text[]) AS permissions
    FROM roles r
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE r.tenant_id = ${origin.tenantId}::uuid
    GROUP BY r.key ORDER BY r.key
  `;
  assert.deepEqual(rows.map((row) => row.key), ["auditor", "inventory", "manager", "operator"]);
  for (const row of rows) {
    assert.deepEqual(row.permissions, [...expectedActorRolePermissions(row.key as keyof typeof ACTOR_ROLE_PERMISSIONS)].sort());
  }
});

test("T-11R rota real recusa cada permissão isolada e aceita somente create E transition", async () => {
  const origin = await seedOrigin();
  const actors = await Promise.all((Object.keys(ACTOR_ROLE_PERMISSIONS) as Array<keyof typeof ACTOR_ROLE_PERMISSIONS>).map(async (key) => {
    const user = await admin.user.create({ data: {
      tenant_id: origin.tenantId, name: `Ator ${key}`, email: `${key}-${randomUUID()}@example.invalid`,
    } });
    return { key, user, token: await seedActorRole(
      origin.tenantId, user.id, key, ACTOR_ROLE_PERMISSIONS[key], [{ type: "ORGANIZATION" }], key === "auditor",
    ) };
  }));
  const before = await admin.impoundReentry.count({ where: { tenant_id: origin.tenantId } });
  for (const key of ["operator", "inventory", "auditor"] as const) {
    const current = actors.find((actor) => actor.key === key)!;
    const response = await postJson(`/impound-processes/${origin.processId}/reentry`, current.token, {
      reason: "NEW_REMOVAL", client_action_id: randomUUID(),
    });
    assert.equal(response.status, 403, `${key}: ${response.text}`);
    assert.equal(response.json?.error?.reason, "permission_required");
  }
  assert.equal(await admin.impoundReentry.count({ where: { tenant_id: origin.tenantId } }), before);
  const allowed = actors.find((actor) => actor.key === "manager")!;
  const response = await postJson(`/impound-processes/${origin.processId}/reentry`, allowed.token, {
    reason: "NEW_REMOVAL", client_action_id: randomUUID(),
  });
  assert.equal(response.status, 201, response.text);
  assert.equal(await admin.impoundReentry.count({ where: { tenant_id: origin.tenantId } }), before + 1);
});

test("T-B-DB01/06: sessão persistida aplica impound:create e recorte de pátio na pré-entrada", async () => {
  const seed = await seedOrigin();
  const yardB = await admin.yard.create({ data: {
    tenant_id: seed.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, seed.tenantId), name: "Outro pátio", address: "Endereço sintético", timezone: "America/Sao_Paulo",
  } });
  const manager = await admin.user.create({ data: {
    tenant_id: seed.tenantId, name: "Gestor sintético", email: `${randomUUID()}@example.invalid`,
  } });
  const auditor = await admin.user.create({ data: {
    tenant_id: seed.tenantId, name: "Consulta sintética", email: `${randomUUID()}@example.invalid`,
  } });
  const scope = [{ type: "YARD" as const, yardId: seed.yardId }, { type: "AUTHORITY" as const, profileId: seed.profileId }];
  const allowed = await seedActorRole(seed.tenantId, manager.id, "manager", ["impound:create", "impound:read"], scope);
  const denied = await seedActorRole(seed.tenantId, auditor.id, "auditor", ["impound:read"], scope);
  const body = {
    entry_mode: "simple_preentry", owner_name: "Pessoa Teste", profile_id: seed.profileId, yard_id: seed.yardId,
    origin_authority: "Autoridade sintética", vehicle_unidentified: false, vehicle_plate: "ABC1D23",
    vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "123",
    vehicle_type_id: await seedVehicleType(admin, seed.tenantId),
  };
  const before = await admin.impoundProcess.count({ where: { tenant_id: seed.tenantId } });
  const unauthorized = await postJson("/impound-processes", denied, body);
  assert.equal(unauthorized.status, 403, unauthorized.text);
  const outOfScope = await postJson("/impound-processes", allowed, { ...body, yard_id: yardB.id });
  assert.equal(outOfScope.status, 404, outOfScope.text);
  assert.equal(outOfScope.json?.error?.reason, "not_found");
  assert.equal(await admin.impoundProcess.count({ where: { tenant_id: seed.tenantId } }), before);
  const created = await postJson("/impound-processes", allowed, body);
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.data.preentrySource, "RECEPTION_WEB");
  assert.equal(await admin.impoundProcess.count({ where: { tenant_id: seed.tenantId } }), before + 1);
});
