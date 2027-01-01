import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

import { CycleCountController } from "../src/modules/inventory/cycle-count.controller.js";
import { InMemoryCycleCountRepository } from "../src/modules/inventory/cycle-count.repository.js";
import { CycleCountService } from "../src/modules/inventory/cycle-count.service.js";
import type { CycleCountActorContext } from "../src/modules/inventory/cycle-count.types.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/inventory.repository.js";
import { MemoryInventoryUnitOfWork } from "../src/modules/inventory/inventory-uow.js";
import { adaptCycleCountResponse, adaptCycleCountsResponse, getCycleCountStatusLabel, isCycleCountEditable } from "../frontend/src/modules/inventory/cycle-counts.adapter.js";
import { cancelCycleCount, listCycleCountsFromApi } from "../frontend/src/modules/inventory/cycle-counts.service.js";

function harness() {
  const repository = new InMemoryCycleCountRepository();
  const inventory = new InMemoryInventoryRepository();
  const service = new CycleCountService(repository, inventory, new MemoryInventoryUnitOfWork(inventory, repository));
  const controller = new CycleCountController(async () => service);
  const actor: CycleCountActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["inventory"], permissions: ["cycle_counts:read"] };
  const request = (query: Record<string, unknown>) => ({ tenantContext: actor, query }) as unknown as Request;
  const seed = (abcClass?: "A" | "B" | "C") => repository.createSession({
    tenantId: actor.tenantId, abcClass,
    entries: [{ itemId: randomUUID(), systemQuantity: 5 }, { itemId: randomUUID(), systemQuantity: 7 }],
  });
  return { repository, service, controller, actor, request, seed };
}

test("T-PARES-01: filtro ABC da chamada da tela chega ao servidor antes da paginação", async (t) => {
  const h = harness();
  const a = await h.seed("A");
  await h.seed("B");
  await h.seed();
  t.mock.method(globalThis, "fetch", async (input: string | URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    assert.equal(url.pathname.endsWith("/cycle-counts"), true);
    assert.equal(init?.method, "GET");
    assert.equal(url.searchParams.get("abc_class"), "A");
    const result = await h.controller.list(h.request(Object.fromEntries(url.searchParams)));
    return Response.json(result.body);
  });
  const result = await listCycleCountsFromApi({ token: "fixture", tenantId: h.actor.tenantId }, { abcClass: "A", limit: 1 });
  assert.equal(result.source, "api");
  assert.deepEqual(result.items.map(({ id }) => id), [a.id]);
  assert.equal(result.pagination.total, 1);
  const unfiltered = await h.service.list(h.actor, { limit: 10 });
  assert.equal(unfiltered.total, 3);
});

test("T-PARES-02: resposta real da lista preserva progresso, inclusive quantidade zero", async () => {
  const h = harness();
  const session = await h.seed("B");
  await h.repository.recordEntryCount({ tenantId: h.actor.tenantId, cycleCountId: session.id, entryId: session.entries[0].id, countedQuantity: 0 });
  const response = await h.controller.list(h.request({}));
  const [row] = adaptCycleCountsResponse(response.body).items;
  assert.equal(row.totalCount, 2);
  assert.equal(row.countedCount, 1);
  assert.deepEqual(row.entries, [], "a lista continua sendo um resumo");
});

test("T-PARES-03: estado fechando do servidor é apresentado sem virar aberta e permite retomar", async () => {
  const h = harness();
  const session = await h.seed("C");
  await h.repository.beginClose(h.actor.tenantId, session.id);
  const { toCycleCountDto } = await import("../src/modules/inventory/cycle-count.dto.js");
  const current = await h.repository.findSessionWithEntries(h.actor.tenantId, session.id);
  assert.ok(current);
  const row = adaptCycleCountResponse({ data: toCycleCountDto(current) });
  assert.ok(row);
  assert.equal(row.status, "fechando");
  assert.equal(getCycleCountStatusLabel(row.status), "Fechando");
  assert.equal(isCycleCountEditable(row.status), true);
  assert.equal(isCycleCountEditable("concluida"), false);
  assert.equal(isCycleCountEditable("cancelada"), false);
});

test("T-PARES-04: classe combina com situação, aceita o alias e rejeita classe inválida", async () => {
  const h = harness();
  await h.seed("A");
  const closing = await h.seed("A");
  await h.seed("B");
  await h.repository.beginClose(h.actor.tenantId, closing.id);
  const result = await h.service.list(h.actor, { abcClass: "a", status: "fechando", limit: 1, offset: 0 });
  assert.equal(result.total, 1);
  assert.deepEqual(result.items.map(({ id }) => id), [closing.id]);
  await assert.rejects(h.service.list(h.actor, { abc_class: "D" }), { reason: "invalid_abc_class" });
});

test("T-PARES-05: resumo de cancelar conserva as entradas que a gaveta apresenta", async (t) => {
  const h = harness();
  const session = await h.seed("B");
  await h.repository.recordEntryCount({ tenantId: h.actor.tenantId, cycleCountId: session.id, entryId: session.entries[0].id, countedQuantity: 0 });
  const { toCycleCountDto } = await import("../src/modules/inventory/cycle-count.dto.js");
  const current = await h.repository.findSessionWithEntries(h.actor.tenantId, session.id);
  assert.ok(current);
  const previous = adaptCycleCountResponse({ data: toCycleCountDto(current) });
  assert.ok(previous);
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(String(input).endsWith(`/cycle-counts/${session.id}/cancel`), true);
    assert.equal(init?.method, "POST");
    const request = h.request({});
    request.params = { cycleCountId: session.id };
    const response = await h.controller.cancel(request);
    return Response.json({ data: response.data });
  });
  const row = await cancelCycleCount({ token: "fixture", tenantId: h.actor.tenantId }, session.id, previous.entries);
  assert.ok(row);
  assert.equal(row.status, "cancelada");
  assert.equal(row.entries.length, 2);
  assert.equal(row.totalCount, 2);
  assert.equal(row.countedCount, 1);
  const persisted = await h.repository.findSessionWithEntries(h.actor.tenantId, session.id);
  assert.equal(persisted?.entries.length, 2);
});
