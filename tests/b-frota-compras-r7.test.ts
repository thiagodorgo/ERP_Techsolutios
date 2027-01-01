import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";

import { attachAuthenticatedActor, signAccessToken } from "../src/modules/auth/index.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../src/modules/core-saas/middleware/tenant-context.middleware.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../src/modules/core-saas/routes/http.js";
import { InMemoryPurchaseOrderRepository } from "../src/modules/purchase-orders/purchase-order.repository.js";
import { createPurchaseOrderRouter } from "../src/modules/purchase-orders/purchase-order.routes.js";
import { PurchaseOrderService } from "../src/modules/purchase-orders/purchase-order.service.js";
import { InMemoryPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote.repository.js";
import { createPurchaseQuoteRouter } from "../src/modules/purchase-quotes/purchase-quote.routes.js";
import { PurchaseQuoteService } from "../src/modules/purchase-quotes/purchase-quote.service.js";
import { ApprovalController } from "../src/modules/work-orders/approval.controller.js";
import { getMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import {
  ApprovalService, createDefaultApprovalService, getApprovalAuditEventsForTests, resetApprovalRuntimeForTests,
} from "../src/modules/work-orders/approval.service.js";

const purchasePermissions: Permission[] = [
  "purchase_orders:read", "purchase_orders:create", "purchase_orders:update", "purchase_orders:approve",
  "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:approve", "work_orders:approve",
];

async function world(t: TestContext) {
  resetApprovalRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repository = getMemoryApprovalRepository();
  const scopes = new Map<string, PersistedUserAccessScope[]>();
  const approvals = new ApprovalService(repository, undefined, undefined, undefined, {
    listByUserForTenant: async (userId: string) => scopes.get(userId) ?? [],
  });
  const roles = new Map<string, Role>();
  const actor = (role: Role = "tenant_admin", yard?: string | null) => {
    const userId = randomUUID();
    roles.set(userId, role);
    scopes.set(userId, yard === null ? [] : yard ? [{ scope_type: "YARD", yard_id: yard }] : [{ scope_type: "ORGANIZATION" }]);
    return { tenantId, userId, roles: [role], permissions: purchasePermissions };
  };
  const deps = {
    resolveSupplier: async (_actor: unknown, id: string) => ({ id, name: "Fornecedor sintético" }),
    accessScopes: { listByUserForTenant: async (userId: string) => scopes.get(userId) ?? [] },
    resolveApprovals: async () => approvals,
  };
  const orderStore = new InMemoryPurchaseOrderRepository();
  const quoteStore = new InMemoryPurchaseQuoteRepository();
  const orders = new PurchaseOrderService(orderStore, deps);
  const quotes = new PurchaseQuoteService(quoteStore, deps);
  t.after(() => { orderStore.reset(); quoteStore.reset(); resetApprovalRuntimeForTests(); });

  const app = express();
  app.use(express.json(), attachAuthenticatedActor());
  const resolveAuthorization = async ({ userId }: { userId: string }) => ({
    source: "persistent_rbac" as const, roles: [roles.get(userId)!], permissions: purchasePermissions,
  });
  app.use(createPurchaseOrderRouter({ resolveService: async () => orders, resolveAuthorization }));
  app.use(createPurchaseQuoteRouter({ resolveService: async () => quotes, resolveAuthorization }));
  // A cotação precisa de concessões persistidas. A montagem de teste da porta genérica usa o mesmo
  // controller e os mesmos middlewares da rota, com um resolvedor de concessões sem banco.
  const approvalController = new ApprovalController(async () => approvals);
  for (const action of ["approve", "reject"] as const) {
    app.post(
      `/approvals/:approvalId/${action}`,
      tenantContextMiddleware,
      createPersistentRbacContextMiddleware({ resolveAuthorization }),
      requirePermission("work_orders:approve"),
      handleAsyncRoute(async (req, res) => {
        res.json(await approvalController[action](req));
      }),
    );
  }
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  await once(server, "listening");

  async function request(who: ReturnType<typeof actor>, path: string, body?: Record<string, unknown>) {
    const token = await signAccessToken({
      user_id: who.userId, tenant_id: who.tenantId, roles: who.roles, email: "teste@example.invalid",
    });
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  const purchaseBody = (unitValue: string | number = "19.90") => ({
    supplier_id: randomUUID(), yard_id: yardId, title: "Filtro", items: [
      { description: "Filtro", quantity: "2", unit_value: unitValue },
    ],
  });
  return { actor, approvals, orders, quotes, orderStore, quoteStore, repository, request, purchaseBody, tenantId };
}

const decisions = [["approve", {}, "approved"], ["reject", { reason: "Rever compra" }, "rejected"]] as const;

for (const [testId, type, route] of [
  ["R7-T1", "purchase_order", "purchase-orders"],
  ["R7-T2", "purchase_quote", "purchase-quotes"],
] as const) {
  test(`${testId} · criador recebe 403 pelas duas portas e a trilha registra as recusas`, async (t) => {
    const w = await world(t);
    const creator = w.actor();
    const sender = w.actor();
    const service = type === "purchase_order" ? w.orders : w.quotes;
    const store = type === "purchase_order" ? w.orderStore : w.quoteStore;
    const draft = await service.create(creator, w.purchaseBody());
    const submitted = await service.update(sender, draft.id, { status: "submitted" });
    const approvalId = submitted.approval_id;
    assert.ok(approvalId);
    const pending = await w.repository.findById(w.tenantId, approvalId);
    assert.equal(pending?.requestedByUserId, sender.userId);
    assert.equal(submitted.status, "submitted");
    assert.equal(submitted.requested_by, creator.userId);

    const expectedDecisions = [];
    for (const [action, body, decision] of decisions) {
      for (const path of [`/${route}/${draft.id}`, `/approvals/${approvalId}`]) {
        const actual = await w.request(creator, `${path}/${action}`, body);
        assert.equal(actual.status, 403, `${path}/${action}: ${JSON.stringify(actual.body)}`);
        assert.equal(actual.body.error.code, "APPROVAL_SELF_DECISION");
        assert.equal(actual.body.error.reason, "self_decision");
        assert.deepEqual(await store.findById(w.tenantId, draft.id), submitted);
        assert.deepEqual(await w.repository.findById(w.tenantId, approvalId), pending);
        expectedDecisions.push(decision);
      }
    }

    const events = getApprovalAuditEventsForTests().filter((event) => event.approvalId === approvalId);
    assert.deepEqual(events.map(({ action }) => action), [
      "approval.requested", ...expectedDecisions.map(() => "approval.self_decision_denied"),
    ]);
    assert.deepEqual(events.slice(1).map(({ actorId, entityType, entityId, outcome, metadata }) => ({
      actorId, entityType, entityId, outcome, reason: metadata.reason, decision: metadata.decision,
    })), expectedDecisions.map((decision) => ({
      actorId: creator.userId, entityType: type, entityId: draft.id, outcome: "denied", reason: "self_decision", decision,
    })));
  });
}

test("R7-T3 · enviador continua recusado e terceiro com alçada aprova", async (t) => {
  const w = await world(t);
  const creator = w.actor();
  const sender = w.actor();
  const approver = w.actor();
  for (const [service, route] of [[w.orders, "purchase-orders"], [w.quotes, "purchase-quotes"]] as const) {
    const draft = await service.create(creator, w.purchaseBody());
    const submitted = await service.update(sender, draft.id, { status: "submitted" });
    const approvalId = submitted.approval_id;
    assert.ok(approvalId);
    const denial = await w.request(sender, `/approvals/${approvalId}/approve`, {});
    assert.equal(denial.status, 403, JSON.stringify(denial.body));
    assert.equal(denial.body.error.reason, "self_decision");
    assert.deepEqual(await service.get(approver, draft.id), submitted);
    const accepted = await w.request(approver, `/${route}/${draft.id}/approve`, {});
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.status, "approved");
    assert.equal((await w.repository.findById(w.tenantId, approvalId))?.decidedByUserId, approver.userId);
  }
});

test("R7-T4 · aprovação sem entidade de compra recebe 404 e segue pendente", async (t) => {
  const w = await world(t);
  const approver = w.actor();
  for (const entityType of ["purchase_order", "purchase_quote"] as const) {
    const pending = await w.approvals.request({
      tenantId: w.tenantId, entityType, entityId: randomUUID(), requestedByUserId: w.actor().userId,
      pendingReason: "Compra enviada para aprovação.",
    });
    const response = await w.request(approver, `/approvals/${pending.id}/approve`, {});
    assert.equal(response.status, 404, JSON.stringify(response.body));
    assert.equal(response.body.error.code, "APPROVAL_NOT_FOUND");
    assert.deepEqual(await w.repository.findById(w.tenantId, pending.id), pending);
  }
});

test("R7 · detalhe do pedido só oferece decisão a um terceiro financeiro ou administrador", async (t) => {
  const w = await world(t);
  const maker = w.actor();
  const sender = w.actor("finance");
  const manager = w.actor("manager");
  const finance = w.actor("finance");
  const administrator = w.actor();
  const order = await w.orders.create(maker, w.purchaseBody());
  await w.orders.update(sender, order.id, { status: "submitted" });

  for (const [actor, canDecide] of [[maker, false], [sender, false], [manager, false], [finance, true], [administrator, true]] as const) {
    const result = await w.request(actor, `/purchase-orders/${order.id}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.canDecide, canDecide, `alçada apresentada ao papel ${actor.roles[0]}`);
  }
  await w.orders.approve(administrator, order.id, {});
  const decided = await w.request(finance, `/purchase-orders/${order.id}`);
  assert.equal(decided.status, 200);
  assert.equal(decided.body.data.canDecide, false);
});

test("R7-T5 · pedido valida dinheiro decimal antes de gravar", async (t) => {
  const w = await world(t);
  const buyer = w.actor();
  const invalid = await w.request(buyer, "/purchase-orders", w.purchaseBody(19.9));
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));
  assert.equal(invalid.body.error.reason, "money_must_be_string");
  assert.equal((await w.orders.list(buyer, {})).total, 0);
});

test("R7-T5 · detalhe e lista de pedidos respeitam o alcance de leitura", async (t) => {
  const w = await world(t);
  const buyer = w.actor();
  const local = w.actor("manager", randomUUID());
  const noReach = w.actor("manager", null);
  const draft = await w.orders.create(buyer, w.purchaseBody());
  for (const actor of [local, noReach]) {
    const detail = await w.request(actor, `/purchase-orders/${draft.id}`);
    const missing = await w.request(actor, `/purchase-orders/${randomUUID()}`);
    assert.equal(detail.status, 404, JSON.stringify(detail.body));
    assert.deepEqual(detail, missing);
    assert.equal((await w.orders.list(actor, {})).total, 0);
  }
});

test("R7-T4 · resolvedor de alcance ausente preserva o 503 defensivo", async (t) => {
  const w = await world(t);
  const pending = await w.approvals.request({
    tenantId: w.tenantId, entityType: "purchase_order", entityId: randomUUID(), requestedByUserId: w.actor().userId,
    pendingReason: "Compra enviada para aprovação.",
  });
  await assert.rejects(
    () => new ApprovalService(w.repository).approve(w.actor("field_technician"), pending.id, {}),
    { statusCode: 503, reason: "scope_resolver_unavailable" },
  );
  assert.deepEqual(await w.repository.findById(w.tenantId, pending.id), pending);
});
