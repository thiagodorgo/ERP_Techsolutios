import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { decideLegacyBilledPeriod } from "../src/modules/release/release-legacy-billed-period.js";
import { InMemoryReleaseRepository } from "../src/modules/release/release.repository.js";
import { ReleaseService } from "../src/modules/release/release.service.js";

test("decideLegacyBilledPeriod falha fechada", () => {
  const checkedAt = new Date("2026-12-21T00:00:00.000Z");
  const base = { checkedAt, legacyBilledThrough: new Date("2026-11-30T00:00:00.000Z"), otherCharges: "none" };
  assert.deepEqual(decideLegacyBilledPeriod({ legacyMapped: false, promotedFromArchive: false, latest: null }), {
    applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null,
  });
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest: null }).status, "pending");
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: false, promotedFromArchive: true, latest: null }).status, "pending");
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: false, promotedFromArchive: true, latest: { ...base, status: "confirmed" } }).status, "confirmed");
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest: { ...base, status: "divergent" } }).status, "divergent");
  assert.equal(decideLegacyBilledPeriod({ legacyMapped: true, promotedFromArchive: false, latest: { ...base, status: "unknown" } }).status, "pending");
});

function repository() {
  const processId = randomUUID();
  const tenantId = randomUUID();
  const process = {
    id: processId,
    tenantId,
    status: "ACTIVE_CUSTODY",
    profileId: randomUUID(),
    yardId: randomUUID(),
    enteredAt: new Date("2026-12-01T00:00:00.000Z"),
    frozenAt: undefined,
  };
  const impound = {
    findProcessById: async () => process as never,
    applyTransition: async () => process as never,
  };
  const repo = new InMemoryReleaseRepository(impound, {
    listSpotsByYard: async () => [],
    vacate: async () => undefined,
  });
  return { repo, processId, tenantId, process, impound };
}

const organizationReaders = {
  accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
} as never;

test("leitura da conferencia respeita recorte e permissao", async () => {
  const { repo, processId, tenantId, process, impound } = repository();
  const readers = {
    accessScopes: { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] },
  } as never;
  const service = new ReleaseService(repo, impound, async () => undefined, async () => ({ posted: 0, skipped: 0, errors: 0 }), undefined, readers, undefined, async () => ({
    applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null,
  }));
  await assert.rejects(service.getLegacyBilledPeriod({ tenantId, userId: randomUUID() }, processId), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 404 &&
    (error as { reason?: string }).reason === "process_not_found");
  assert.ok(process.yardId);
});

test("start recusa processo work nao conferido sem escrever no livro", async () => {
  const { repo, processId, tenantId, impound } = repository();
  let closes = 0;
  const service = new ReleaseService(repo, impound, async () => undefined, async () => {
    closes += 1;
    return { posted: 0, skipped: 0, errors: 0 };
  }, undefined, organizationReaders, undefined, async () => ({
    applies: true, status: "pending", checkedAt: null, legacyBilledThrough: null,
  }));
  await assert.rejects(service.start({ tenantId, userId: randomUUID() }, processId, {}), (error: unknown) =>
    (error as { reason?: string }).reason === "legacy_billed_period_unconfirmed");
  assert.equal(closes, 0);
  assert.equal(await repo.hasActiveRelease(tenantId, processId), false);
});

test("consume recusa processo work nao conferido e porta ausente da 503", async () => {
  const { repo, processId, tenantId, impound } = repository();
  const unavailable = new ReleaseService(repo, impound, async () => undefined, async () => ({ posted: 0, skipped: 0, errors: 0 }), undefined, organizationReaders, undefined, null);
  await assert.rejects(unavailable.getLegacyBilledPeriod({ tenantId, userId: randomUUID() }, processId), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 503 &&
    (error as { reason?: string }).reason === "legacy_billed_period_unavailable");
});

test("falha da porta de conferencia retorna indisponibilidade 503", async () => {
  const { repo, processId, tenantId, impound } = repository();
  const calls: Array<[string, string]> = [];
  const service = new ReleaseService(repo, impound, async () => undefined, async () => ({ posted: 0, skipped: 0, errors: 0 }), undefined, organizationReaders, undefined, async (receivedTenantId, receivedProcessId) => {
    calls.push([receivedTenantId, receivedProcessId]);
    throw new Error("falha na conferencia");
  });
  await assert.rejects(service.getLegacyBilledPeriod({ tenantId, userId: randomUUID() }, processId), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 503 &&
    (error as { reason?: string }).reason === "legacy_billed_period_unavailable");
  assert.deepEqual(calls, [[tenantId, processId]]);
});

