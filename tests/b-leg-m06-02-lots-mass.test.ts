// B-LEG-M06-02 (fatia 02a, VOLTA do PR #876) — G-01 (tarifa ausente) e G-02 (alçada de projeção no lote)
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  AuctionEventService,
  type AuctionEligibilityCandidateData,
  type AuctionEventBalanceSnapshotPort,
} from "../src/modules/auction/auction.service.js";
import { AuctionEventController } from "../src/modules/auction/auction.controller.js";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { AuctionError, type AuctionEventFields } from "../src/modules/auction/auction.types.js";

const MS_PER_DAY = 86_400_000;
const TENANT = "tenant-m06-02-mass";
const WITH_PROJECT = { tenantId: TENANT, userId: "actor-a", roles: [] as never[], permissions: ["auction:manage", "impound:read", "charging:project"] as never[] };
const WITHOUT_PROJECT = { ...WITH_PROJECT, userId: "actor-b", permissions: ["auction:manage", "impound:read"] as never[] };

function candidate(processId: string, branchId: string | null = null): AuctionEligibilityCandidateData {
  const enteredAt = new Date(Date.now() - 61 * MS_PER_DAY);
  return {
    processId, yardId: null, authorityId: randomUUID(), enteredAt, ownerArAt: enteredAt, branchId, auctionEligibleDay: 60, plate: "ABC-1234",
    vehicleLabel: "Fiat Uno", timezone: "America/Sao_Paulo", restrictionAlerts: [], notificationTrailComplete: true,
    chainOk: true, hasActiveRelease: false,
  };
}

function repoOf() {
  return new InMemoryAuctionEventRepository(async () => true, async () => false, async () => true);
}

async function eventOf(repo: InMemoryAuctionEventRepository, branchId: string | null = null) {
  const on = new Date(Date.now() + MS_PER_DAY).toISOString().slice(0, 10);
  const fields: AuctionEventFields = { branchId, name: "Leilão", auctionOn: new Date(`${on}T00:00:00.000Z`), edictOn: null,
    classification: "SCRAP", legacyClassificationLabel: null };
  return (await repo.create(TENANT, "actor-a", randomUUID(), fields)).event;
}

function serviceOf(repo: InMemoryAuctionEventRepository, candidates: AuctionEligibilityCandidateData[], port: AuctionEventBalanceSnapshotPort) {
  return new AuctionEventService(repo, LEITOR_DA_EMPRESA_INTEIRA, async () => candidates, port);
}

const okPort: AuctionEventBalanceSnapshotPort = async () => ({ projectionBalance: "987.65", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" });

test("B-LEG-M06-02 T-05: massa idempotente não refotografa lotes existentes", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  let snapshotCalls = 0;
  const port: AuctionEventBalanceSnapshotPort = async () => {
    snapshotCalls += 1;
    return { projectionBalance: "10.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" };
  };
  const svc = serviceOf(repo, ids.map((id) => candidate(id)), port);
  const first = await svc.addLots(WITH_PROJECT, event.id, { process_ids: ids, classification: "CONSERVED" });
  const second = await svc.addLots(WITH_PROJECT, event.id, { process_ids: ids, classification: "CONSERVED" });
  assert.equal(first.created_count, 3);
  assert.equal(second.created_count, 0);
  assert.equal(second.skipped_count, 3);
  assert.equal(snapshotCalls, 3, "repetição não recalcula fotografia já gravada");
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 3);
});

test("T-34: massa sem classe recusa todos e lotes novos guardam classe e sequência", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const [existing, first, second] = [randomUUID(), randomUUID(), randomUUID()];
  const svc = serviceOf(repo, [existing, first, second].map((id) => candidate(id)), okPort);
  const initial = await svc.addLot(WITH_PROJECT, event.id, { process_id: existing, classification: "SCRAP" });
  assert.equal(initial.lot.lotNumber, "001");
  await assert.rejects(svc.addLots(WITH_PROJECT, event.id, { process_ids: [existing, first, second] }), {
    statusCode: 422, reason: "process_not_eligible",
    items: [first, second].map((process_id) => ({ process_id, reasons: ["classification_required"] })),
  });
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 1);

  const result = await svc.addLots(WITH_PROJECT, event.id, {
    process_ids: [existing, first, second], classification: "CONSERVED",
  });
  assert.deepEqual(result.items.map(({ lot, created }) => [lot.lotNumber, lot.classification, created]), [
    ["001", "SCRAP", false], ["002", "CONSERVED", true], ["003", "CONSERVED", true],
  ]);
});

