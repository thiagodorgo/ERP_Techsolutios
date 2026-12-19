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
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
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

async function openProcess(tenantId: string): Promise<string> {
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
