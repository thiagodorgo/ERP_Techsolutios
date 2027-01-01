import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { InMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import { mountMovements } from "../src/modules/financial-cash-sessions/yard-cash-movements.js";
import type { CashSessionTransaction } from "../src/modules/financial-cash-sessions/financial-cash-session.repository.js";

const canAccessYardCash = (keys: readonly string[]) => getMenuForCurrentUser({ tenantId: "org", roles: [], permissions: [...keys], enabledModules: ["patios"] }).some((item) => item.id === "patios.cash");

const permissions = (role: Role) => resolvePermissionsForRoles([role]);
const cashKeys = ["impound:read", "charging:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:financial_receipt_detail"];
for (const role of ["operator", "finance", "legacy_finance"] as const) {
  test(`T-01 ${role}: recebe e encontra o Caixa no menu`, () => {
    const keys = permissions(role);
    for (const key of cashKeys) assert.ok(keys.includes(key as never), `${role} precisa de ${key}`);
    assert.equal(canAccessYardCash(keys), true);
  });
  test(`T-02 ${role}: receber não concede estorno, isenção, desconto ou reabertura`, () => {
    for (const key of ["charging:reverse_settlement", "charging:create", "financial_period:reopen", "charging:cash_out", "damages:approve_discount"]) {
      assert.equal(permissions(role).includes(key as never), false, `${role}: ${key}`);
    }
  });
}
for (const role of ["legacy_yard_operator", "technician", "inventory", "field_dispatcher"] as const) {
  test(`T-03 ${role}: continua sem abrir e receber no Caixa`, () => {
    assert.equal(permissions(role).includes("charging:settle"), false);
    assert.equal(canAccessYardCash(permissions(role)), false);
  });
}
test("T-04 financeiro do pátio: Cheques e Contas", () => {
  for (const key of ["cheques:read", "screen:finance.cheques", "reports:money:read", "reports:read", "screen:reports.financialTitles"]) {
    assert.ok(permissions("legacy_finance").includes(key as never), key);
  }
});

test("T-10 cotação fail-closed: Financeiro com concessão explícita ainda aguarda limite", async () => {
  const repository = new InMemoryApprovalRepository();
  const service = new ApprovalService(repository);
  repository.setPurchaseCreator("org", "purchase_quote", "quote", "solicitante");
  const pending = await service.request({ tenantId: "org", entityType: "purchase_quote", entityId: "quote", requestedByUserId: "solicitante", pendingReason: "Compra" });
  const actor = { tenantId: "org", userId: "financeiro", roles: ["finance"], permissions: ["purchase_quotes:read", "purchase_quotes:approve"] } as const;
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await assert.rejects(() => service.approve(actor, pending.id, {}), { statusCode: 403, reason: "purchase_quote_spending_limit_required" });
  assert.equal((await repository.findById("org", pending.id))?.status, "pending_approval");
});

test("T-11 fechamento do dia: subtotais por pessoa e forma cobrem todas as páginas", async () => {
  const ctx = {
    sumDayByMethod: async () => new Map([["pix", 125n], ["card", 275n], ["cash", 300n]]),
    sumDayByPerson: async () => [
      { userId: "a", method: "pix", receivedCents: 125n },
      { userId: "a", method: "cash", receivedCents: 300n },
      { userId: "b", method: "card", receivedCents: 275n },
    ],
    findDayRows: async () => ({ rows: [], total: 3 }),
    findUserNames: async () => new Map([["a", "Pessoa A"], ["b", "Pessoa B"]]),
    findBoardRows: async () => [],
    sumSessionFlows: async () => new Map(),
  } as unknown as CashSessionTransaction;
  const result = await mountMovements(ctx, { tenantId: "org", userId: "a", roles: ["operator"], permissions: permissions("operator") }, { organizationWide: false, yardIds: ["yard"] }, { day: "2027-01-01", start: new Date("2027-01-01T03:00:00Z"), end: new Date("2027-01-02T03:00:00Z"), limit: 1, offset: 2 });
  assert.equal(result.totals.received, "7.00");
  const people = (result.totals as typeof result.totals & { byPerson?: unknown }).byPerson;
  assert.deepEqual(people, [
    { userId: "a", name: "Pessoa A", received: "4.25", byMethod: { cash: "3.00", pix: "1.25", card: "0.00", transfer: "0.00", boleto: "0.00", counter_received: "0.00" } },
    { userId: "b", name: "Pessoa B", received: "2.75", byMethod: { cash: "0.00", pix: "0.00", card: "2.75", transfer: "0.00", boleto: "0.00", counter_received: "0.00" } },
  ]);
});

test("T-12 Cotação tem menu próprio para cada perfil de leitura", () => {
  for (const role of ["tenant_admin", "manager", "inventory", "finance", "operator", "legacy_yard_operator"] as const) {
    const menu = getMenuForCurrentUser({ tenantId: "org", roles: [role], permissions: [...permissions(role)], enabledModules: ["vehicles", "inventory", "work_orders"] });
    assert.equal(menu.some((item) => item.path === "/fleet/purchase-quotes"), ["tenant_admin", "manager", "inventory", "finance"].includes(role), role);
  }
});

test("T-13 rota de abertura: novos perfis alcançam validação; operador de pátio recebe 403", async () => {
  const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createYardCashSessionRouter }, { YardCashSessionService }] = await Promise.all([
    import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/financial-cash-sessions/yard-cash-session.routes.js"),
    import("../src/modules/financial-cash-sessions/yard-cash-session.service.js"),
  ]);
  const uow = { run: async (_tenant: string, work: (ctx: CashSessionTransaction) => unknown) => work({} as CashSessionTransaction) };
  const service = new YardCashSessionService(uow as never, {} as never);
  const app = express();
  app.use(express.json(), attachAuthenticatedActor());
  app.use("/api/v1", createYardCashSessionRouter(async () => service));
  app.use((error: { statusCode?: number; reason?: string }, _req: unknown, res: import("express").Response, _next: unknown) => {
    res.status(error.statusCode ?? 500).json({ reason: error.reason });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    for (const role of ["operator", "finance", "legacy_finance", "tenant_admin", "legacy_yard_operator"] as const) {
      const token = await signAccessToken({ tenant_id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222", email: "caixa@example.invalid", roles: [role] });
      const response = await fetch(`${base}/api/v1/yard-cash-sessions/open`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ yard_id: "inválido", opening_amount: "0.00" }),
      });
      assert.equal(response.status, role === "legacy_yard_operator" ? 403 : 400, `${role}: portão da rota`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-15 recebido no balcão anterior conserva sua forma e participa do total", async () => {
  const ctx = {
    sumDayByMethod: async () => new Map([["counter_received", 25n]]),
    sumDayByPerson: async () => [{ userId: "a", method: "counter_received", receivedCents: 25n }],
    findDayRows: async () => ({ rows: [], total: 0 }),
    findUserNames: async () => new Map([["a", "Pessoa A"]]),
    findBoardRows: async () => [],
    sumSessionFlows: async () => new Map(),
  } as unknown as CashSessionTransaction;
  const result = await mountMovements(ctx, { tenantId: "org", userId: "a", roles: ["operator"], permissions: permissions("operator") }, { organizationWide: false, yardIds: ["yard"] }, { day: "2027-01-01", start: new Date("2027-01-01T03:00:00Z"), end: new Date("2027-01-02T03:00:00Z"), limit: 20, offset: 0 });
  assert.equal(result.totals.received, "0.25");
  assert.equal(result.totals.byMethod.counter_received, "0.25");
  const { adaptCashDay } = await import("../frontend/src/modules/patios/cash/cash-page.adapter.js");
  const client = adaptCashDay({ data: result });
  assert.equal(client.totals.received, "0.25");
  assert.equal((client.totals.byMethod as Record<string, string>).counter_received, "0.25");
});

test("T-16 autorização persistida conserva as concessões nominais do administrador", async () => {
  const { PersistentAuthorizationService } = await import("../src/modules/core-saas/services/persistent-authorization.service.js");
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "admin-role", key: "tenant_admin" } }] },
    { listPermissionsByRoleId: async () => permissions("tenant_admin").map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
  );
  const result = await service.resolveForActor({ tenantId: "org", userId: "person" });
  for (const key of ["screen:registry.vehicles", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", "purchase_quotes:approve"]) assert.ok(result.permissions.includes(key as never), key);
});

