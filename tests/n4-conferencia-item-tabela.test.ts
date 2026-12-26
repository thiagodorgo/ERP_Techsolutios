import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { resolveCheckedItem, CheckedItemPriceChangedError } from "../src/modules/release/legacy-billed-period-check-item.js";
import type { AccrualContext } from "../src/modules/charging/charge.types.js";
import type { ServiceCatalog } from "../src/modules/service-catalog/service-catalog.types.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const tenantId = randomUUID(), processId = randomUUID(), serviceId = randomUUID(), profileId = randomUUID();
const enteredAt = new Date("2026-06-10T17:30:00Z");
const context = { tenantId, processId, enteredAt, timezone: "America/Sao_Paulo", scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", branchId: "current-branch", entryBranchId: "entry-branch", vehicleCategory: "MOTO", suspensions: [] } as AccrualContext;
const service = { id: serviceId, tenantId, name: "Serviço de teste", isActive: true, status: "active", freeAllowance: 1, quantityCap: 7, requiresDestination: false, createdAt: enteredAt, updatedAt: enteredAt } as ServiceCatalog;
const tariff = { id: randomUUID(), tenantId, serviceCatalogId: serviceId, priceTableId: randomUUID(), unitPrice: 45, currency: "BRL", billingMode: "DISTANCE", isActive: true, status: "active", origin: "test", createdAt: enteredAt, updatedAt: enteredAt } as Tariff;
const item = { serviceCatalogId: serviceId, quantity: "2", seenUnitPriceCents: 4500 };
const base = { tenantId, processId, profileId, context, enteredAt, actorId: randomUUID(), now: enteredAt };
const ports = { findService: async () => service, resolveTariff: async () => tariff };
const reason = (value: string, status: number) => (error: unknown) => (error as {reason: string; statusCode: number}).reason === value && (error as {statusCode: number}).statusCode === status;

test("resolve serviço e preço na entrada, filial de entrada e categoria; preserva termos", async () => {
  let seen: any;
  const resolved = await resolveCheckedItem(item, base, { ...ports, resolveTariff: async (input) => { seen = input; return tariff; } });
  assert.deepEqual([seen.date, seen.branchId, seen.vehicleCategory, seen.scope], [enteredAt, "entry-branch", "MOTO", "PUBLIC_AGREEMENT"]);
  assert.deepEqual([resolved.kind, resolved.serviceCatalogId, resolved.tariffId, resolved.billingMode, resolved.informedQuantity, resolved.unitAmount, resolved.franchise, resolved.itemCap], ["ADDITIONAL", serviceId, tariff.id, "DISTANCE", "2", "45.00", 1, 7]);
});
test("serviço do perfil vira reboque", async () => {
  const result = await resolveCheckedItem(item, base, { ...ports, findService: async () => ({...service, custodyProfileId: profileId}) });
  assert.equal(result.kind, "REMOVAL");
});
test("serviço ausente, estrangeiro ou inativo não é revelado", async () => {
  for (const result of [undefined, {...service, tenantId: randomUUID()}, {...service, isActive: false}, {...service, status: "inactive"}]) {
    await assert.rejects(resolveCheckedItem(item, base, {...ports, findService: async () => result}), reason("service_not_found", 404));
  }
});
test("tarifa ausente e modos de valor livre ou diária são recusados", async () => {
  await assert.rejects(resolveCheckedItem(item, base, {...ports, resolveTariff: async () => undefined}), reason("no_current_tariff", 422));
  for (const billingMode of ["AMOUNT", "DAILY", undefined] as const) {
    await assert.rejects(resolveCheckedItem(item, base, {...ports, resolveTariff: async () => ({...tariff, billingMode})}), reason("billing_mode_not_allowed", 422));
  }
});
test("preço visto diferente recusa com o preço atual em centavos", async () => {
  await assert.rejects(resolveCheckedItem({...item, seenUnitPriceCents: 4400}, base, ports), (error: unknown) => error instanceof CheckedItemPriceChangedError && error.statusCode === 409 && error.currentUnitPriceCents === 4500);
});
test("modo UNIT não aceita quantidade diferente de um", async () => {
  await assert.rejects(resolveCheckedItem(item, base, {...ports, resolveTariff: async () => ({...tariff, billingMode: "UNIT"})}), reason("unit_quantity_invalid", 422));
  assert.equal((await resolveCheckedItem({...item, quantity: "1.00"}, base, {...ports, resolveTariff: async () => ({...tariff, billingMode: "UNIT"})})).informedQuantity, "1.00");
});

test("edição concorrente é relida depois da trava, com preço atual", async () => {
  let current = tariff;
  let locks = 0;
  const changing = { ...ports, resolveTariff: async () => current, lockTariff: async () => { locks++; current = { ...tariff, unitPrice: 80 }; } };
  await assert.rejects(resolveCheckedItem(item, base, changing), (error: unknown) => error instanceof CheckedItemPriceChangedError && error.currentUnitPriceCents === 8000);
  assert.equal(locks, 1);
});

test("total além da coluna recusa antes do banco, sem rejeitar valor limitado pelo teto", async () => {
  const huge = { ...item, quantity: "9999999999.99" };
  await assert.rejects(resolveCheckedItem(huge, base, { ...ports, findService: async () => ({ ...service, quantityCap: undefined, freeAllowance: undefined }) }), reason("item_total_out_of_range", 422));
  const capped = await resolveCheckedItem(huge, base, ports);
  assert.equal(capped.informedQuantity, "9999999999.99");
});
