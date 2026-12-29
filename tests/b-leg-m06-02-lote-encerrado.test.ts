import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { AuctionEventService } from "../src/modules/auction/auction.service.js";
import { AuctionError } from "../src/modules/auction/auction.types.js";
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";

const actor = { tenantId: "tenant-m06-02-closed", userId: "operador", roles: [], permissions: ["auction:manage", "impound:read"] } as const;
const day = 86_400_000;

async function fixture() {
  const repo = new InMemoryAuctionEventRepository(async () => true, async () => false);
  const now = Date.now();
  const enteredAt = new Date(now - 90 * day);
  const auctionOn = new Date(new Date(now + 30 * day).toISOString().slice(0, 10));
  const authorityId = randomUUID();
  const processId = randomUUID();
  const otherProcessId = randomUUID();
  const service = new AuctionEventService(repo, LEITOR_DA_EMPRESA_INTEIRA, async () =>
    [processId, otherProcessId].map((id) => ({
      processId: id, yardId: null, authorityId, branchId: null,
      enteredAt, ownerArAt: enteredAt, auctionEligibleDay: 60, plate: null, vehicleLabel: null,
      timezone: "America/Sao_Paulo", restrictionAlerts: [], notificationTrailComplete: true,
      chainOk: true, hasActiveRelease: false,
    })), async (_tenantId, _processId, asOf) => ({ projectionBalance: "50.00", asOf, asOfSource: "requested" }));
  const eventFields = {
    branchId: null, name: "Leilão", auctionOn, edictOn: null, classification: null, legacyClassificationLabel: null,
  };
  const { event } = await repo.create(actor.tenantId, actor.userId, randomUUID(), eventFields);
  const { event: nextEvent } = await repo.create(actor.tenantId, actor.userId, randomUUID(), eventFields);
  const { lot } = await service.addLot(actor, event.id, { classification: "CONSERVED", process_id: processId });
  const withdraw = () => {
    // Semeia o estado de retirada sem alterar a aptidão nem a dívida do processo.
    assert.deepEqual(repo.withdrawActiveLotsForProcess(actor.tenantId, processId, actor.userId, new Date(now)), [lot.id]);
  };
  const lots = async (eventId = event.id) =>
    (await repo.listLots(actor.tenantId, eventId, 0, 10)).items.map(({ lot }) => ({
      id: lot.id, processId: lot.processId, status: lot.status, withdrawnAt: lot.withdrawnAt?.getTime(),
    }));
  return { service, event, nextEvent, lot, processId, otherProcessId, withdraw, lots };
}

async function assertClosed(attempt: Promise<unknown>, readLots: () => Promise<unknown>, before: unknown) {
  let reason: unknown;
  try {
    await attempt;
    reason = "inclusão aceita";
  } catch (error) {
    if (!(error instanceof AuctionError)) throw error;
    reason = { status: error.statusCode, code: error.code, reason: error.reason };
  }
  assert.deepEqual({ reason, lots: await readLots() }, {
    reason: { status: 409, code: "AUCTION_CONFLICT", reason: "lot_already_closed_in_event" },
    lots: before,
  });
}

test("T-P05: inclusão avulsa recusa lote retirado no mesmo evento", async () => {
  const { service, event, processId, withdraw, lots } = await fixture();
  withdraw();
  const before = await lots();
  await assertClosed(service.addLot(actor, event.id, { process_id: processId }), lots, before);
});

test("T-P05: lote retirado no mesmo evento recusa a massa sem gravar nenhuma linha", async () => {
  const { service, event, processId, otherProcessId, withdraw, lots } = await fixture();
  withdraw();
  const before = await lots();
  await assertClosed(service.addLots(actor, event.id, { process_ids: [otherProcessId, processId] }), lots, before);
});

test("T-P05: lote ativo repete e a retirada permite a inclusão em outro evento", async () => {
  const { service, event, nextEvent, lot, processId, withdraw, lots } = await fixture();
  const repeat = await service.addLots(actor, event.id, { classification: "CONSERVED", process_ids: [processId] });
  assert.equal(repeat.created_count, 0);
  assert.equal(repeat.skipped_count, 1);
  assert.equal(repeat.items[0].lot.id, lot.id);
  await assert.rejects(
    () => service.addLots(actor, nextEvent.id, { process_ids: [processId] }),
    (error: unknown) => error instanceof AuctionError && error.statusCode === 409 && error.reason === "process_already_lotted",
  );
  withdraw();
  const next = await service.addLots(actor, nextEvent.id, { classification: "CONSERVED", process_ids: [processId] });
  assert.equal(next.created_count, 1);
  assert.equal((await lots(nextEvent.id)).length, 1);
  assert.equal((await lots()).length, 1);
});
