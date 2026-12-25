import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";
import { InventoryController } from "../src/modules/inventory/inventory.controller.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/inventory.repository.js";
import { InventoryService } from "../src/modules/inventory/inventory.service.js";

const actor = { tenantId: "550e8400-e29b-41d4-a716-446655440001", userId: "550e8400-e29b-41d4-a716-446655440002" };

test("alcance resolvido antes de cada leitura do estoque", async () => {
  for (const [handler, method] of [["listItems", "listItems"], ["getItem", "getItem"], ["listMovements", "listMovements"], ["getMovement", "getMovement"]] as const) {
    let calls = 0;
    const service = { resolveCostsVisible: async () => { throw new Error("alcance indisponível"); }, [method]: async () => { calls++; return {}; } };
    const controller = new InventoryController(async () => service as unknown as InventoryService);
    const request = { tenantContext: actor, params: { itemId: "item", movementId: "mov" }, query: {} } as unknown as Request;
    await assert.rejects(controller[handler](request), /alcance indisponível/);
    assert.equal(calls, 0, `${handler} consultou antes do alcance`);
  }
});

test("troca para equipamento limpa preços persistidos em memória", async () => {
  const repo = new InMemoryInventoryRepository();
  const service = new InventoryService(repo);
  const item = await service.createItem(actor, { sku: "TESTE-1", name: "Item", unit: "un", itemType: "product", purchasePrice: 13.5, salePrice: 29.9 });
  assert.equal(item.purchasePrice, 13.5);
  assert.equal(item.salePrice, 29.9);
  await service.updateItem(actor, item.id, { itemType: "equipment", purchasePrice: null, salePrice: null });
  const stored = await repo.findItemById(actor.tenantId, item.id);
  assert.equal(stored?.itemType, "equipment");
  assert.equal(stored?.purchasePrice ?? null, null);
  assert.equal(stored?.salePrice ?? null, null);
});

test("pátio não apaga preço indiretamente ao mudar produto para equipamento", async () => {
  const repo = new InMemoryInventoryRepository();
  const full = new InventoryService(repo, { resolveCostsVisible: async () => true });
  const limited = new InventoryService(repo, { resolveCostsVisible: async () => false });
  const item = await full.createItem(actor, { sku: "TESTE-2", name: "Produto", unit: "un", itemType: "product", purchasePrice: 13.5, salePrice: 29.9 });
  await assert.rejects(limited.updateItem(actor, item.id, { itemType: "equipment" }), { statusCode: 403 });
  const stored = await repo.findItemById(actor.tenantId, item.id);
  assert.equal(stored?.itemType, "product");
  assert.equal(stored?.purchasePrice, 13.5);
  assert.equal(stored?.salePrice, 29.9);
});

test("equipamento limpa preços mesmo sem enviar as chaves de preço", async () => {
  const repo = new InMemoryInventoryRepository();
  const service = new InventoryService(repo);
  const item = await service.createItem(actor, { sku: "TESTE-3", name: "Produto", unit: "un", purchasePrice: 1, salePrice: 0 });
  await service.updateItem(actor, item.id, { itemType: "equipment" });
  const stored = await repo.findItemById(actor.tenantId, item.id);
  assert.equal(stored?.purchasePrice ?? null, null);
  assert.equal(stored?.salePrice ?? null, null);
});
