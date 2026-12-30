// B-LEG-M03-04b — T-10: reimpressão serve o snapshot imutável do ato, sem recalcular o ledger.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

function actor(tenantId: string, userId = randomUUID()): ChargeActorContext {
  return { tenantId, userId, roles: ["manager"], permissions: ["impound:read", "screen:financial_receipt_detail"] };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

const COMPLETE_IDENTITY = {
  ownerName: "Pessoa proprietária",
  vehiclePlate: "ABC1D23",
  vehicleModel: "Modelo sintético",
  vehicleColor: "Prata",
};

async function openProcess(tenantId: string, vehicle: { ownerName?: string; vehiclePlate?: string; vehicleModel?: string; vehicleColor?: string } = COMPLETE_IDENTITY): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const occurredAt = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: occurredAt,
    actorId: undefined,
    ...vehicle,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: {
      type: "STATUS_CHANGE",
      payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null },
      occurredAt,
      actorId: undefined,
    },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
  });
  await placeProcessInTenantYard(tenantId, process.id); // GRV-PI CA-05: só arranjo
  return process.id;
}

async function seedAccount(tenantId: string): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name: "Caixa do balcão",
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setTenantYardAccountIfEmpty(tenantId, account.id); // GRV-PI CA-05: só arranjo
  return account.id;
}

test("T-RECIBO-IDENTIDADE: o balcão não recebe quando falta dado obrigatório do recibo", async () => {
  const complete = COMPLETE_IDENTITY;
  for (const field of ["ownerName", "vehiclePlate", "vehicleModel", "vehicleColor"] as const) {
    resetAll();
    const tenantId = randomUUID();
    const who = actor(tenantId);
    const processId = await openProcess(tenantId, { ...complete, [field]: undefined });
    const service = createMemoryChargeService();
    const accountId = await seedAccount(tenantId);
    const { charge } = await service.submitManual(who, processId, {
      kind: "ADDITIONAL", description: "Serviço", unit_amount: "150.00",
    }, false);

    const payment = {
      account_id: accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
    };
    await assert.rejects(
      service.settle(who, processId, payment),
      { statusCode: 409, reason: "receipt_identity_incomplete" },
      field,
    );
    const unchanged = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId });
    assert.deepEqual(unchanged.map((item) => [item.id, item.settledAt]), [[charge.id, undefined]], field);
    const entries = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
    assert.deepEqual(entries.items, [], field);
    const titles = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
    assert.deepEqual(titles.items, [], field);

    await getMemoryImpoundRepositoryForTests().updateProcess({
      tenantId, processId, [field]: complete[field], updatedBy: who.userId,
      event: { type: "ADJUSTMENT", payload: { fields: [field], reason: "metadata_corrected" }, occurredAt: new Date(), actorId: who.userId },
    });
    const paid = await service.settle(who, processId, payment);
    assert.equal(paid.kind, "settlement");
    assert.equal(paid.receipt.partyName, complete.ownerName);
    assert.equal(paid.receipt.version, 2);
    assert.equal(paid.receipt.ownerName, complete.ownerName);
    assert.equal(paid.receipt.vehicle.plate, complete.vehiclePlate);
    assert.equal(paid.receipt.vehicle.model, complete.vehicleModel);
    assert.equal(paid.receipt.vehicle.color, complete.vehicleColor);
  }
});

test("T-10: reimpressão do recibo lê o snapshot e não recalcula após reajuste", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "150.00" });
  const accountId = await seedAccount(tenantId);
  const settlement = await service.settle(who, processId, {
    account_id: accountId,
    payment_method: "cash",
    amount: "150.00",
    client_action_id: randomUUID(),
    note: "Recebido no balcão",
  });
  assert.equal(settlement.kind, "settlement");
  const original = structuredClone(settlement.receipt);

  // O ledger muda depois do ato. A reimpressão continua sendo o documento congelado no ato.
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const reprinted = await service.getSettlementReceipt(who, processId, original.settlementId);

  assert.deepEqual(reprinted, original);
  assert.equal(reprinted.amount, "150.00");
  assert.equal(reprinted.settledTotal, "150.00");
  assert.equal(reprinted.lines.length, 1);

  const otherTenant = actor(randomUUID());
  await assert.rejects(
    service.getSettlementReceipt(otherTenant, processId, original.settlementId),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 &&
      (error as { reason?: string }).reason === "settlement_not_found",
  );
  await assert.rejects(
    service.getSettlementReceipt(who, randomUUID(), original.settlementId),
    (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 &&
      (error as { reason?: string }).reason === "settlement_not_found",
  );
});

for (const { name, adjustments, paidCents, itemAmount, maximum } of [
  { name: "sem", adjustments: [], paidCents: 12000, itemAmount: "20.00", maximum: null },
  { name: "menor", adjustments: ["5.01"], paidCents: 11499, itemAmount: "14.99", maximum: null },
  { name: "maior", adjustments: ["30.01"], paidCents: 12000, itemAmount: "20.00", maximum: /20,00/ },
  { name: "dois", adjustments: ["10.01", "10.02"], paidCents: 10999, itemAmount: "9.99", maximum: /9,99/ },
]) {
  test(`T-N9-${name}: as linhas do recibo somam o valor pago em centavos`, async () => {
    resetAll();
    const tenantId = randomUUID();
    const who = actor(tenantId);
    const processId = await openProcess(tenantId);
    const service = createMemoryChargeService();
    const { charge } = await service.submitManual(who, processId, {
      kind: "ADDITIONAL", description: "Serviço", unit_amount: "20.00",
    }, false);
    await service.submitManual(who, processId, {
      kind: "ADDITIONAL", description: "Outro serviço", unit_amount: "100.00",
    }, false);
    for (const [index, adjustment] of adjustments.entries()) {
      const submit = () => service.submitManual(who, processId, {
        kind: "ADJUSTMENT", adjustment_of_charge_id: charge.id, unit_amount: adjustment, total_amount: `-${adjustment}`,
      }, false);
      if (maximum && index === adjustments.length - 1) {
        await assert.rejects(submit, { statusCode: 422, reason: "charge_discount_exceeds_net", message: maximum });
      } else {
        await submit();
      }
    }
    const settlement = await service.settle(who, processId, {
      account_id: await seedAccount(tenantId),
      payment_method: "pix",
      amount: (paidCents / 100).toFixed(2),
      client_action_id: randomUUID(),
    });
    assert.equal(settlement.kind, "settlement");
    const { receipt } = settlement;
    assert.equal(receipt.lines.reduce((sum, line) => sum + Number(line.amount.replace(".", "")), 0), paidCents);
    const expected = [["Serviço", itemAmount], ["Outro serviço", "100.00"]];
    assert.deepEqual(receipt.lines.map(({ description, amount }) => [description, amount]), expected);
  });
}
