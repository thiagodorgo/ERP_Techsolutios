import assert from "node:assert/strict";
import test from "node:test";

import { createProviderReconciliationPlatformRouter } from "../src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.js";
import { InMemoryProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationError, ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";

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
