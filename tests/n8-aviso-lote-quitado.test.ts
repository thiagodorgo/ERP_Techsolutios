import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AuctionService, getMemoryAuctionEventRepositoryForTests, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { notifySettledAuctionLots, type SettledLotNotifier } from "../src/modules/auction/auction-settled-notice.js";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { ChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { PrismaNotificationRepository } from "../src/modules/notifications/notification-prisma.repository.js";
import { InMemoryNotificationRepository } from "../src/modules/notifications/notification.repository.js";
import { NotificationService } from "../src/modules/notifications/notification.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

const payAt = new Date("2026-12-22T13:05:00Z");

async function setup(options: { senders?: string[]; partial?: boolean; failDelivery?: boolean; denySender?: boolean } = {}) {
  const actor: ChargeActorContext = {
    tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"],
    permissions: ["charging:read", "charging:create", "charging:settle"],
  };
  const tenantId = actor.tenantId;
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade",
    vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", ownerName: "Pessoa proprietária", unidentifiedReason: "Vistoria pendente", completedAt: payAt, actorId: undefined,
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY", enteredAt: payAt });
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  const branchId = seedMemoryFilial(tenantId);
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId, branchId, name: "Pátio da baixa", address: "Rua de teste",
    timezone: "America/Sao_Paulo", financialAccountId: account.id,
  });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: payAt });
  const removal = await charges.createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00",
    totalAmount: "200.00", currency: "BRL", occurredAt: payAt,
  });
  if (options.partial) {
    await charges.createManualCharge({
      tenantId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00", unitAmount: "50.00",
      totalAmount: "50.00", currency: "BRL", occurredAt: payAt,
    });
  }
  const events = getMemoryAuctionEventRepositoryForTests();
  const { event } = await events.create(tenantId, actor.userId, randomUUID(), {
    branchId: null, name: "Leilão T", auctionOn: new Date(Date.now() + 30 * 86_400_000),
    edictOn: null, classification: null, legacyClassificationLabel: null,
  });
  await events.addLot(tenantId, event.id, process.id, actor.userId, "CONSERVED", null);
  const notifications = new NotificationService(new InMemoryNotificationRepository());
  const observedCommits: boolean[] = [];
  const warnings: string[] = [];
  const deliveryFailures: Array<{ phase: unknown; codes: unknown }> = [];
  const senders = options.senders ?? [];
  const dispatchIds = senders.map(() => randomUUID());
  let committed = false;
  let publishAgain: () => Promise<void> = async () => {};
  const deliver: SettledLotNotifier = async (input) => {
    const publish = () => notifySettledAuctionLots(input, {
      findDeliveries: async ({ lotIds }) => lotIds.flatMap((lotId) => senders.map((senderId, index) => ({
        lotId, dispatchId: dispatchIds[index], senderId, plate: "ABC1D23", lotNumber: "12", yardId: yard.id,
      }))),
      canNotify: async () => !options.denySender,
      createNotification: async (notice) => {
        observedCommits.push(committed);
        if (options.failDelivery) {
          throw Object.assign(new Error("notification offline"), { code: "P2028" });
        }
        return notifications.createNotification(notice);
      },
      warn: (fields, message) => {
        warnings.push(message);
        if (message === "auction.settled_notice.delivery_failed") {
          deliveryFailures.push({ phase: fields.phase, codes: fields.codes });
        }
      },
    });
    publishAgain = publish;
    await publish();
  };
  const service = new ChargeService(
    charges, async () => undefined, undefined, undefined,
    async (postDailies) => {
      const runner = createMemorySettlementUnitRunner(
        charges, impound, postDailies, undefined, yards,
        undefined, getMemoryAuctionRepositoryForTests(),
      );
      return {
        ...runner,
        async run(tenant, work) {
          committed = false;
          const result = await runner.run(tenant, work);
          committed = true;
          return result;
        },
      };
    },
    undefined, undefined, undefined, undefined,
    deliver,
  );
  const body = {
    client_action_id: randomUUID(), amount: "200.00", account_id: account.id,
    payment_method: "pix", occurred_at: payAt.toISOString(),
    ...(options.partial ? { charge_ids: [removal.id] } : {}),
  };
  return {
    settle: () => service.settle(actor, process.id, body, payAt),
    async withdrawManually(userId: string) {
      await charges.settleProcess({
        tenantId, processId: process.id, actorId: actor.userId, occurredAt: payAt, estornos: [], onlyChargeIds: [removal.id],
      });
      const current = await impound.findProcessById(tenantId, process.id);
      assert.ok(current);
      impound.seedProcessForTests({ ...current, status: "AUCTION_PREP" });
      const auction = new AuctionService(
        getMemoryAuctionRepositoryForTests(), impound,
        async () => undefined, async () => [], async () => undefined, async () => false,
        (tenant, processId, now, by) => service.accrueProcess(tenant, processId, now, by),
        (tenant, processId) => service.getReleaseChargeState(tenant, processId, payAt),
        async () => true, async () => true, undefined,
        { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
        undefined, deliver,
      );
      return auction.withdrawSettled({ tenantId, userId }, process.id, {});
    },
    publishAgain: () => publishAgain(),
    list: (userId: string) => notifications.listMyNotifications({ tenantId, userId, roles: [], permissions: [] }),
    cashier: actor.userId, observedCommits, warnings, deliveryFailures,
    activeLot: () => events.hasActiveLot(tenantId, process.id),
    ledger: () => charges.listCharges({ tenantId, processId: process.id }),
  };
}

