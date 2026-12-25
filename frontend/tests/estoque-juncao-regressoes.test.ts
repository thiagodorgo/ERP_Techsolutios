import assert from "node:assert/strict";
import test from "node:test";
import { adaptInventoryItemsResponse, adaptInventoryItemResponse } from "../src/modules/inventory/inventory.adapter";
import { listInventoryItemsFromApi } from "../src/modules/inventory/inventory.service";

test("sem sinal explícito a lista e o detalhe não autorizam custo", () => {
  const item = { id: "item-1", sku: "T1", name: "Teste", avgCost: 123, purchasePrice: 321 };
  assert.equal(adaptInventoryItemsResponse({ data: { items: [item] } }).costsVisible, false);
  assert.equal(adaptInventoryItemResponse({ data: item })?.costsVisible, false);
  assert.equal(adaptInventoryItemsResponse({ data: { items: [], costsVisible: true } }).costsVisible, true);
});

test("erro de rede e mock vazio não autorizam custo", async () => {
  const old = globalThis.fetch;
  const mock = process.env.VITE_USE_MOCKS;
  try {
    process.env.VITE_USE_MOCKS = "false";
    globalThis.fetch = async () => { throw new Error("fora do ar"); };
    assert.equal((await listInventoryItemsFromApi({})).costsVisible, false);
    process.env.VITE_USE_MOCKS = "true";
    assert.equal((await listInventoryItemsFromApi({})).costsVisible, false);
  } finally {
    globalThis.fetch = old;
    if (mock === undefined) delete process.env.VITE_USE_MOCKS; else process.env.VITE_USE_MOCKS = mock;
  }
});
