import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";

// Conferência: validar lista de pedidos e cotações e resolução única do alcance.
test("C01 lista heterogênea preserva compras autorizadas com uma resolução do alcance", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const repository = new InMemoryApprovalRepository();
  let reads = 0;
  const service = new ApprovalService(repository, undefined, undefined, undefined, {
    listByUserForTenant: async () => { reads++; return [{ scope_type: "ORGANIZATION" }]; },
  });
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: ["work_orders:read", "purchase_orders:read", "purchase_quotes:read"] };
  const expected: string[] = [];
  for (const entityType of ["purchase_order", "purchase_quote"] as const) {
    const entityId = randomUUID();
    repository.setPurchaseCreator(tenantId, entityType, entityId, randomUUID(), randomUUID());
    const approval = await service.request({ tenantId, entityType, entityId, requestedByUserId: randomUUID(), pendingReason: "Compra sintética" });
    expected.push(approval.id);
  }
  const rows = await service.listPending(actor);
  assert.deepEqual(rows.map(row => row.id).sort(), expected.sort());
  assert.equal(reads, 1, "uma resolução do alcance por lista");
});
