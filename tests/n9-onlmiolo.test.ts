import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { deriveBusinessDate, deriveCompetencia } from "../src/config/business-time.js";
import { getMemoryAuctionEventRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { toManualSettlementReceiptDetailDto } from "../src/modules/charging/charge.dto.js";
import {
  createMemorySettlementUnitRunner,
  getMemoryManualSettlementStoreForTests,
  getMemorySettlementReversalStoreForTests,
} from "../src/modules/charging/charge.repository.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
} from "../src/modules/charging/charge.service.js";
import { postSettlementMoneyInUnit } from "../src/modules/charging/charge.settlement-core.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialPeriodCloseRepositoryForTests, getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { registerOnlineIngressInUnit } from "../src/modules/impound-payments/impound-payment.online-money.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

async function world() {
  const tenantId = randomUUID();
  const now = new Date();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager" as const], permissions: [] };
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade",
    unidentifiedReason: "Aguardando vistoria",
    completedAt: now,
    actorId: actor.userId,
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, process.id, account.id);
  const charges = getMemoryChargeRepositoryForTests();
  const line = await charges.createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "10.00",
    totalAmount: "10.00", currency: "BRL", occurredAt: now, actorId: actor.userId,
  });
  const service = createMemoryChargeService();
  const clientActionId = randomUUID();
  const pay = async () => {
    const result = await service.settle(actor, process.id, {
      client_action_id: clientActionId, amount: "10.00", account_id: account.id, payment_method: "pix",
    }, now);
    assert.equal(result.kind, "settlement");
    return result.receipt;
  };
  return { tenantId, now, actor, process, account, charges, line, service, clientActionId, pay };
}

test("BO10 · quitação integral retira o veículo do lote e preserva o recibo do balcão", async () => {
  const { tenantId, actor, process, clientActionId, pay } = await world();
  const auctions = getMemoryAuctionEventRepositoryForTests();
  const { event } = await auctions.create(tenantId, randomUUID(), actor.userId, {
    branchId: null, name: "Leilão de teste", auctionOn: new Date(Date.now() + 86_400_000),
    edictOn: null, classification: null, legacyClassificationLabel: null,
  });
  await auctions.addLot(tenantId, event.id, process.id, actor.userId, "CONSERVED", null);
  assert.equal(await auctions.hasActiveLot(tenantId, process.id), true);
  const receipt = await pay();
  assert.equal(await auctions.hasActiveLot(tenantId, process.id), false);
  assert.equal(Object.hasOwn(receipt, "origin"), false);
  assert.equal(Object.hasOwn(toManualSettlementReceiptDetailDto(receipt, null, null), "origin"), false);
  const stored = await getMemoryManualSettlementStoreForTests().findByAction(tenantId, actor.userId, clientActionId);
  assert.equal(stored?.origin, "counter");
  assert.equal(stored?.paymentIntentId, null);
  assert.deepEqual(stored.receipt, receipt);
  assert.deepEqual(await pay(), receipt);
});

