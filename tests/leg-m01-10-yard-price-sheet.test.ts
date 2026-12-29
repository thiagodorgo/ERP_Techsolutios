import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryYardPriceSheetService, resetYardPriceSheetRuntimeForTests } from "../src/modules/price-tables/yard-price-sheet.service.js";
import { YardPriceSheetError, type YardPriceSheetActorContext } from "../src/modules/price-tables/yard-price-sheet.types.js";
import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";

function actor(tenantId = randomUUID()): YardPriceSheetActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["price_tables:read", "price_tables:create", "price_tables:update"] };
}

function setup() {
  resetYardRuntimeForTests();
  resetYardPriceSheetRuntimeForTests();
  return createMemoryYardPriceSheetService();
}

// A planilha exige pátio da MESMA organização (FK composta no Postgres; lookup na memória — paridade).
async function yardOf(ctx: YardPriceSheetActorContext): Promise<string> {
  const yard = await criarPatioComFilial(createMemoryYardService(),
    { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["yard:create"] },
    { name: `Pátio ${randomUUID().slice(0, 6)}`, address: "Rua Sintética, 1" },
  );
  return yard.id;
}

test("B-LEG-M01-10 · cria planilha do pátio (normaliza categoria) e recupera com itens vazios", async () => {
  const service = setup();
  const ctx = actor();
  const sheet = await service.createSheet(ctx, { yardId: await yardOf(ctx), vehicleCategory: "carro_passeio" });
  assert.equal(sheet.vehicleCategory, "CARRO_PASSEIO");

  const found = await service.getSheet(ctx, sheet.id);
  assert.equal(found.id, sheet.id);
  assert.deepEqual(found.items, []);
});

test("B-LEG-M01-10 · planilha duplicada (mesmo pátio + categoria) → 409 duplicate_sheet", async () => {
  const service = setup();
  const ctx = actor();
  const yardId = await yardOf(ctx);
  await service.createSheet(ctx, { yardId, vehicleCategory: "MOTO" });
  await assert.rejects(
    () => service.createSheet(ctx, { yardId, vehicleCategory: "moto" }),
    (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 409 && error.reason === "duplicate_sheet",
  );
});

test("B-LEG-M01-10 · item com pricingMode VALUE e PERCENT e item duplicado → 409", async () => {
  const service = setup();
  const ctx = actor();
  const sheet = await service.createSheet(ctx, { yardId: await yardOf(ctx), vehicleCategory: "CARRO" });

  const diaria = await service.createItem(ctx, sheet.id, { name: "Diária", pricingMode: "VALUE", value: 120 });
  assert.equal(diaria.pricingMode, "VALUE");
  assert.equal(diaria.value, 120);

  const taxa = await service.createItem(ctx, sheet.id, { name: "Taxa administrativa", pricingMode: "percent", value: 10 });
  assert.equal(taxa.pricingMode, "PERCENT");
  assert.equal(taxa.value, 10);

  await assert.rejects(
    () => service.createItem(ctx, sheet.id, { name: "Diária", pricingMode: "VALUE", value: 5 }),
    (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 409 && error.reason === "duplicate_item",
  );
});

test("B-LEG-M01-10 · update de item troca nome/modo/valor", async () => {
  const service = setup();
  const ctx = actor();
  const sheet = await service.createSheet(ctx, { yardId: await yardOf(ctx), vehicleCategory: "CARRO" });
  const item = await service.createItem(ctx, sheet.id, { name: "Diária", pricingMode: "VALUE", value: 120 });

  const updated = await service.updateItem(ctx, item.id, { name: "Diária promocional", pricingMode: "PERCENT", value: 5 });
  assert.equal(updated.name, "Diária promocional");
  assert.equal(updated.pricingMode, "PERCENT");
  assert.equal(updated.value, 5);
});

test("B-LEG-M01-10 · pricingMode inválido → 400 invalid_pricing_mode", async () => {
  const service = setup();
  const ctx = actor();
  const sheet = await service.createSheet(ctx, { yardId: await yardOf(ctx), vehicleCategory: "CARRO" });
  await assert.rejects(
    () => service.createItem(ctx, sheet.id, { name: "X", pricingMode: "PERCENTUAL", value: 1 }),
    (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 400 && error.reason === "invalid_pricing_mode",
  );
});

test("B-LEG-M01-10 · isolamento: planilha de outro tenant → 404", async () => {
  const service = setup();
  const owner = actor();
  const sheet = await service.createSheet(owner, { yardId: await yardOf(owner), vehicleCategory: "CARRO" });
  const intruder = actor();
  await assert.rejects(
    () => service.getSheet(intruder, sheet.id),
    (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 404,
  );
  await assert.rejects(
    () => service.createItem(intruder, sheet.id, { name: "X", pricingMode: "VALUE", value: 1 }),
    (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 404,
  );
});
import { criarPatioComFilial } from "./helpers/yard-branch-memory-seed.js";
