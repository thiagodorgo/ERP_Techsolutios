import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { toManualSettlementReceiptDto } from "../src/modules/charging/charge.dto.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests, resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("CA-8/9: quitação fotografa marcador novo sem agrupar vínculos; DTO antigo não ganha marcador", async () => {
  resetImpoundRuntimeForTests(); resetChargeRuntimeForTests(); resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests(); resetFinancialTitleRuntimeForTests(); resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "screen:financial_receipt_detail"] };
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const occurredAt = new Date(Date.now() - 3600000);
  const process = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId,
    originAuthority: "Autoridade fictícia", unidentifiedReason: "Em vistoria", completedAt: occurredAt, actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true,
    setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt, actorId: undefined } });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await placeProcessInTenantYard(tenantId, process.id);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: "Conta fictícia", kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setTenantYardAccountIfEmpty(tenantId, account.id);
  const service = createMemoryChargeService();
  await service.createManual(actor, process.id, { kind: "ADDITIONAL", quantity: "1", unit_amount: "0.99" });
  await service.createManual(actor, process.id, { kind: "ADDITIONAL", quantity: "1", unit_amount: "0.98" });
  const settled = await service.settle(actor, process.id, { account_id: account.id, payment_method: "pix", amount: "1.97", client_action_id: randomUUID() });
  assert.equal(settled.kind, "settlement");
  const receipt = settled.receipt;
  assert.equal(receipt.version, 2);
  if (receipt.version !== 2) throw new Error("versão inesperada");
  assert.equal(receipt.dailyGroupingVersion, 1);
  assert.equal(receipt.lines.length, 2);
  assert.equal(new Set(receipt.lines.map((line) => line.chargeId)).size, 2);
  const dto = toManualSettlementReceiptDto(receipt);
  assert.equal("dailyGroupingVersion" in dto && dto.dailyGroupingVersion, 1);
  const { dailyGroupingVersion: _marker, ...oldReceipt } = receipt;
  const oldDto = toManualSettlementReceiptDto(oldReceipt);
  assert.equal("dailyGroupingVersion" in oldDto, false);
  const { dailyGroupingVersion: _dtoMarker, ...newDtoWithoutMarker } = dto as typeof dto & { dailyGroupingVersion?: 1 };
  assert.deepEqual(oldDto, newDtoWithoutMarker);
  assert.deepEqual(await service.getSettlementReceipt(actor, process.id, receipt.settlementId), receipt);
});
