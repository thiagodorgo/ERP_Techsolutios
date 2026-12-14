// B-LEG-M13-08 fatia 08b (plano-B-LEG-M13-08.md §5, §9) — T-08B-01: o ranking de consumo REUTILIZA a janela e a
// fonte da classificação ABC (365 dias; saídas "saida"/"consumo" de itens ativos; custo = unit_cost ?? avg_cost)
// e DESEMPATA por SKU e id (valor DESC → sku ASC → id ASC). Sem consumo no período → fora do ranking (vazio honesto).
//
// As classes ABC esperadas são CALCULADAS À MÃO sobre o total Σ=2300 (cumulativo ANTES: 0%→A, 43,48%→A, 86,96%→B,
// 93,48%→B, 96,52%→C, 98,70%→C) — nunca derivadas de `classifyAbc` no teste: é isso que deixa a mutação M03
// (inversão do comparador de consumo) matar este teste (sob M03 tudo vira classe A).
//
// Vermelho-controle na base (69ab4d961): `listConsumptionRanking` não existe no serviço — TypeError na 1ª chamada.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryInventoryRepository } from "../src/modules/inventory/inventory.repository.js";
import { InventoryService } from "../src/modules/inventory/inventory.service.js";
import type { InventoryActorContext, StockMovementType } from "../src/modules/inventory/inventory.types.js";

const DIA_MS = 86_400_000;

const ator = (tenantId: string): InventoryActorContext => ({
  tenantId,
  userId: randomUUID(),
  roles: ["manager"] as InventoryActorContext["roles"],
  permissions: ["inventory_items:read"] as InventoryActorContext["permissions"],
});

/** Semeia 8 itens na org A (6 com consumo, 1 só entrada, 1 só ajuste) + 1 item consumido na org B. */
async function semear() {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const repository = new InMemoryInventoryRepository();
  const service = new InventoryService(repository, { resolveActorOperatorProfile: async () => undefined });

  const novoItem = (tenantId: string, sku: string, name: string) =>
    repository.createItem({ tenantId, sku, name, unit: "un", minQuantity: 0 });
  const mov = (tenantId: string, itemId: string, type: StockMovementType, quantidadeSinalizada: number, unitCost?: number) =>
    repository.createMovement(
      unitCost === undefined
        ? { tenantId, itemId, type, quantidadeSinalizada }
        : { tenantId, itemId, type, quantidadeSinalizada, unitCost },
    );

  // MAT-001: saida 4 @100 + consumo 6 @100 → qty 10, valor 1000 (Σ e os DOIS tipos de saída).
  const m1 = await novoItem(tenantA, "MAT-001", "Parafuso");
  await mov(tenantA, m1.id, "entrada", 10, 2);
  await mov(tenantA, m1.id, "saida", -4, 100);
  await mov(tenantA, m1.id, "consumo", -6, 100);
  // MAT-002: valor IGUAL ao MAT-001 (1000) → empate desempata por SKU ASC.
  const m2 = await novoItem(tenantA, "MAT-002", "Porca");
  await mov(tenantA, m2.id, "entrada", 10, 2);
  await mov(tenantA, m2.id, "saida", -10, 100);
  // MAT-003: qty ≠ valor (30 × 5) para quantidade não se confundir com valor.
  const m3 = await novoItem(tenantA, "MAT-003", "Arruela");
  await mov(tenantA, m3.id, "entrada", 30, 2);
  await mov(tenantA, m3.id, "saida", -30, 5);
  // MAT-004: saída SEM unit_cost → custo vem do avg_cost (média móvel da entrada: 7) — mesma fonte da ABC.
  const m4 = await novoItem(tenantA, "MAT-004", "Fita");
  await mov(tenantA, m4.id, "entrada", 10, 7);
  await mov(tenantA, m4.id, "saida", -10);
  const m5 = await novoItem(tenantA, "MAT-005", "Óleo");
  await mov(tenantA, m5.id, "entrada", 5, 2);
  await mov(tenantA, m5.id, "saida", -5, 10);
  const m6 = await novoItem(tenantA, "MAT-006", "Vedante");
  await mov(tenantA, m6.id, "entrada", 6, 2);
  await mov(tenantA, m6.id, "consumo", -6, 5);
  // MAT-007 (só entrada) e MAT-008 (só ajuste) NÃO são consumo → fora do ranking.
  const m7 = await novoItem(tenantA, "MAT-007", "Graxa");
  await mov(tenantA, m7.id, "entrada", 10, 2);
  const m8 = await novoItem(tenantA, "MAT-008", "Estopa");
  await mov(tenantA, m8.id, "entrada", 10, 2);
  await mov(tenantA, m8.id, "ajuste", -4);
  // Org B — nunca aparece para o ator da org A.
  const z = await novoItem(tenantB, "OUT-999", "Alheio");
  await mov(tenantB, z.id, "entrada", 10, 2);
  await mov(tenantB, z.id, "saida", -10, 1000);

  return { service, atorA: ator(tenantA), atorB: ator(tenantB), agora: new Date() };
}

