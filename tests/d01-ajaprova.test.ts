import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryApprovalRepository, readMemoryApprovalAudit } from "../src/modules/work-orders/approval.repository.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryPurchaseOrderRepository } from "../src/modules/purchase-orders/purchase-order.repository.js";
import { InMemoryPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { ApprovalActorContext } from "../src/modules/work-orders/approval.types.js";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { attachAuthenticatedActor, signAccessToken } from "../src/modules/auth/index.js";
import { createWorkOrderRouter } from "../src/modules/work-orders/work-order.routes.js";

for (const entityType of ["purchase_order", "purchase_quote"] as const) {
  for (const role of ["tenant_admin", "finance", "group"] as const) {
    for (const yard of ["own", "other", "none"] as const) {
      for (const action of ["list", "get", "approve", "reject"] as const) {
        test(`T-${entityType}-${role}-${yard}-${action}`, async () => {
          const tenantId = randomUUID();
          const userId = randomUUID();
          const yardId = randomUUID();
          const repo = new InMemoryApprovalRepository();
          const service = new ApprovalService(repo);
          const store = entityType === "purchase_order" ? new InMemoryPurchaseOrderRepository(repo) : new InMemoryPurchaseQuoteRepository(repo);
          const document = await store.create({ tenantId, supplierId: randomUUID(), supplierName: "Fornecedor sintético", vehicleId: randomUUID(), yardId: yard === "none" ? null : yard === "own" ? yardId : randomUUID(), title: "Compra sintética", notes: null, requestedBy: randomUUID(), items: [{ description: "Peça", quantity: "1", unitValue: "10", inventoryItemId: null, partNumber: null }] });
          await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: role === "group" ? [{ scopeType: "ORGANIZATION", resourceId: null }] : [{ scopeType: "YARD", resourceId: yardId }] });
          const actor: ApprovalActorContext = { tenantId, userId, roles: [role === "group" ? "tenant_admin" : role], permissions: ["purchase_orders:read", "purchase_quotes:read", "purchase_quotes:approve"] };
          const pending = await service.request({ tenantId, entityType, entityId: document.id, requestedByUserId: document.requested_by, pendingReason: "Compra" });
          const allowed = role === "group" || yard === "own";
          if (action === "list") {
            assert.deepEqual((await service.listPending(actor)).map(row => row.id), allowed ? [pending.id] : []);
            return;
          }
          const call = () => action === "get" ? service.get(actor, pending.id) : action === "approve" ? service.approve(actor, pending.id, {}) : service.reject(actor, pending.id, { reason: "Recusada" });
          const auditBefore = readMemoryApprovalAudit().length;
          if (!allowed) {
            await assert.rejects(call, { statusCode: 404, code: "APPROVAL_NOT_FOUND", reason: "not_found", message: "Approval was not found." });
            assert.equal((await repo.findById(tenantId, pending.id))?.status, "pending_approval");
            assert.equal(readMemoryApprovalAudit().length, auditBefore);
          } else if (entityType === "purchase_quote" && role === "finance" && action !== "get") {
            await assert.rejects(call, { statusCode: 403, reason: "purchase_quote_spending_limit_required" });
          } else {
            assert.equal((await call()).status, action === "get" ? "pending_approval" : action === "approve" ? "approved" : "rejected");
          }
        });
      }
    }
  }
}

test("T-REST lista, detalhe e decisões usam o pátio do documento; contagem e avisos", async (t) => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const repo = new InMemoryApprovalRepository();
  const notices: unknown[] = [];
  const { createMemoryNotificationService } = await import("../src/modules/notifications/notification.service.js");
  const notifications = createMemoryNotificationService();
  const create = notifications.createNotification.bind(notifications);
  notifications.createNotification = async (input) => { notices.push(input); return create(input); };
  const service = new ApprovalService(repo, notifications);
  const yardId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
  const app = express();
  app.use(express.json(), attachAuthenticatedActor());
  app.use(createWorkOrderRouter(undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, "listening");
  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, roles: ["tenant_admin"], email: "sintetico@example.invalid" });
  const call = async (path: string, body?: object) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/approvals/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  for (const entityType of ["purchase_order", "purchase_quote"] as const) {
    for (const yard of [yardId, randomUUID(), null]) {
      const store = entityType === "purchase_order" ? new InMemoryPurchaseOrderRepository(repo) : new InMemoryPurchaseQuoteRepository(repo);
      const document = await store.create({ tenantId, supplierId: randomUUID(), supplierName: "Fornecedor", vehicleId: randomUUID(), yardId: yard, title: "Compra", notes: null, requestedBy: randomUUID(), items: [] });
      for (const action of ["approve", "reject"] as const) {
        const approval = await service.request({ tenantId, entityType, entityId: document.id, requestedByUserId: document.requested_by, pendingReason: "Compra" });
        const allowed = yard === yardId;
        const list = await call("pending");
        assert.equal(list.status, 200);
        assert.equal(list.body.data.length, allowed ? 1 : 0, "badge/contagem recebe somente linhas visíveis");
        const detail = await call(approval.id);
        const absent = await call(randomUUID());
        assert.equal(detail.status, allowed ? 200 : 404);
        if (!allowed) assert.deepEqual(detail.body, absent.body);
        const before = notices.length;
        const result = await call(`${approval.id}/${action}`, { reason: "Recusada" });
        assert.equal(result.status, allowed ? 200 : 404, JSON.stringify(result.body));
        assert.equal(notices.length, before + (allowed ? 1 : 0));
        if (!allowed) {
          assert.deepEqual(result.body, absent.body);
          // Tira somente a fixture já testada da fila para medir a próxima contagem.
          await repo.decide({ tenantId, approvalId: approval.id, actorUserId: randomUUID(), decision: "rejected", reason: "Limpeza lógica da fixture" });
        }
      }
    }
  }
});

for (const entityType of ["purchase_order", "purchase_quote"] as const) {
  test(`T-${entityType}-patio-atual-sem-grant-e-documento-ausente`, async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const yardId = randomUUID();
    const repo = new InMemoryApprovalRepository();
    const service = new ApprovalService(repo);
    const store = entityType === "purchase_order" ? new InMemoryPurchaseOrderRepository(repo) : new InMemoryPurchaseQuoteRepository(repo);
    const document = await store.create({ tenantId, supplierId: randomUUID(), supplierName: "Fornecedor", vehicleId: null, yardId, title: "Compra", notes: null, requestedBy: randomUUID(), items: [] });
    const actor: ApprovalActorContext = { tenantId, userId, roles: ["tenant_admin"], permissions: ["purchase_orders:read", "purchase_quotes:read"] };
    const pending = await service.request({ tenantId, entityType, entityId: document.id, requestedByUserId: document.requested_by, pendingReason: "Compra" });
    await assert.rejects(() => service.get(actor, pending.id), { statusCode: 404 });
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
    assert.equal((await service.get(actor, pending.id)).id, pending.id);
    await store.updateDraft({ tenantId, id: document.id, yardId: randomUUID() }, new Date());
    await assert.rejects(() => service.get(actor, pending.id), { statusCode: 404 });
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    assert.equal((await service.get(actor, pending.id)).id, pending.id);
    store.reset();
    await assert.rejects(() => service.get(actor, pending.id), { statusCode: 404 });
  });
}
