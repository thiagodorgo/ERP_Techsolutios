// B-LEG-M06-02 (fatia 02a, VOLTA do PR #876) — G-01 (tarifa ausente) e G-02 (alçada de projeção no lote)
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
  return {
    processId, enteredAt: new Date(Date.now() - 61 * MS_PER_DAY), branchId, auctionEligibleDay: 60, plate: "ABC-1234",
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
    classification: "RECYCLABLE", legacyClassificationLabel: null };
  return (await repo.create(TENANT, "actor-a", randomUUID(), fields)).event;
}

function serviceOf(repo: InMemoryAuctionEventRepository, candidates: AuctionEligibilityCandidateData[], port: AuctionEventBalanceSnapshotPort) {
  return new AuctionEventService(repo, undefined, async () => candidates, port);
}

const okPort: AuctionEventBalanceSnapshotPort = async () => ({ projectionBalance: "987.65", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" });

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
    () => svc.addLots(WITH_PROJECT, event.id, { process_ids: [good, blocked] }),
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
    () => svc.addLots(WITH_PROJECT, event.id, { process_ids: [pid] }),
    (err: unknown) => err instanceof AuctionError && err.statusCode === 422 && err.reason === "balance_projection_unavailable",
  );
  assert.equal((await repo.listLots(TENANT, event.id, 0, 50)).total, 0);
});

// T-21 — G-02: a resposta do lote respeita a alçada charging:project e nunca leva tenantId
async function callController(actor: typeof WITH_PROJECT, svc: AuctionEventService, eventId: string, pid: string) {
  const controller = new AuctionEventController(async () => svc);
  const request = { tenantContext: actor, params: { eventId }, body: { process_ids: [pid] }, query: {}, headers: {} } as never;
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
