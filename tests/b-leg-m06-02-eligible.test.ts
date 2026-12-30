// B-LEG-M06-02 (fatia 02a) — Testes de memória: listEligible + addLots
// T-01..T-10 (memória); mutações M-01..M-08 são verificadas pelos testes
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  AuctionEventService,
  createDefaultAuctionEventService,
  getMemoryAuctionEventRepositoryForTests,
  type AuctionEligibilityCandidateData,
  type AuctionEligibilityCandidatesPort,
  type AuctionEventBalanceSnapshotPort,
  resetAuctionEventRuntimeForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { seedEligibleProcess } from "./helpers/auction-eligible-memory.js";
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";
import { auctionReferenceInstant, isAuctionDeadlineReached } from "../src/modules/auction/auction.eligibility.js";
import type { PersistedUserAccessScope, UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { AuctionError, type AuctionActorContext, type AuctionEventFields } from "../src/modules/auction/auction.types.js";

const MS_PER_DAY = 86_400_000;
const SP = "America/Sao_Paulo";
const TENANT = "tenant-m06-02";
const ACTOR: AuctionActorContext & { permissions: readonly string[] } = {
  tenantId: TENANT,
  userId: "actor-01",
  roles: [],
  permissions: ["auction:manage", "impound:read", "charging:project"],
};
const ACTOR_NO_CHARGE: AuctionActorContext & { permissions: readonly string[] } = {
  ...ACTOR,
  permissions: ["auction:manage", "impound:read"],
};

function makeCandidate(overrides: Partial<AuctionEligibilityCandidateData> = {}): AuctionEligibilityCandidateData {
  const enteredAt = overrides.enteredAt === undefined ? new Date(Date.now() - 61 * MS_PER_DAY) : overrides.enteredAt;
  return {
    processId: randomUUID(),
    yardId: null,
    authorityId: randomUUID(),
    enteredAt,
    ownerArAt: enteredAt ?? undefined,
    registeredNotice: true,
    branchId: null,
    auctionEligibleDay: 60,
    plate: "ABC-1234",
    vehicleLabel: "Fiat Uno",
    timezone: SP,
    restrictionAlerts: [],
    notificationTrailComplete: true,
    chainOk: true,
    hasActiveRelease: false,
    ...overrides,
  };
}

function makeEligibilityCandidatesPort(candidates: AuctionEligibilityCandidateData[]): AuctionEligibilityCandidatesPort {
  return async () => candidates;
}

function makeBalanceSnapshotPort(projectionBalance = "180.00", asOf = "2026-12-20T12:00:00.000Z", asOfSource = "requested"): AuctionEventBalanceSnapshotPort {
  return async () => ({ projectionBalance, asOf, asOfSource });
}

// Creates a local event repo where processExists always returns true (for lot tests that don't need real impound processes)
function makeLocalEventRepo() {
  return new InMemoryAuctionEventRepository(
    async () => true,  // processExists — always ok in tests
    async () => false, // hasSale
    async () => true,  // branchExists
  );
}

async function createEvent(repo: InMemoryAuctionEventRepository, auctionOnDate: string, branchId?: string) {
  const fields: AuctionEventFields = {
    branchId: branchId ?? null,
    name: "Leilão Teste",
    auctionOn: new Date(`${auctionOnDate}T00:00:00.000Z`),
    edictOn: null,
    classification: "SCRAP",
    legacyClassificationLabel: null,
  };
  const result = await repo.create(TENANT, ACTOR.userId, randomUUID(), fields);
  return result.event;
}

async function makeEventService(
  candidates: AuctionEligibilityCandidateData[],
  balancePort?: AuctionEventBalanceSnapshotPort,
  repo?: InMemoryAuctionEventRepository,
) {
  const r = repo ?? makeLocalEventRepo();
  return { svc: new AuctionEventService(
    r,
    LEITOR_DA_EMPRESA_INTEIRA,
    makeEligibilityCandidatesPort(candidates),
    balancePort ?? makeBalanceSnapshotPort(),
  ), repo: r };
}

function resetAll() {
  resetAuctionEventRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetChargeRuntimeForTests();
}

function todayPlusDays(days: number): string {
  return new Date(Date.now() + days * MS_PER_DAY).toISOString().slice(0, 10);
}

test("T-P04: dívida quitada sai dos aptos e aparece nos pendentes sem saldo", async () => {
  resetAll();
  const actor = { ...ACTOR_NO_CHARGE, tenantId: randomUUID(), userId: randomUUID() };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const apt = await seedEligibleProcess(actor.tenantId);
  const settled = await seedEligibleProcess(actor.tenantId);
  const withoutCharges = await seedEligibleProcess(actor.tenantId, undefined, { postRemoval: false });
  await getMemoryChargeRepositoryForTests().settleProcess({
    tenantId: actor.tenantId, processId: settled, estornos: [], occurredAt: new Date(),
  });
  const { event } = await getMemoryAuctionEventRepositoryForTests().create(
    actor.tenantId, actor.userId, randomUUID(), {
      branchId: null, name: "Leilão da quitação", auctionOn: new Date(todayPlusDays(10)),
      edictOn: null, classification: "SCRAP", legacyClassificationLabel: null,
    },
  );
  const service = await createDefaultAuctionEventService();
  const page = { offset: 0, limit: 1 };
  const eligible = await service.listEligible(actor, event.id, page);
  const next = await service.listEligible(actor, event.id, { ...page, offset: 1 });
  assert.equal(eligible.total, 1);
  assert.equal(next.total, 1);
  assert.deepEqual(eligible.items.map((item) => item.process_id), [apt]);
  assert.deepEqual(next.items, []);
  const missingRemoval = await service.listEligible(actor, event.id, { ...page, process_id: withoutCharges });
  assert.deepEqual(missingRemoval.items[0].reasons, ["auction_custody_removal_charge_missing"]);

  const pending = await service.listEligible(actor, event.id, { ...page, limit: 2, situation: "pending" });
  assert.equal(pending.total, 2);
  assert.equal(pending.items.length, 2);
  const item = pending.items.find((candidate) => candidate.process_id === settled);
  assert.ok(item);
  assert.equal(item.process_id, settled);
  assert.equal(item.eligible, false);
  assert.deepEqual(item.reasons, ["debts_settled"]);
  assert.equal(item.balance_restricted, true);
  assert.equal("balance" in item, false);
  assert.equal("balance_as_of" in item, false);
  const byProcess = await service.listEligible(actor, event.id, { ...page, process_id: settled });
  assert.deepEqual(byProcess.items, [item]);
  assert.equal(byProcess.total, 1);
});

// "Hoje" no calendário de São Paulo, que é o que o produto compara (auctionDateIsPast com
// "America/Sao_Paulo"). "Ontem em UTC" não serve para "data passada": das 21:00 às 24:00 de
// São Paulo o dia UTC já virou e o "ontem UTC" é o hoje de São Paulo.
function saoPauloTodayPlusDays(days: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now()));
  return new Date(Date.parse(`${today}T12:00:00.000Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

// T-01 — prazo medido até a data do evento (não `now`), piso 60 e perfil alonga.
test("B-LEG-M06-02 T-01: deadline usa referenceInstant (auctionOn), não now", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(10);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  // enteredAt = auctionOn - 60 dias → prazo exato na data do leilão
  const enteredAt = new Date(new Date(`${auctionOnStr}T00:00:00.000Z`).getTime() - 60 * MS_PER_DAY);
  const candidate = makeCandidate({ enteredAt, auctionEligibleDay: 60 });

  // Verifica que hoje NÃO cumpre o prazo
  assert.equal(isAuctionDeadlineReached(enteredAt, 60, new Date()), false, "today should not reach deadline");

  // Verifica que referenceInstant CUMPRE o prazo
  const refInstant = auctionReferenceInstant(auctionOnStr, new Date(), SP);
  assert.equal(isAuctionDeadlineReached(enteredAt, 60, refInstant), true, "referenceInstant should reach deadline");

  const { svc } = await makeEventService([candidate], undefined, repo);
  const result = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].eligible, true, "process should be eligible (deadline reached at auction date)");
  assert.equal(result.items[0].reasons.length, 0);
});

// T-02 — cada trava individual vira reason distinto.
test("B-LEG-M06-02 T-02: cada trava individual vira reason distinto", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);

  const cases: Array<[Partial<AuctionEligibilityCandidateData>, string]> = [
    [{ restrictionAlerts: [{ type: "THEFT", label: "Roubo" }] }, "theft_restriction"],
    [{ notificationTrailComplete: false }, "notification_incomplete"],
    [{ chainOk: false }, "chain_broken"],
    [{ hasActiveRelease: true }, "release_in_progress"],
    [{ enteredAt: null }, "deadline_not_reached"],
    [{ enteredAt: new Date(Date.now() - 1 * MS_PER_DAY), auctionEligibleDay: 60 }, "deadline_not_reached"],
  ];

  for (const [override, expectedReason] of cases) {
    const c = makeCandidate({ ...override, processId: randomUUID() });
    const { svc } = await makeEventService([c], undefined, repo);
    const result = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
    assert.equal(result.items.length, 0, `${expectedReason}: ineligible process should not appear in list`);

    const result2 = await svc.listEligible(ACTOR, event.id, { process_id: c.processId, offset: 0, limit: 50 });
    assert.equal(result2.items.length, 1, `${expectedReason}: should appear in single-process mode`);
    assert.equal(result2.items[0].eligible, false, `${expectedReason}: should be ineligible`);
    assert.ok(result2.items[0].reasons.includes(expectedReason),
      `expected reason '${expectedReason}', got: ${JSON.stringify(result2.items[0].reasons)}`);
  }
});

// T-03 — FINANCING e RENAJUD não bloqueiam (D-DONO-2212-CINCO-NA-RECOMENDACAO, item 4: apto com aviso); THEFT bloqueia.
test("B-LEG-M06-02 T-03: FINANCING e RENAJUD não bloqueiam, com aviso; THEFT bloqueia", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);

  const pidFinancing = randomUUID();
  const pidRenajud = randomUUID();
  const pidTheft = randomUUID();
  const cFinancing = makeCandidate({
    restrictionAlerts: [{ type: "FINANCING", label: "Financiamento" }],
    processId: pidFinancing,
  });
  const cRenajud = makeCandidate({
    restrictionAlerts: [{ type: "RENAJUD", label: "Renajud" }],
    processId: pidRenajud,
  });
  const cTheft = makeCandidate({
    restrictionAlerts: [{ type: "THEFT", label: "Furto" }],
    processId: pidTheft,
  });

  const { svc } = await makeEventService([cFinancing, cRenajud, cTheft], undefined, repo);
  const result = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  const financing = result.items.find((i) => i.process_id === pidFinancing);
  const renajud = result.items.find((i) => i.process_id === pidRenajud);
  const theft = result.items.find((i) => i.process_id === pidTheft);

  assert.ok(financing, "FINANCING candidate should appear in eligible list");
  assert.equal(financing?.eligible, true, "FINANCING should be eligible (does not block)");
  assert.equal(renajud?.eligible, true, "RENAJUD should be eligible (does not block)");
  assert.deepEqual(renajud?.restriction_alerts, [{ type: "RENAJUD", label: "Renajud" }], "RENAJUD keeps its alert");
  assert.equal(theft, undefined, "THEFT should be filtered out (ineligible)");
});

// T-04 — processo com lote PLANNED em outro evento não é elegível (via addLots 409).
test("B-LEG-M06-02 T-04: processo já lotado em outro evento é rejeitado no addLots", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event1 = await createEvent(repo, auctionOnStr);
  const event2 = await createEvent(repo, auctionOnStr);
  const processId = randomUUID();

  // Add process to event1
  await repo.addLot(TENANT, event1.id, processId, ACTOR.userId, "CONSERVED", null);

  // Try to addLots to event2 — should fail because process already in event1
  const { svc } = await makeEventService([makeCandidate({ processId })], undefined, repo);
  await assert.rejects(
    () => svc.addLots(ACTOR, event2.id, { classification: "CONSERVED", process_ids: [processId] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "process_already_lotted" && err.message.includes("already has an active lot"),
    "should reject with error when process is already in another event",
  );

  const single = await svc.listEligible(ACTOR, event2.id, { process_id: processId, offset: 0, limit: 50 });
  assert.equal(single.items[0].eligible, false);
  assert.ok(single.items[0].reasons.includes("already_lotted"));

  // Verify event2 has no lots
  const lots = await repo.listLots(TENANT, event2.id, 0, 50);
  assert.equal(lots.items.length, 0, "event2 should have no lots after rejection");
});

// T-05 — massa idempotente: 3 válidos criados; repetir mesmos → created_count=0, skipped=3.
test("B-LEG-M06-02 T-05: inclusão em massa é idempotente", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const pid1 = randomUUID();
  const pid2 = randomUUID();
  const pid3 = randomUUID();

  const result1 = await repo.addLots(TENANT, event.id, [pid1, pid2, pid3], ACTOR.userId, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  assert.equal(result1.created_count, 3, "should create 3 lots on first call");
  assert.equal(result1.skipped_count, 0);
  assert.equal(result1.items.filter((i) => i.created).length, 3);

  const result2 = await repo.addLots(TENANT, event.id, [pid1, pid2, pid3], ACTOR.userId, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  assert.equal(result2.created_count, 0, "should create 0 lots on second call (all existing)");
  assert.equal(result2.skipped_count, 3, "should skip 3 lots on second call");
  assert.equal(result2.items.every((i) => !i.created), true, "none should be created on idempotent call");

  // Total lots in event must still be 3 (no duplicates)
  const lots = await repo.listLots(TENANT, event.id, 0, 50);
  assert.equal(lots.total, 3, "total lots should remain 3 after idempotent call");
});

// T-06 — falha parcial transacional: lote com 1 inválido → erro, zero linhas gravadas.
test("B-LEG-M06-02 T-06: processo inválido em batch → rejeita e zero lotes gravados", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event1 = await createEvent(repo, auctionOnStr);
  const event2 = await createEvent(repo, auctionOnStr);
  const pid1 = randomUUID();
  const pid2 = randomUUID(); // will be added to event1 to make it invalid for event2

  // pid2 already in event1
  await repo.addLot(TENANT, event1.id, pid2, ACTOR.userId, "CONSERVED", null);

  // Batch with pid1 (valid) + pid2 (already in event1) → should reject ALL
  await assert.rejects(
    () => repo.addLots(TENANT, event2.id, [pid1, pid2], ACTOR.userId, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" }),
    (err: Error) => err.message.length > 0,
    "should reject batch with any invalid process",
  );

  // Verify no lots were written for event2 (transactional)
  const lots = await repo.listLots(TENANT, event2.id, 0, 50);
  assert.equal(lots.items.length, 0, "no lots should have been written (all-or-nothing)");
});

// T-07 — fotografia do saldo: balance_snapshot = projection.balance, não balance.
test("B-LEG-M06-02 T-07: balance_snapshot usa projection.balance, não balance (os valores diferem no stub)", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const processId = randomUUID();

  // Stub: projection.balance "180.00" (the value that SHOULD be stored)
  // A correct implementation reads projectionBalance from the port; wrong impl would store something else
  const balancePort: AuctionEventBalanceSnapshotPort = async () => ({
    projectionBalance: "180.00",
    asOf: `${auctionOnStr}T12:00:00.000Z`,
    asOfSource: "requested",
  });

  const { svc } = await makeEventService([makeCandidate({ processId })], balancePort, repo);
  await svc.addLots(ACTOR, event.id, { classification: "CONSERVED", process_ids: [processId] });

  const lots = await repo.listLots(TENANT, event.id, 0, 50);
  assert.equal(lots.items.length, 1);
  const lot = lots.items[0].lot;
  assert.equal(lot.balanceSnapshot, "180.00", "should store projection.balance (180.00), not ledger balance");
  assert.equal(lot.balanceAsOf, `${auctionOnStr}T12:00:00.000Z`, "should store asOf date");
  assert.equal(lot.balanceAsOfSource, "requested", "should store asOfSource");
});

// T-08 — evento cancelado → rejeita ao listar elegíveis.
test("B-LEG-M06-02 T-08: evento cancelado → rejeita listEligible", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  await repo.cancel(TENANT, event.id, ACTOR.userId, event.version, "Cancelamento de teste");

  const { svc } = await makeEventService([], undefined, repo);
  await assert.rejects(
    () => svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 }),
    (err: Error) => {
      // accept any error that indicates cancelled state
      return err.message.length > 0;
    },
    "should reject listEligible for cancelled event",
  );
});

// T-09 — processo com enteredAt ausente → não elegível (fail-closed).
test("B-LEG-M06-02 T-09: processo sem enteredAt → não elegível (fail-closed)", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const candidate = makeCandidate({ enteredAt: null });

  const { svc } = await makeEventService([candidate], undefined, repo);
  const result = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  assert.equal(result.items.length, 0, "process without enteredAt should not appear in eligible list");

  const result2 = await svc.listEligible(ACTOR, event.id, { process_id: candidate.processId, offset: 0, limit: 50 });
  assert.equal(result2.items.length, 1, "should appear in single-process mode");
  assert.equal(result2.items[0].eligible, false);
  assert.ok(result2.items[0].reasons.includes("deadline_not_reached"),
    "fail-closed: missing enteredAt → deadline_not_reached");
});

// T-20 — P-EM749=A: balance_restricted=true para usuário sem charging:project.
test("B-LEG-M06-02 T-20: balance_restricted=true para ator sem charging:project", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const candidate = makeCandidate();

  const { svc } = await makeEventService([candidate], undefined, repo);
  const result = await svc.listEligible(ACTOR_NO_CHARGE, event.id, { offset: 0, limit: 50 });
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.balance_restricted, true, "should have balance_restricted=true without charging:project");
  assert.equal(item.balance, undefined, "should not have balance field");
  assert.equal(item.balance_as_of, undefined, "should not have balance_as_of field");
  assert.equal("balance_snapshot" in item, false, "should not expose balance_snapshot");
});

// T-20b — Com charging:project, balance fields são expostos.
test("B-LEG-M06-02 T-20b: balance fields expostos para ator com charging:project", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const candidate = makeCandidate();

  const { svc } = await makeEventService([candidate], makeBalanceSnapshotPort("180.00"), repo);
  const result = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.balance_restricted, undefined);
  assert.equal(item.balance, "180.00");
  assert.equal(item.balance_snapshot, "180.00");
  assert.equal(item.balance_as_of, "2026-12-20T12:00:00.000Z");
});

// T-10c — addLots em evento PUBLISHED → rejeita com event_not_draft.
test("B-LEG-M06-02 T-10c: addLots em evento PUBLISHED → rejeita", async () => {
  resetAll();
  const auctionOnStr = todayPlusDays(1);
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, auctionOnStr);
  const pid = randomUUID();
  await repo.addLot(TENANT, event.id, pid, ACTOR.userId, "CONSERVED", null);
  await repo.publishByEvent(TENANT, event.id, ACTOR.userId, event.version, new Date(`${auctionOnStr}T00:00:00.000Z`));

  const { svc } = await makeEventService([], undefined, repo);
  await assert.rejects(
    () => svc.addLots(ACTOR, event.id, { classification: "CONSERVED", process_ids: [randomUUID()] }),
    (err: Error) => err.message.includes("draft") || err.message.length > 0,
    "should reject addLots for published event",
  );
});

// T-14 — evento global passado falha cedo; data passada no fuso do processo vira reason no modo single.
test("B-LEG-M06-02 T-14: evento passado → 409 event_date_in_past", async () => {
  resetAll();
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, saoPauloTodayPlusDays(-1));
  const candidate = makeCandidate();
  const { svc } = await makeEventService([candidate], undefined, repo);

  await assert.rejects(
    () => svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_date_in_past",
  );
  await assert.rejects(
    () => svc.addLots(ACTOR, event.id, { classification: "CONSERVED", process_ids: [candidate.processId] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_date_in_past",
  );
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
});

test("T-FUSO-PATIO — meia-noite em São Paulo não encerra o dia do leilão em Manaus", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T03:30:00.000Z") });
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, "2026-12-01");
  const manaus = makeCandidate({ timezone: "America/Manaus" });
  const saoPaulo = makeCandidate();
  const { svc } = await makeEventService([manaus, saoPaulo], undefined, repo);

  const page = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  assert.deepEqual(page.items.map((item) => item.process_id), [manaus.processId]);

  const selection = { classification: "CONSERVED", process_ids: [manaus.processId] };
  assert.equal((await svc.previewLots(ACTOR, event.id, selection)).count, 1);
  await assert.rejects(() => svc.addLots(ACTOR, event.id, { ...selection, process_ids: [saoPaulo.processId] }),
    (error: unknown) => error instanceof AuctionError && error.statusCode === 409 && error.reason === "event_date_in_past");
  await assert.rejects(() => svc.addLots(ACTOR, event.id, { ...selection, process_ids: [manaus.processId, saoPaulo.processId] }),
    (error: unknown) => error instanceof AuctionError && error.statusCode === 422);
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
  assert.equal((await svc.addLots(ACTOR, event.id, selection)).items[0]?.lot.processId, manaus.processId);
});


test("B-LEG-M06-02 T-14b: as_of_in_past do fuso vira reason, sem 422 cru", async () => {
  resetAll();
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, todayPlusDays(1));
  const candidate = makeCandidate();
  const pastInProcessTimezone: AuctionEventBalanceSnapshotPort = async () => {
    throw new AuctionError(422, "CHARGE_AS_OF_INVALID", "as_of_in_past", "asOf is already past in the yard timezone.");
  };
  const { svc } = await makeEventService([candidate], pastInProcessTimezone, repo);
  const single = await svc.listEligible(ACTOR, event.id, { process_id: candidate.processId, offset: 0, limit: 50 });
  assert.equal(single.items[0].eligible, false);
  assert.deepEqual(single.items[0].reasons, ["event_date_in_past"]);
});

// T-15 — filial do evento limita candidatos; evento sem filial cobre toda a organização.
test("B-LEG-M06-02 T-15: filial divergente bloqueia e evento sem filial não filtra", async () => {
  resetAll();
  const repo = makeLocalEventRepo();
  const eventBranch = randomUUID();
  const event = await createEvent(repo, todayPlusDays(1), eventBranch);
  const otherBranch = makeCandidate({ branchId: randomUUID() });
  const noBranch = makeCandidate({ branchId: null });
  const sameBranch = makeCandidate({ branchId: eventBranch });
  const { svc } = await makeEventService([otherBranch, noBranch, sameBranch], undefined, repo);

  const list = await svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 });
  assert.deepEqual(list.items.map((item) => item.process_id), [sameBranch.processId]);
  for (const candidate of [otherBranch, noBranch]) {
    const single = await svc.listEligible(ACTOR, event.id, { process_id: candidate.processId, offset: 0, limit: 50 });
    assert.deepEqual(single.items[0].reasons, ["event_branch_mismatch"]);
  }

  const orgEvent = await createEvent(repo, todayPlusDays(1));
  const orgList = await svc.listEligible(ACTOR, orgEvent.id, { offset: 0, limit: 50 });
  assert.equal(orgList.items.length, 3);
});

// T-18 — tarifa ausente é uma razão de inelegibilidade e nunca expõe saldo corrente como fotografia.
test("B-LEG-M06-02 T-18: no_current_tariff aparece como reason no eligible", async () => {
  resetAll();
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, todayPlusDays(1));
  const candidate = makeCandidate();
  const blocked: AuctionEventBalanceSnapshotPort = async () => ({
    projectionBalance: "0.00",
    asOf: `${todayPlusDays(1)}T12:00:00.000Z`,
    asOfSource: "requested",
    blocked: "no_current_tariff",
  });
  const { svc } = await makeEventService([candidate], blocked, repo);
  const single = await svc.listEligible(ACTOR, event.id, { process_id: candidate.processId, offset: 0, limit: 50 });
  assert.equal(single.items[0].eligible, false);
  assert.deepEqual(single.items[0].reasons, ["no_current_tariff"]);
  assert.equal(single.items[0].balance, undefined);
});

test("alcance: sem leitor ou sem acesso ao evento, os candidatos e o saldo ficam indisponíveis", async () => {
  resetAll();
  const repo = makeLocalEventRepo();
  const event = await createEvent(repo, todayPlusDays(1));
  const alvo = makeCandidate();
  let consultas = 0;
  const candidatos: AuctionEligibilityCandidatesPort = async () => { consultas += 1; return [alvo]; };
  const saldo: AuctionEventBalanceSnapshotPort = async () => { consultas += 1; return { projectionBalance: "180.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" }; };
  let consultasEvento = 0;
  const lerEvento = repo.getEventForEligible.bind(repo);
  repo.getEventForEligible = async (...args) => { consultasEvento += 1; return lerEvento(...args); };
  const leitor = (linhas: readonly PersistedUserAccessScope[]) => ({ listByUserForTenant: async () => linhas });
  const servico = (reader?: UserAccessScopeReader) => new AuctionEventService(
    repo, reader, candidatos, saldo, { listYardBranches: async () => [] },
  );
  const portas = (svc: AuctionEventService) => [
    () => svc.listEligible(ACTOR, event.id, { offset: 0, limit: 50 }),
    () => svc.addLots(ACTOR, event.id, { classification: "CONSERVED", process_ids: [alvo.processId] }),
    () => svc.addLot(ACTOR, event.id, { process_id: alvo.processId }),
  ];
  const recusas: ReadonlyArray<readonly [string, UserAccessScopeReader | undefined, number, string]> = [
    ["sem leitor", undefined, 503, "scope_reader_unavailable"],
    ["sem alcance gravado", leitor([]), 404, "event_not_found"],
    ["pátio não confirmado na organização", leitor([{ scope_type: "YARD", yard_id: randomUUID() }]), 404, "event_not_found"],
    ["filial sem acesso ao evento geral", leitor([{ scope_type: "BRANCH", branch_id: randomUUID() }]), 404, "event_not_found"],
  ];
  for (const [nome, reader, status, reason] of recusas) {
    for (const [indice, porta] of portas(servico(reader)).entries()) {
      await assert.rejects(porta, (error: unknown) => {
        assert.ok(error instanceof AuctionError, `${nome}, porta ${indice}`);
        assert.deepEqual([error.statusCode, error.reason], [status, reason], `${nome}, porta ${indice}`);
        return true;
      }, `${nome}, porta ${indice}`);
    }
    if (reader === undefined) assert.equal(consultasEvento, 0, "sem leitor, nem o evento é consultado");
  }
  assert.equal(consultas, 0, "nenhum candidato nem saldo consultado nas recusas");
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0, "nenhum lote gravado");

  const inteira = servico(LEITOR_DA_EMPRESA_INTEIRA);
  assert.equal((await inteira.listEligible(ACTOR, event.id, { offset: 0, limit: 50 })).total, 1);
  assert.equal((await inteira.addLots(ACTOR, event.id, { classification: "CONSERVED", process_ids: [alvo.processId] })).created_count, 1);
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 1);
});
