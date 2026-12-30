import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { toManualSettlementReceiptDto } from "../src/modules/charging/charge.dto.js";
import { createChargeServiceWithResolver, createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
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
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", tenantId, serviceOrderId: randomUUID(), profileId,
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

// O desconto da diária é um ajuste ligado a ela: o recibo grava o líquido em `amount` e o cheio em `unitAmount`. É por
// essa diferença que a folha deixa o dia com desconto fora do grupo.
test("diária com desconto chega ao recibo com o líquido diferente do unitário, e as linhas somam o pago", async () => {
  resetImpoundRuntimeForTests(); resetChargeRuntimeForTests(); resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests(); resetFinancialTitleRuntimeForTests(); resetFinancialUowRuntimeForTests();
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
  const at = (day: number, time: string) => new Date(`2026-12-${day}T${time}:00-03:00`);
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", tenantId, serviceOrderId: randomUUID(), profileId,
    originAuthority: "Autoridade fictícia", unidentifiedReason: "Em vistoria", completedAt: at(12, "09:00"), actorId: undefined });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: from, to, setEnteredAt: to === "RECEPTION",
      setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: at(12, "09:00"), actorId: undefined } });
  }
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  await placeProcessInTenantYard(tenantId, process.id);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: "Conta fictícia", kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  await setTenantYardAccountIfEmpty(tenantId, account.id);
  const service = createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: 50, currency: "BRL" }) as never);
  const now = at(16, "08:00");
  await service.accrueProcess(tenantId, process.id, now);
  const discounted = (await charges.listCharges({ tenantId, processId: process.id })).find((line) => line.kind === "DAILY" && line.refDate === "2026-12-13");
  assert.ok(discounted);
  await service.createManual(actor, process.id, { kind: "ADJUSTMENT", unit_amount: "10.00", total_amount: "-10.00",
    adjustment_of_charge_id: discounted.id, description: "Desconto autorizado" });
  const preview = await service.getSettlementPreview(actor, process.id, now);
  const settled = await service.settle(actor, process.id, { account_id: account.id, payment_method: "pix", amount: preview.amount,
    client_action_id: randomUUID(), occurred_at: now.toISOString() }, now);
  assert.equal(settled.kind, "settlement");
  const receipt = settled.receipt;
  if (receipt.version !== 2) throw new Error("versão inesperada");
  const cents = (value: string) => Math.round(Number(value) * 100);
  const line = receipt.lines.find((item) => item.refDate === "2026-12-13");
  assert.deepEqual([line?.quantity, line?.unitAmount, line?.amount], ["1.00", "50.00", "40.00"]);
  assert.ok(receipt.lines.every((item) => item.kind === "DAILY" && item.description === undefined));
  assert.ok(receipt.lines.filter((item) => item !== line).every((item) => item.amount === item.unitAmount));
  assert.equal(receipt.lines.reduce((sum, item) => sum + cents(item.amount), 0), cents(receipt.amount));
});