test("start recusa quando a conferencia vira divergente depois da checagem antecipada", async () => {
  const { repo, processId, tenantId } = repository();
  repo.setLegacyBilledPeriodForTests(tenantId, processId, {
    legacyMapped: true,
    latest: { status: "divergent", checkedAt: new Date(), legacyBilledThrough: null },
  });
  await assert.rejects(repo.startReleaseAtomic({
    tenantId,
    processId,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    occurredAt: new Date(),
    chargeBasis: { expectedDailyCount: 0, enteredAt: new Date(), frozenAt: new Date() },
  }), (error: unknown) => (error as { reason?: string }).reason === "legacy_billed_period_unconfirmed");
  assert.equal(await repo.hasActiveRelease(tenantId, processId), false);
});

test("consume recusa quando a conferencia vira divergente depois da checagem antecipada", async () => {
  const { repo, processId, tenantId } = repository();
  repo.setLegacyBilledPeriodForTests(tenantId, processId, { legacyMapped: false });
  const started = await repo.startReleaseAtomic({
    tenantId,
    processId,
    expectedFrom: "ACTIVE_CUSTODY",
    kind: "STANDARD",
    requirements: [],
    recipientName: "Recebedor",
    occurredAt: new Date(),
    chargeBasis: { expectedDailyCount: 0, enteredAt: new Date(), frozenAt: new Date() },
  });
  repo.setLegacyBilledPeriodForTests(tenantId, processId, {
    legacyMapped: true,
    latest: { status: "divergent", checkedAt: new Date(), legacyBilledThrough: null },
  });
  await assert.rejects(repo.consumeReleaseAtomic({
    tenantId,
    processId,
    releaseId: started.release.id,
    expectedFrom: "RELEASE_IN_PROGRESS",
    settledTotal: "0.00",
    overAccruedDailyIds: [],
    eventPayload: {},
    occurredAt: new Date(),
    chargeBasis: { expectedDailyCount: 0, enteredAt: new Date(), frozenAt: new Date() },
  }), (error: unknown) => (error as { reason?: string }).reason === "legacy_billed_period_unconfirmed");
});

test("B05-D02: exceção visual é decidida pelo mesmo critério do servidor para pagamento integral no antigo", async () => {
  const { repo, processId, tenantId, process, impound } = repository();
  await repo.startReleaseAtomic({ tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: new Date(), chargeBasis: { expectedDailyCount: 0, enteredAt: process.enteredAt, frozenAt: null } });
  process.status = "RELEASE_IN_PROGRESS";
  let expectedDailyCount = 0;
  let otherCharges = "none";
  let applies = true;
  let legacyBilledThrough: Date | null = new Date("2026-12-30T00:00:00Z");
  const service = new ReleaseService(repo, impound, async () => ({ nAccrueAtFreeze: expectedDailyCount }) as never, async () => ({ posted: 0, skipped: 0, errors: 0 }), undefined, organizationReaders, undefined, async () => ({
    applies, status: "confirmed", checkedAt: new Date(), legacyBilledThrough, otherCharges,
  }));
  const who = { tenantId, userId: randomUUID(), permissions: ["charging:read"] };
  const { toReleaseViewDto } = await import("../src/modules/release/release.dto.js");
  const paid = await service.get(who, processId);
  assert.equal(paid.legacyPaidInFull, true);
  assert.equal(toReleaseViewDto(paid, false, true).data.legacyPaidInFull, true);
  assert.equal("legacyPaidInFull" in toReleaseViewDto(paid, false, false).data, false);
  assert.equal((await service.get({ ...who, permissions: [] }, processId)).legacyPaidInFull, undefined);
  expectedDailyCount = 1;
  assert.equal((await service.get(who, processId)).legacyPaidInFull, false, "diária ainda devida não atende");
  expectedDailyCount = 0;
  otherCharges = "posted";
  assert.notEqual((await service.get(who, processId)).legacyPaidInFull, true, "outras cobranças não atendem");
  otherCharges = "none";
  legacyBilledThrough = null;
  assert.notEqual((await service.get(who, processId)).legacyPaidInFull, true, "nada cobrado no antigo não atende");
  legacyBilledThrough = new Date("2026-12-30T00:00:00Z");
  applies = false;
  assert.notEqual((await service.get(who, processId)).legacyPaidInFull, true, "entrada nova não atende à exceção");
});