test("T-08B-01: ranking reutiliza a janela da ABC e desempata por SKU e id", async () => {
  const { service, atorA, atorB, agora } = await semear();

  // (1) Ranking completo: valor DESC, empate por SKU (MAT-001 antes de MAT-002, ambos 1000), posição = índice+1,
  // classes ABC à mão (M03 mata aqui), sem-consumo fora, sem vazamento entre tenants.
  const cheio = await service.listConsumptionRanking(atorA, {});
  assert.deepEqual(
    cheio.items.map((e) => ({
      sku: e.sku,
      name: e.name,
      qty: e.consumedQuantity,
      valor: e.consumedValue,
      abc: e.abcClass,
      pos: e.position,
    })),
    [
      { sku: "MAT-001", name: "Parafuso", qty: 10, valor: 1000, abc: "A", pos: 1 },
      { sku: "MAT-002", name: "Porca", qty: 10, valor: 1000, abc: "A", pos: 2 },
      { sku: "MAT-003", name: "Arruela", qty: 30, valor: 150, abc: "B", pos: 3 },
      { sku: "MAT-004", name: "Fita", qty: 10, valor: 70, abc: "B", pos: 4 },
      { sku: "MAT-005", name: "Óleo", qty: 5, valor: 50, abc: "C", pos: 5 },
      { sku: "MAT-006", name: "Vedante", qty: 6, valor: 30, abc: "C", pos: 6 },
    ],
  );
  assert.equal(cheio.limit, 20, "limit padrão do parseLimit");
  for (const entrada of cheio.items) assert.equal(typeof entrada.id, "string");

  // (2) MESMA janela/fonte da ABC: o recálculo oficial no mesmo instante vê o mesmo consumo
  // (Σ=2300 → A:2, B:2, C:4 — os dois sem consumo caem em C).
  const abc = await service.recalculateAbc(atorA, agora);
  assert.deepEqual(abc.summary, { A: 2, B: 2, C: 4 });

  // (3) Janela de 365 dias reutilizada (não inventada): +364d todo o consumo ainda conta; +366d nada conta.
  const dentro = await service.listConsumptionRanking(atorA, {}, new Date(agora.getTime() + 364 * DIA_MS));
  assert.equal(dentro.items.length, 6, "com now 364 dias à frente, a janela ainda cobre o consumo semeado");
  const fora = await service.listConsumptionRanking(atorA, {}, new Date(agora.getTime() + 366 * DIA_MS));
  assert.deepEqual(fora.items, [], "com now 366 dias à frente, o consumo saiu da janela de 365 dias");

  // (4) Limit: fatia preservando a ordem, posições a partir de 1; fora de 1-100 → 400 invalid_limit.
  const tres = await service.listConsumptionRanking(atorA, { limit: 3 });
  assert.deepEqual(
    tres.items.map((e) => ({ sku: e.sku, pos: e.position })),
    [
      { sku: "MAT-001", pos: 1 },
      { sku: "MAT-002", pos: 2 },
      { sku: "MAT-003", pos: 3 },
    ],
  );
  assert.equal(tres.limit, 3);
  for (const limite of [0, 101, "abc"]) {
    await assert.rejects(
      service.listConsumptionRanking(atorA, { limit: limite }),
      (erro: { statusCode?: number; code?: string; reason?: string }) =>
        erro.statusCode === 400 && erro.code === "INVENTORY_FILTER_INVALID" && erro.reason === "invalid_limit",
      `limit=${String(limite)} deve ser recusado com 400 invalid_limit`,
    );
  }

  // (5) Isolamento de tenant no serviço: o ator da org B vê só o próprio item.
  const b = await service.listConsumptionRanking(atorB, {});
  assert.deepEqual(
    b.items.map((e) => ({ sku: e.sku, qty: e.consumedQuantity, valor: e.consumedValue, abc: e.abcClass, pos: e.position })),
    [{ sku: "OUT-999", qty: 10, valor: 10000, abc: "A", pos: 1 }],
  );
});
