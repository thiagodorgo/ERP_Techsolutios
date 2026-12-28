import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import express from "express";

import { createProviderReconciliationPlatformRouter } from "../src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.js";
import { PrismaProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.prisma.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import {
  createDefaultProviderReconciliationService,
  ProviderReconciliationError,
  ProviderReconciliationService,
  resetProviderReconciliationRuntimeForTests,
} from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";

test("T-TAR-06 fila listada com read e decisao com settle; segunda decisao recusada sem efeito monetario", async () => {
  const repository = new InMemoryProviderReconciliationRepository();
  const service = new ProviderReconciliationService(repository, () => new Date("2030-01-02T00:00:00.000Z"));
  const opened = await service.recordFeeDifference({
    ledgerId: "10000000-0000-4000-8000-000000000001",
    provider: "stripe",
    tenantId: "20000000-0000-4000-8000-000000000001",
    yardId: "30000000-0000-4000-8000-000000000001",
    intentId: "40000000-0000-4000-8000-000000000001",
    expectedProviderFeeCents: 366,
    actualProviderFeeCents: null,
  });
  assert.equal(opened?.status, "OPEN");
  const updated = await service.recordFeeDifference({
    ledgerId: opened!.ledgerId,
    provider: "stripe",
    tenantId: opened!.tenantId,
    yardId: opened!.yardId,
    intentId: opened!.intentId,
    expectedProviderFeeCents: 366,
    actualProviderFeeCents: 367,
  });
  assert.equal(updated?.id, opened?.id, "ausencia seguida de divergencia atualiza a unica pendencia do ledger");
  assert.equal((await service.list()).length, 1);
  const closed = await service.decide(opened!.id, "50000000-0000-4000-8000-000000000001", "Conferido no extrato do provedor.");
  assert.deepEqual([closed.status, closed.decisionNote], ["CLOSED", "Conferido no extrato do provedor."]);
  await assert.rejects(
    service.decide(opened!.id, "50000000-0000-4000-8000-000000000001", "Tentar fechar de novo."),
    (error: unknown) => error instanceof ProviderReconciliationError && error.code === "reconciliation_already_closed",
  );

  const router = createProviderReconciliationPlatformRouter() as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: { platformPermission?: string } }> } }> };
  const gates = new Map(router.stack.flatMap((layer) => layer.route ? [[layer.route.path, layer.route.stack.map((item) => item.handle.platformPermission).find(Boolean)]] : []));
  assert.equal(gates.get("/reconciliations"), "platform:billing:read");
  assert.equal(gates.get("/reconciliations/:id"), "platform:billing:read");
  assert.equal(gates.get("/reconciliations/:id/decision"), "platform:billing:settle");
});

async function mountQueue(t: TestContext) {
  resetProviderReconciliationRuntimeForTests();
  t.after(resetProviderReconciliationRuntimeForTests);
  const service = await createDefaultProviderReconciliationService();
  const app = express();
  const root = "/api/v1/platform/billing";
  app.use(root, createProviderReconciliationPlatformRouter());
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    service,
    get: (query = "") => fetch(`http://127.0.0.1:${address.port}${root}/reconciliations${query}`, {
      headers: {
        "x-role": "platform_admin",
        "x-user-id": randomUUID(),
        "x-tenant-id": randomUUID(),
        "x-permissions": "platform:billing:read",
      },
    }),
  };
}

test("T-FILA-01 GET filtra a interseção de organização e estado e mantém a fila global", async (t) => {
  const { service, get } = await mountQueue(t);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  async function seed(tenantId: string, status: "OPEN" | "CLOSED") {
    const row = await service.recordFeeDifference({
      ledgerId: randomUUID(), provider: "stripe", tenantId, yardId: randomUUID(), intentId: randomUUID(),
      expectedProviderFeeCents: 366, actualProviderFeeCents: null,
    });
    assert.ok(row);
    if (status === "CLOSED") await service.decide(row.id, randomUUID(), "Conferido no extrato.");
    return [row.id, tenantId, status];
  }
  const openA = await seed(tenantA, "OPEN");
  const closedA = await seed(tenantA, "CLOSED");
  const openB = await seed(tenantB, "OPEN");
  const closedB = await seed(tenantB, "CLOSED");

  for (const [query, expected] of [
    [`?tenant_id=${tenantA}&status=OPEN`, [openA]],
    [`?tenant_id=${tenantB}&status=CLOSED`, [closedB]],
    [`?tenant_id=${tenantA.toUpperCase()}`, [openA, closedA]],
    ["?status=CLOSED", [closedA, closedB]],
    [`?tenant_id=${randomUUID()}`, []],
    ["", [openA, closedA, openB, closedB]],
  ] as const) {
    const response = await get(query);
    assert.equal(response.status, 200);
    const body = await response.json() as { data: Array<{ id: string; tenantId: string; status: string }> };
    assert.deepEqual(body.data.map(({ id, tenantId, status }) => [id, tenantId, status]).sort(), [...expected].sort(), query);
  }
});

test("T-FILA-02 GET rejeita filtros inválidos e repetidos sem consultar a fila", async (t) => {
  const { get } = await mountQueue(t);
  const list = t.mock.method(InMemoryProviderReconciliationRepository.prototype, "list");
  const tenant = randomUUID();
  const results = [];
  const invalid = [
    ["?tenant_id=inválido", "invalid_tenant_id"],
    ["?tenant_id=", "invalid_tenant_id"],
    [`?tenant_id=${tenant}&tenant_id=${tenant}`, "invalid_tenant_id"],
    ["?status=PENDING", "invalid_status"],
    ["?status=open", "invalid_status"],
    ["?status=", "invalid_status"],
    ["?status=OPEN&status=CLOSED", "invalid_status"],
  ];
  for (const [query] of invalid) {
    const response = await get(query);
    const body = await response.json() as { error?: { code: string } };
    results.push([response.status, body.error?.code]);
  }
  assert.deepEqual(
    { responses: results, listCalls: list.mock.callCount() },
    { responses: invalid.map(([, code]) => [400, code]), listCalls: 0 },
  );
});

test("T-FILA-03 Prisma recebe os dois predicados e preserva a ordem da fila", async (t) => {
  const tenantId = randomUUID();
  const findMany = t.mock.fn(async (_query: Prisma.BillingProviderReconciliationFindManyArgs) => []);
  const setContext = t.mock.fn(async (_sql: TemplateStringsArray, _tenantId: string) => 0);
  const tx = { $executeRaw: setContext, billingProviderReconciliation: { findMany } };
  const prisma = {
    billingProviderReconciliation: { findMany },
    $transaction: (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
  await new PrismaProviderReconciliationRepository(prisma).list({ tenantId, status: "OPEN" });
  assert.deepEqual(setContext.mock.calls.map(({ arguments: [, scope] }) => scope), [tenantId]);
  assert.deepEqual(findMany.mock.calls.map(({ arguments: args }) => args), [[{
    where: { tenant_id: tenantId, status: "OPEN" },
    orderBy: [{ opened_at: "desc" }, { id: "asc" }],
  }]]);
});
