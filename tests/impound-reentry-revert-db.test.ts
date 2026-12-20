import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  RlsPrismaImpoundRepository,
  setImpoundReentryFailpointForTests,
} from "../src/modules/impound/impound-prisma.repository.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import type { ImpoundActorContext, ImpoundProcess, ReenterProcessInput } from "../src/modules/impound/impound.types.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { ReleaseService } from "../src/modules/release/release.service.js";
import type { RevertReleaseInput } from "../src/modules/release/release.types.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M01-05b exige DATABASE_URL no PostgreSQL próprio da tarefa.");
const admin = createPrismaClient(connectionString);
let runtimeRole: EphemeralRole;
let repository: RlsPrismaImpoundRepository;
let releaseRepository: RlsPrismaReleaseRepository;

before(async () => {
  runtimeRole = await createEphemeralRole(admin, connectionString);
  repository = new RlsPrismaImpoundRepository(runtimeRole.client);
  releaseRepository = new RlsPrismaReleaseRepository(runtimeRole.client);
  const [posture] = await runtimeRole.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
});

after(async () => {
  setImpoundReentryFailpointForTests(undefined);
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
  const tenant = await admin.tenant.create({ data: { name: `M0105B ${suffix}`, slug: `m0105b-${suffix}` } });
  const actor = await admin.user.create({ data: {
    tenant_id: tenant.id, name: "Operador M0105B", email: `${suffix}@example.invalid`,
  } });
  const profile = await admin.jurisdictionProfile.create({ data: {
    tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT",
  } });
  const yard = await admin.yard.create({ data: {
    tenant_id: tenant.id, name: `Pátio ${suffix}`, address: "Endereço de teste",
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
  const credential = await admin.authorityCredential.create({ data: {
    tenant_id: seed.tenantId, authority_name: "Autoridade M0105B",
    username: `m0105b-${randomUUID()}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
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
  const credential = await admin.authorityCredential.create({ data: {
    tenant_id: base.tenantId, authority_name: "Autoridade M0105B",
    username: `m0105b-${randomUUID()}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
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

function revertInput(seed: RevertSeed, overrides: Partial<RevertReleaseInput> = {}): RevertReleaseInput {
  return {
    tenantId: seed.tenantId, processId: seed.processId, releaseId: seed.releaseId,
    expectedFrom: "RELEASE_IN_PROGRESS", reason: "Reanálise", reference: "OF-M0105B",
    actorUserId: seed.revokerId, clientActionId: randomUUID(), requestHash: "d".repeat(64),
    occurredAt: new Date("2026-06-11T12:00:00.000Z"), ...overrides,
  };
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

test("T-08 autoridade coincidente não amplia o escopo YARD e campos forjados do corpo são ignorados", async () => {
  const memory = new InMemoryImpoundRepository();
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const allowedYardId = randomUUID();
  const otherYardId = randomUUID();
  const profileId = randomUUID();
  const origin: ImpoundProcess = {
    id: randomUUID(), tenantId, yardId: otherYardId, profileId, status: "TRANSFERRED_OUT",
    vehicleUnidentified: false, originAuthority: "Autoridade compartilhada", custodySeqHead: 0,
    createdAt: new Date(), updatedAt: new Date(),
  };
  memory.seedProcessForTests(origin);
  let writes = 0;
  memory.reenterProcessAtomic = async () => {
    writes += 1;
    throw new Error("escrita_não_deveria_ser_alcançada");
  };
  const service = new ImpoundService(memory, undefined, {
    async listByUserForTenant() {
      return [
        { scope_type: "YARD", yard_id: allowedYardId },
        { scope_type: "AUTHORITY", jurisdiction_profile_id: profileId },
      ];
    },
  });
  const actor: ImpoundActorContext = {
    tenantId, userId: actorId, roles: ["manager"], permissions: ["impound:create", "impound:transition"],
  };
  await assert.rejects(
    service.reenterProcess(actor, origin.id, {
      reason: "NEW_REMOVAL", client_action_id: randomUUID(), yard_id: allowedYardId, tenant_id: tenantId,
    }),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404
      && (error as { reason?: string }).reason === "not_found",
  );
  assert.equal(writes, 0);
});

test("T-11R rota real recusa cada permissão isolada e aceita somente create E transition", async () => {
  const memory = new InMemoryImpoundRepository();
  const tenantId = randomUUID();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, yardId: randomUUID(), profileId: randomUUID(), status: "TRANSFERRED_OUT",
    vehicleUnidentified: false, originAuthority: "Autoridade M0105B", custodySeqHead: 0,
    createdAt: new Date(), updatedAt: new Date(),
  };
  memory.seedProcessForTests(process);
  let writes = 0;
  memory.reenterProcessAtomic = async (entry) => {
    writes += 1;
    const newProcess = { ...process, id: randomUUID(), status: "IN_REMOVAL" as const, originProcessId: process.id };
    return {
      process: newProcess,
      reentry: {
        id: randomUUID(), tenantId, originProcessId: process.id, newProcessId: newProcess.id,
        actorId: entry.actorId, clientActionId: entry.clientActionId, requestHash: entry.requestHash,
        reason: entry.reason, originExitAt: new Date(), declaredEnteredAt: new Date(), occurredAt: entry.occurredAt,
      },
    };
  };
  const service = new ImpoundService(memory);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createImpoundRouter(async () => service));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (permissions: string) => fetch(`${baseUrl}/api/v1/impound-processes/${process.id}/reentry`, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenantId,
        "x-user-id": randomUUID(), "x-role": "manager", "x-permissions": permissions,
      },
      body: JSON.stringify({ reason: "NEW_REMOVAL", client_action_id: randomUUID() }),
    });
    assert.equal((await post("impound:transition")).status, 403);
    assert.equal((await post("impound:create")).status, 403);
    assert.equal(writes, 0);
    assert.equal((await post("impound:create,impound:transition")).status, 201);
    assert.equal(writes, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