test("T-01 avisa quem enviou após o commit com placa e número do lote", async () => {
  const sender = randomUUID();
  const world = await setup({ senders: [sender] });
  assert.equal((await world.settle()).kind, "settlement");
  const notices = await world.list(sender);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].message, "O veículo de placa ABC1D23 foi quitado e retirado do lote 12. Avise o leiloeiro.");
  assert.deepEqual(notices[0].metadata, {});
  assert.deepEqual(world.observedCommits, [true]);
  assert.equal((await world.list(world.cashier)).length, 0);
});

test("T-02 lote sem despacho entregue não gera aviso", async () => {
  const world = await setup();
  await world.settle();
  assert.equal(await world.activeLot(), false);
  assert.deepEqual(world.observedCommits, []);
});

test("T-03 repetição da quitação e reentrega do aviso mantêm uma notificação", async () => {
  const sender = randomUUID();
  const world = await setup({ senders: [sender] });
  const original = await world.settle();
  const replay = await world.settle();
  assert.equal(original.kind, "settlement");
  assert.equal(replay.kind === "settlement" && replay.replayed, true);
  await world.publishAgain();
  assert.equal((await world.list(sender)).length, 1);
  assert.equal(world.observedCommits.length, 2);
});

test("T-03b aviso com chave já gravada devolve a linha vencedora", async () => {
  const tenantId = randomUUID();
  const recipientUserId = randomUUID();
  const sourceId = randomUUID();
  const idempotencyKey = "auction:lot-settled:teste";
  const winner = {
    id: randomUUID(), tenant_id: tenantId, recipient_user_id: recipientUserId,
    type: "auction.lot_settled", title: "Lote retirado", message: "Aviso original",
    severity: "warning", status: "unread", source_type: "auction_lot", source_id: sourceId,
    created_at: payAt, updated_at: payAt, read_at: null, acknowledged_at: null, metadata: {},
  };
  const key = { tenant_id: tenantId, recipient_user_id: recipientUserId, idempotency_key: idempotencyKey };
  const repository = new PrismaNotificationRepository({
    notification: {
      findUnique: async () => null,
      create: async () => { throw Object.assign(new Error("Chave única ocupada"), { code: "P2002" }); },
      createManyAndReturn: async ({ data, skipDuplicates }: { data: Array<typeof key>; skipDuplicates: boolean }) => {
        assert.equal(skipDuplicates, true);
        assert.equal(data.length, 1);
        assert.equal(data[0].tenant_id, tenantId);
        assert.equal(data[0].recipient_user_id, recipientUserId);
        assert.equal(data[0].idempotency_key, idempotencyKey);
        return [];
      },
      findUniqueOrThrow: async ({ where }: { where: object }) => {
        assert.deepEqual(where, { tenant_id_recipient_user_id_idempotency_key: key });
        return winner;
      },
    },
  } as unknown as ConstructorParameters<typeof PrismaNotificationRepository>[0]);
  const replay = await repository.create({
    tenantId, recipientUserId, idempotencyKey, sourceId, sourceType: "auction_lot",
    type: "auction.lot_settled", title: "Lote retirado", message: "Nova tentativa", severity: "warning",
  });
  assert.equal(replay.id, winner.id);
  assert.equal(replay.message, winner.message);
});

test("T-04 erro no aviso preserva quitação e retirada e é registrado", async () => {
  const world = await setup({ senders: [randomUUID()], failDelivery: true });
  assert.equal((await world.settle()).kind, "settlement");
  assert.ok((await world.ledger()).every((line) => line.settledAt));
  assert.equal(await world.activeLot(), false);
  assert.deepEqual(world.warnings, ["auction.settled_notice.delivery_failed"]);
  assert.deepEqual(world.deliveryFailures, [{ phase: "notification_write", codes: ["P2028"] }]);
});

test("T-05 quitação parcial mantém o lote e não avisa", async () => {
  const world = await setup({ senders: [randomUUID()], partial: true });
  await world.settle();
  assert.equal(await world.activeLot(), true);
  assert.deepEqual(world.observedCommits, []);
});

test("T-06 dois despachos entregues avisam seus respectivos autores", async () => {
  const senders = [randomUUID(), randomUUID()];
  const world = await setup({ senders });
  await world.settle();
  for (const sender of senders) assert.equal((await world.list(sender)).length, 1);
  assert.equal((await world.list(world.cashier)).length, 0);
});

test("T-07 remetente inelegível é registrado e não gera substituição", async () => {
  const sender = randomUUID();
  const world = await setup({ senders: [sender], denySender: true });
  await world.settle();
  assert.equal((await world.list(sender)).length, 0);
  assert.deepEqual(world.observedCommits, []);
  assert.deepEqual(world.warnings, ["auction.settled_notice.recipient_ineligible"]);
});

test("T-08 o mesmo remetente recebe um aviso por despacho do lote", async () => {
  const sender = randomUUID();
  const world = await setup({ senders: [sender, sender] });
  await world.settle();
  await world.publishAgain();
  assert.equal((await world.list(sender)).length, 2);
});

test("T-09 retirada manual avisa o outro remetente e exclui quem retirou", async () => {
  const remover = randomUUID();
  const otherSender = randomUUID();
  const world = await setup({ senders: [remover, otherSender] });
  await world.withdrawManually(remover);
  assert.equal(await world.activeLot(), false);
  assert.equal((await world.list(remover)).length, 0);
  assert.equal((await world.list(otherSender)).length, 1);
});