test("T-17 leitura de cotação exige sua chave de tela na rota real", async () => {
  const [{ default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createPurchaseQuoteRouter }] = await Promise.all([
    import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/purchase-quotes/purchase-quote.routes.js"),
  ]);
  let reads = 0;
  const app = express();
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createPurchaseQuoteRouter({
    resolveAuthorization: async () => ({ source: "persistent_rbac", roles: ["manager"], permissions: ["purchase_quotes:read"] }),
    resolveService: async () => ({ list: async () => { reads += 1; return { items: [], total: 0, limit: 20, offset: 0 }; } }) as never,
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const token = await signAccessToken({ tenant_id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222", email: "cotacao@example.invalid", roles: ["manager"] });
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/purchase-quotes`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 403);
    assert.equal(reads, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
for (const role of ["tenant_admin", "manager", "operator", "field_dispatcher"] as const) {
  test(`T-05 ${role}: Viaturas e Frota conforme a tabela aprovada`, () => {
    assert.ok(permissions(role).includes("screen:registry.vehicles"));
    assert.equal(permissions(role).includes("screen:fleet.fuel"), role === "tenant_admin" || role === "manager");
    assert.equal(permissions(role).includes("screen:fleet.maintenance"), role === "tenant_admin" || role === "manager");
  });
}
for (const role of ["manager", "finance", "inventory"] as const) {
  test(`T-06 ${role}: Pedidos de compra no perfil`, () => {
    assert.ok(permissions(role).includes("purchase_orders:read"));
    assert.ok(permissions(role).includes("screen:fleet.purchase-orders"));
  });
}
test("T-06 operator: sem Pedidos de compra, pela tabela da Frota (decisão posterior)", () => {
  assert.equal(permissions("operator").includes("screen:fleet.purchase-orders"), false);
});
for (const role of ["manager", "inventory", "tenant_admin"] as const) {
  test(`T-07 ${role}: cria e envia cotações`, () => {
    for (const key of ["purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share"]) assert.ok(permissions(role).includes(key as never), key);
  });
}
test("T-08 aprovação de cotação: administrador; Financeiro aguarda limite de gasto", () => {
  assert.ok(permissions("tenant_admin").includes("purchase_quotes:approve"));
  assert.ok(permissions("finance").includes("purchase_quotes:read"));
  for (const role of ["finance", "legacy_finance", "manager", "inventory"] as const) {
    assert.equal(permissions(role).includes("purchase_quotes:approve"), false, role);
  }
});
test("T-09 recebimento oferece Pix e maquininha antes de dinheiro", () => {
  const source = readFileSync(new URL("../frontend/src/modules/patios/release/components/QuitacaoModal.tsx", import.meta.url), "utf8");
  const methods = source.slice(source.indexOf("const METHODS:"), source.indexOf("const methodOf"));
  const values = [...methods.matchAll(/value: "([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(values.slice(0, 2), ["pix", "card"]);
  assert.ok(values.includes("cash"));
});