test("BO11 · balcão recusa estorno de ato on-line antes de escrever", async () => {
  const { tenantId, now, actor, process, account, line, service, charges } = await world();
  const impound = getMemoryImpoundRepositoryForTests();
  const runner = createMemorySettlementUnitRunner(charges, impound, async () => ({ examined: false, accrued: 0, errors: 0 }));
  const paymentIntentId = randomUUID();
  const receiptId = randomUUID();
  const clientActionId = "online:" + receiptId + ":1";
  const postingDate = deriveBusinessDate(now);
  const competencia = deriveCompetencia(now);
  const paidAt = new Date(now.getTime() - 40 * 86_400_000);
  const receipt = await runner.run(tenantId, async (unit) => {
    const locked = await unit.findProcessForUpdate(tenantId, process.id);
    const accrual = await unit.charges.loadAccrualContext(tenantId, process.id);
    assert.ok(locked && accrual);
    const { event } = await registerOnlineIngressInUnit(unit, {
      tenantId, processId: process.id, paymentIntentId, receiptId,
      fact: { kind: "capture", providerFactKey: receiptId, grossCents: 1000, occurredAt: paidAt },
      yardAccountId: account.id, actorUserId: actor.userId, currency: "BRL", paymentMethod: "pix",
      serviceCents: 1000, resolved: { kind: "open", postingDate, competencia },
    });
    const { result } = await postSettlementMoneyInUnit(unit, {
      tenantId, processId: process.id, process: locked, accrual,
      selection: {
        kind: "settlement", coversAll: true, currency: "BRL", totalDueCents: 1000,
        lines: [{ charge: line, amountCents: 1000 }], stampChargeIds: [line.id],
      },
      registeredAt: now, suspendedFrom: undefined, stoppedAt: undefined, estornos: [],
      account: { ...account, isActive: true }, competencia, actorUserId: actor.userId,
      occurredAt: paidAt, paymentMethod: "pix", clientActionId, requestFingerprint: "a".repeat(64),
      amount: "10.00", amountCents: 1000, titleDescription: "Quitação on-line",
      origin: "online", paymentIntentId, receiptId, actNumber: 1, postingDate,
      allocations: [{ moneyEventId: event.id, serviceCents: 1000 }],
    });
    return result.receipt;
  });
  assert.equal(receipt.version, 2);
  assert.equal(receipt.origin, "online");
  const dto = toManualSettlementReceiptDetailDto(receipt, null, null);
  assert.equal("origin" in dto && dto.origin, "online");
  assert.equal(receipt.paidAt, paidAt.toISOString());
  const store = getMemoryManualSettlementStoreForTests();
  const stored = await store.findById(tenantId, receipt.settlementId);
  assert.equal(stored?.origin, "online");
  assert.equal(stored?.paymentIntentId, paymentIntentId);
  assert.equal(stored?.postingDate, postingDate);
  assert.deepEqual(await store.findByAction(tenantId, actor.userId, clientActionId), stored);
  assert.deepEqual(await service.getSettlementReceipt(actor, process.id, receipt.settlementId), receipt);

  const entries = getMemoryFinancialEntryRepositoryForTests();
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const titleBefore = await titles.findById(tenantId, receipt.titleId);
  assert.equal(titleBefore?.status, "paid");
  assert.equal(deriveBusinessDate(titleBefore.issueDate), postingDate);
  const ledgerBefore = await charges.listCharges({ tenantId, processId: process.id });
  assert.equal(ledgerBefore[0]?.settledAt?.toISOString(), paidAt.toISOString());
  const eventsBefore = await impound.listEvents(tenantId, process.id);
  const event = eventsBefore.find(({ type }) => type === "SETTLEMENT");
  assert.deepEqual(event?.payload, { event: "SETTLEMENT", origin: "online", settledTotal: "10.00", chargeIds: [line.id] });
  assert.equal(event?.actorId, actor.userId);
  assert.deepEqual(await entries.sumByAccount(tenantId, account.id), { inflow: 10, outflow: 0 });

  const reverse = () => service.reverseSettlement(actor, process.id, receipt.settlementId, {
    client_action_id: randomUUID(), reason: "Quitação lançada incorretamente",
  });
  const refusal = { statusCode: 409, reason: "online_settlement_refund_required" };
  await assert.rejects(reverse, refusal);
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, deriveCompetencia(paidAt), "closed");
  await assert.rejects(reverse, refusal);
  assert.deepEqual(await charges.listCharges({ tenantId, processId: process.id }), ledgerBefore);
  assert.deepEqual(await impound.listEvents(tenantId, process.id), eventsBefore);
  assert.deepEqual(await titles.findById(tenantId, receipt.titleId), titleBefore);
  assert.deepEqual(await entries.sumByAccount(tenantId, account.id), { inflow: 10, outflow: 0 });
  assert.equal(await getMemorySettlementReversalStoreForTests().findBySettlement(tenantId, receipt.settlementId), undefined);
});