// T-10 — formas ambíguas ou UUID repetido são rejeitados antes de qualquer fotografia/escrita.
test("B-LEG-M06-02 T-10: body duplicado ou com process_id e process_ids → 400", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const pid = randomUUID();
  const svc = serviceOf(repo, [candidate(pid)], okPort);
  for (const body of [
    { process_ids: [pid, pid] },
    { process_id: pid, process_ids: [pid] },
  ]) {
    await assert.rejects(
      () => svc.addLots(WITH_PROJECT, event.id, body as never),
      (err: unknown) => err instanceof AuctionError && err.statusCode === 400,
    );
  }
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
});

test("B-LEG-M06-02 T-06b: candidato inelegível reverte a massa antes da fotografia", async () => {
  const repo = repoOf();
  const eventBranch = randomUUID();
  const event = await eventOf(repo, eventBranch);
  const valid = randomUUID();
  const invalid = randomUUID();
  let snapshotCalls = 0;
  const port: AuctionEventBalanceSnapshotPort = async () => {
    snapshotCalls += 1;
    return { projectionBalance: "10.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" };
  };
  const svc = serviceOf(repo, [candidate(valid, eventBranch), candidate(invalid, randomUUID())], port);
  await assert.rejects(
    () => svc.addLots(WITH_PROJECT, event.id, { classification: "CONSERVED", process_ids: [valid, invalid] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 422 && err.reason === "process_not_eligible",
  );
  assert.equal(snapshotCalls, 0, "a validação integral precede qualquer fotografia");
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
});

test("B-LEG-M06-02 T-08: cancelado e data passada falham no single e na massa antes de escrita", async () => {
  const cancelledRepo = repoOf();
  const cancelled = await eventOf(cancelledRepo);
  await cancelledRepo.cancel(TENANT, cancelled.id, WITH_PROJECT.userId, cancelled.version, "cancelado no teste");
  const cancelledPid = randomUUID();
  const cancelledSvc = serviceOf(cancelledRepo, [candidate(cancelledPid)], okPort);
  await assert.rejects(
    () => cancelledSvc.addLot(WITH_PROJECT, cancelled.id, { process_id: cancelledPid }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_cancelled",
  );
  await assert.rejects(
    () => cancelledSvc.addLots(WITH_PROJECT, cancelled.id, { process_ids: [cancelledPid] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_cancelled",
  );

  const pastRepo = repoOf();
  // "Ontem" no calendário de São Paulo, que é o que o produto compara; "ontem em UTC" é o hoje
  // de São Paulo das 21:00 às 24:00 e deixava este caso verde ou vermelho conforme a hora.
  const spToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now()));
  const pastOn = new Date(Date.parse(`${spToday}T12:00:00.000Z`) - MS_PER_DAY).toISOString().slice(0, 10);
  const fields: AuctionEventFields = { branchId: null, name: "Leilão passado", auctionOn: new Date(`${pastOn}T00:00:00.000Z`), edictOn: null,
    classification: "SCRAP", legacyClassificationLabel: null };
  const past = (await pastRepo.create(TENANT, WITH_PROJECT.userId, randomUUID(), fields)).event;
  const pastPid = randomUUID();
  const pastSvc = serviceOf(pastRepo, [candidate(pastPid)], okPort);
  await assert.rejects(
    () => pastSvc.addLot(WITH_PROJECT, past.id, { process_id: pastPid }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_date_in_past",
  );
  await assert.rejects(
    () => pastSvc.addLots(WITH_PROJECT, past.id, { process_ids: [pastPid] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "event_date_in_past",
  );
  assert.equal((await pastRepo.listLots(TENANT, past.id, 0, 50)).total, 0);
});

// T-18 — G-01: tarifa ausente (blocked) ou fotografia indisponível NUNCA grava lote sem fotografia
test("B-LEG-M06-02 T-18: no_current_tariff → 422 e zero lote gravado", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const good = randomUUID();
  const blocked = randomUUID();
  const port: AuctionEventBalanceSnapshotPort = async (_t, pid) => pid === blocked
    ? { projectionBalance: "0.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested", blocked: "no_current_tariff" }
    : { projectionBalance: "10.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" };
  const svc = serviceOf(repo, [candidate(good), candidate(blocked)], port);
  await assert.rejects(
    () => svc.addLots(WITH_PROJECT, event.id, { classification: "CONSERVED", process_ids: [good, blocked] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 422 && err.reason === "no_current_tariff",
  );
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0, "nenhum lote (nem o válido) pode ser gravado");
});

test("B-LEG-M06-02 T-18b: fotografia indisponível (porta devolve null) → 422 e zero lote", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const pid = randomUUID();
  const svc = serviceOf(repo, [candidate(pid)], async () => null);
  await assert.rejects(
    () => svc.addLots(WITH_PROJECT, event.id, { classification: "CONSERVED", process_ids: [pid] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 422 && err.reason === "balance_projection_unavailable",
  );
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
});

// T-17 — a fotografia congelada conserva valor, data e fonte; não é recalculada como requested.
test("B-LEG-M06-02 T-17: saldo congelado preserva projection.balance, asOf e source frozen", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const pid = randomUUID();
  const frozenPort: AuctionEventBalanceSnapshotPort = async () => ({
    projectionBalance: "321.45",
    asOf: "2026-10-03T00:00:00.000Z",
    asOfSource: "frozen",
  });
  const svc = serviceOf(repo, [candidate(pid)], frozenPort);
  await svc.addLots(WITH_PROJECT, event.id, { classification: "CONSERVED", process_ids: [pid] });
  const lot = (await repo.listLots(TENANT, event.id, 0, 50)).items[0].lot;
  assert.equal(lot.balanceSnapshot, "321.45");
  assert.equal(lot.balanceAsOf, "2026-10-03T00:00:00.000Z");
  assert.equal(lot.balanceAsOfSource, "frozen");
});

// T-19 — o contrato single legado não muda: idempotente no evento e 409 em evento diferente.
test("B-LEG-M06-02 T-19: single preserva existente no mesmo evento e rejeita outro evento", async () => {
  const repo = repoOf();
  const eventA = await eventOf(repo);
  const eventB = await eventOf(repo);
  const pid = randomUUID();
  const first = await repo.addLot(TENANT, eventA.id, pid, WITH_PROJECT.userId, "CONSERVED", null);
  const same = await repo.addLot(TENANT, eventA.id, pid, WITH_PROJECT.userId, "CONSERVED", null);
  assert.equal(same.created, false);
  assert.equal(same.lot.id, first.lot.id);
  await assert.rejects(
    () => repo.addLot(TENANT, eventB.id, pid, WITH_PROJECT.userId, null, null),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 409 && err.reason === "process_already_lotted",
  );
});

// T-21 — G-02: a resposta do lote respeita a alçada charging:project e nunca leva tenantId
async function callController(actor: typeof WITH_PROJECT, svc: AuctionEventService, eventId: string, pid: string) {
  const controller = new AuctionEventController(async () => svc);
  const request = { tenantContext: actor, params: { eventId }, body: { classification: "CONSERVED", process_ids: [pid] }, query: {}, headers: {} } as never;
  return controller.addLots(request);
}

test("B-LEG-M06-02 T-21: lote — ator SEM charging:project não recebe saldo nem tenantId; COM recebe saldo, nunca tenantId", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const pid = randomUUID();
  const svc = serviceOf(repo, [candidate(pid)], okPort);
  const denied = await callController(WITHOUT_PROJECT, svc, event.id, pid);
  const deniedJson = JSON.stringify(denied.body);
  assert.equal(denied.status, 201);
  for (const forbidden of ["tenantId", "tenant_id", "balanceSnapshot", "balance_snapshot", "balanceAsOf", "balance_as_of", "987.65"]) {
    assert.equal(deniedJson.includes(forbidden), false, `sem permissão não pode expor ${forbidden}: ${deniedJson}`);
  }
  assert.match(deniedJson, /"balance_restricted":true/);

  const pid2 = randomUUID();
  const svc2 = serviceOf(repo, [candidate(pid2)], okPort);
  const allowed = await callController(WITH_PROJECT, svc2, event.id, pid2);
  const allowedJson = JSON.stringify(allowed.body);
  assert.equal(allowedJson.includes("tenantId"), false);
  assert.equal(allowedJson.includes("tenant_id"), false);
  assert.match(allowedJson, /"balance_snapshot":"987.65"/);
  assert.match(allowedJson, /"balance_as_of_source":"requested"/);
});

// Contrato: o motivo de filial é event_branch_mismatch
test("B-LEG-M06-02: motivo de filial divergente é event_branch_mismatch", async () => {
  const repo = repoOf();
  const event = await eventOf(repo, randomUUID());
  const pid = randomUUID();
  const svc = serviceOf(repo, [candidate(pid, randomUUID())], okPort);
  const result = await svc.listEligible(WITH_PROJECT, event.id, { offset: 0, limit: 50, process_id: pid });
  assert.deepEqual(result.items[0].reasons, ["event_branch_mismatch"]);
});

test("CA-03/04: avulso recusa inapto e erro de saldo, grava a projeção do apto", async () => {
  const repo = repoOf();
  const event = await eventOf(repo);
  const process_id = randomUUID();
  const include = (service: ReturnType<typeof serviceOf>) => service.addLot(WITH_PROJECT, event.id, { process_id, classification: "CONSERVED" });
  await assert.rejects(include(serviceOf(repo, [], okPort)), /not eligible/);
  const eligible = [candidate(process_id)];
  await assert.rejects(include(serviceOf(repo, eligible, async () => { throw new Error("saldo indisponível"); })));
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
  const result = await include(serviceOf(repo, eligible, okPort));
  assert.equal(result.lot.balanceSnapshot, "987.65");
});
