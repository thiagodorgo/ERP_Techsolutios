import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { ReportError, type ReportActor } from "../src/modules/reports/report.types.js";

const tenant = "11111111-1111-4111-8111-111111111111";
const actor: ReportActor = { tenantId: tenant, userId: "33333333-3333-4333-8333-333333333333", roles: ["finance"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
const now = new Date("2026-12-26T12:00:00Z");
const yardA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const yardB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const branch = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const mk = () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }, { id: yardB, branchId: branch }],
    accounts: [{ id: "account", currency: "BRL", openingBalance: "100.00", yardIds: [yardA] }],
    entries: [],
    titles: [
      { id: "before", yardId: yardA, dueDate: "2026-12-27", direction: "receivable", amount: "0.10", paidAmount: "0.00", currency: "BRL", status: "open" },
      { id: "displayed", yardId: yardA, dueDate: "2026-12-28", direction: "receivable", amount: "0.20", paidAmount: "0.00", currency: "BRL", status: "open" },
      { id: "overdue", yardId: yardA, dueDate: "2026-12-25", direction: "payable", amount: "8.00", paidAmount: "3.00", currency: "BRL", status: "partially_paid" },
      { id: "paid", yardId: yardA, dueDate: "2026-12-28", direction: "receivable", amount: "900.00", paidAmount: "900.00", currency: "BRL", status: "paid" },
      { id: "cancelled", yardId: yardA, dueDate: "2026-12-28", direction: "payable", amount: "800.00", paidAmount: "0.00", currency: "BRL", status: "cancelled" },
    ],
  });
  return repo;
};

test("T-07 acumula desde hoje mesmo quando from é futuro e soma centavos exatos", async () => {
  const result = await new ReportService(mk()).listCashFlowProjection(actor, { from: "2026-12-28", to: "2026-12-28", currency: "BRL" }, now);
  assert.equal(result.openingConfirmedBalance, "100.00");
  assert.equal(result.days[0]?.forecastIn, "0.20");
  assert.equal(result.days[0]?.projectedBalance, "100.30");
  assert.deepEqual(result.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
});

test("D23ABAT: título com abatimento — o saldo restante desconta abatementAmount", async () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }],
    accounts: [],
    entries: [],
    titles: [
      { id: "abated", yardId: yardA, dueDate: "2026-12-26", direction: "receivable", amount: "10.00", paidAmount: "4.00", abatementAmount: "3.00", currency: "BRL", status: "partially_paid" },
    ],
  });
  const service = new ReportService(repo);
  const items = await service.listCashFlowProjectionItems(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, { limit: 10, offset: 0 }, now);
  assert.equal(items.totalAmount, "3.00"); // 10 − 4 − 3 (a conta antiga daria 6.00)
  assert.equal(items.items[0]?.amount, "3.00");
  const proj = await service.listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, now);
  assert.equal(proj.days[0]?.forecastIn, "3.00");
});

test("emenda recusa from no passado antes de consultar o repositório", async () => {
  const repo = mk();
  await assert.rejects(new ReportService(repo).listCashFlowProjection(actor, { from: "2026-12-25", to: "2026-12-26", currency: "BRL" }, now), (error: unknown) => error instanceof ReportError && error.statusCode === 422 && error.reason === "projection_from_in_past");
  assert.equal(repo.lastProjectionQuery, undefined);
});

test("conta compartilhada não expõe saldo, mas mantém previsões do pátio permitido", async () => {
  const repo = mk();
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }, { id: yardB, branchId: branch }],
    accounts: [{ id: "account", currency: "BRL", openingBalance: "100.00", yardIds: [yardA, yardB] }],
    entries: [{ id: "entry", accountId: "account", yardId: yardA, occurredAt: new Date("2026-12-26T15:00:00Z"), direction: "in", amount: "5.00", currency: "BRL" }],
    titles: [
      { id: "visible", yardId: yardA, dueDate: "2026-12-26", direction: "receivable", amount: "7.00", paidAmount: "0.00", currency: "BRL", status: "open" },
      { id: "hidden", yardId: yardB, dueDate: "2026-12-26", direction: "receivable", amount: "999.00", paidAmount: "0.00", currency: "BRL", status: "open" },
      { id: "overdue", yardId: yardA, dueDate: "2026-12-25", direction: "payable", amount: "6.00", paidAmount: "1.00", currency: "BRL", status: "open" },
    ],
  });
  const service = new ReportService(repo, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardA }]; } });
  const result = await service.listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, now);
  assert.equal(result.consolidated, false);
  assert.equal(result.openingConfirmedBalance, null);
  assert.equal(result.days[0]?.confirmedBalance, null);
  assert.equal(result.days[0]?.projectedBalance, null);
  assert.deepEqual(result.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.00" });
  assert.deepEqual(result.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
});

test("T-05 separa lançamento confirmado de título previsto", async () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }],
    accounts: [{ id: "account", currency: "BRL", openingBalance: "0.00", yardIds: [yardA] }],
    entries: [{
      id: "payment", accountId: "account", yardId: yardA,
      occurredAt: new Date("2026-12-27T02:00:00Z"), direction: "in", amount: "4.00", currency: "BRL",
    }],
    titles: [{
      id: "partially-paid-title", yardId: yardA, dueDate: "2026-12-27",
      direction: "receivable", amount: "10.00", paidAmount: "4.00", currency: "BRL", status: "partially_paid",
    }],
  });

  const projection = await new ReportService(repo).listCashFlowProjection(
    actor, { from: "2026-12-26", to: "2026-12-27", currency: "BRL" }, now,
  );
  assert.deepEqual(projection.days.map(({ date, confirmedIn, forecastIn }) => ({ date, confirmedIn, forecastIn })), [
    { date: "2026-12-26", confirmedIn: "4.00", forecastIn: "0.00" },
    { date: "2026-12-27", confirmedIn: "0.00", forecastIn: "6.00" },
  ]);
});


test("T-06 futuro não contém realizado e títulos pagos não são previstos", async () => {
  const result = await new ReportService(mk()).listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-28", currency: "BRL" }, now);
  assert.equal(result.days[2]?.confirmedIn, "0.00");
  assert.equal(result.days[2]?.forecastIn, "0.20");
  assert.equal(result.days[2]?.projectedBalance, "100.30");
  assert.equal(result.days[1]?.confirmedBalance, null);
});

test("T-10 série vazia tem todos os dias e zeros", async () => {
  const service = new ReportService(new InMemoryReportRepository());
  const query = { from: "2026-12-26", to: "2026-12-28", currency: "BRL" };
  const result = await service.listCashFlowProjection(actor, query, now);
  const items = await service.listCashFlowProjectionItems(actor, query, { limit: 50, offset: 0 }, now);
  assert.deepEqual(items, { items: [], total: 0, totalAmount: "0.00", limit: 50, offset: 0 });
  assert.deepEqual(result.days.map((day) => day.date), ["2026-12-26", "2026-12-27", "2026-12-28"]);
  assert.equal(result.openingConfirmedBalance, "0.00");
  assert.deepEqual(result.totals, { confirmedIn: "0.00", confirmedOut: "0.00", forecastIn: "0.00", forecastOut: "0.00" });
  assert.deepEqual(result.overdueOpen, { receivable: "0.00", payable: "0.00", count: 0 });
});

test("T-08 data civil em São Paulo agrupa instante antes da virada local", async () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }],
    accounts: [{ id: "acc", currency: "BRL", openingBalance: "1.00", yardIds: [yardA] }],
    entries: [{ id: "e", accountId: "acc", yardId: yardA, occurredAt: new Date("2026-12-27T02:59:00Z"), direction: "in", amount: "0.20", currency: "BRL" }], titles: [],
  });
  const result = await new ReportService(repo).listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-27", currency: "BRL" }, now);
  assert.equal(result.days[0]?.confirmedIn, "0.20");
  assert.equal(result.days[0]?.confirmedBalance, "1.20");
  assert.equal(result.days[1]?.confirmedIn, "0.00");
});

test("T-04 aplica branch_id e yard_id dentro do escopo do ator na série e nos itens", async () => {
  const repo = new InMemoryReportRepository();
  const entry = (id: string, accountId: string, yardId: string, amount: string) => ({ id, accountId, yardId, occurredAt: new Date("2026-12-26T15:00:00Z"), direction: "in", amount, currency: "BRL" });
  repo.setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }, { id: yardB, branchId: null }],
    accounts: [{ id: "shared", currency: "BRL", openingBalance: "100.00", yardIds: [yardA, yardB] }],
    entries: [entry("a", "shared", yardA, "5.00"), entry("b", "shared", yardB, "900.00")],
    titles: [
      { id: "title-a", yardId: yardA, dueDate: "2026-12-26", direction: "receivable", amount: "0.30", paidAmount: "0.10", currency: "BRL", status: "partially_paid" },
      { id: "title-b", yardId: yardB, dueDate: "2026-12-26", direction: "receivable", amount: "850.00", paidAmount: "0.00", currency: "BRL", status: "open" },
    ],
  });
  const query = { from: "2026-12-26", to: "2026-12-26", currency: "BRL" };
  const twoYards = new ReportService(repo, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardA }, { scope_type: "YARD", yard_id: yardB }]; } });
  for (const [service, filter] of [[new ReportService(repo), { yardId: yardA }], [new ReportService(repo), { branchId: branch }], [twoYards, { yardId: yardA }]] as const) {
    const result = await service.listCashFlowProjection(actor, { ...query, ...filter }, now);
    assert.equal(result.consolidated, false); assert.equal(result.openingConfirmedBalance, null);
    assert.equal(result.days[0]?.projectedBalance, null); assert.equal(result.totals.confirmedIn, "5.00");
    assert.deepEqual(result.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "0.20", forecastOut: "0.00" });
    const items = await service.listCashFlowProjectionItems(actor, { ...query, ...filter }, { limit: 2, offset: 0 }, now);
    assert.deepEqual(items.items.map(({ sourceId, kind, amount }) => ({ sourceId, kind, amount })), [
      { sourceId: "a", kind: "confirmed", amount: result.totals.confirmedIn },
      { sourceId: "title-a", kind: "forecast", amount: result.totals.forecastIn },
    ]);
    assert.equal(items.total, 2);
    assert.equal(items.totalAmount, "5.20");
  }
  const whole = await twoYards.listCashFlowProjection(actor, query, now);
  assert.equal(whole.openingConfirmedBalance, "1005.00"); assert.equal(whole.totals.confirmedIn, "905.00");
});

test("lançamento de conta desativada não entra no realizado, como o saldo dela não entra", async () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, { yards: [{ id: yardA, branchId: branch }], accounts: [], entries: [{ id: "off", accountId: "inactive", yardId: yardA, occurredAt: now, direction: "in", amount: "50.00", currency: "BRL" }], titles: [] });
  const result = await new ReportService(repo).listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, now);
  assert.equal(result.totals.confirmedIn, "0.00"); assert.equal(result.openingConfirmedBalance, "0.00");
});

test("conta legada sem pátio pertence ao saldo de quem tem organização inteira", async () => {
  const repo = new InMemoryReportRepository();
  repo.setProjectionData(tenant, { yards: [], accounts: [{ id: "legacy", currency: "BRL", openingBalance: "11.00", yardIds: [] }], entries: [{ id: "e", accountId: "legacy", yardId: null, occurredAt: now, direction: "in", amount: "0.40", currency: "BRL" }], titles: [] });
  const result = await new ReportService(repo).listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, now);
  assert.equal(result.openingConfirmedBalance, "11.40");
  assert.equal(result.totals.confirmedIn, "0.40");
});

test("escopo e moeda falham fechados, sem consultar dados de outra organização", async () => {
  const repo = mk();
  const restricted = new ReportService(repo, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardA }]; } });
  await assert.rejects(restricted.listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL", yardId: yardB }, now), (error: unknown) => error instanceof ReportError && error.statusCode === 403 && error.reason === "scope_forbidden");
  await assert.rejects(new ReportService(repo).listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-28", currency: "USD" }, now), (error: unknown) => error instanceof ReportError && error.statusCode === 409 && error.code === "REPORT_CURRENCY_MISMATCH");
  const foreign = await new ReportService(repo).listCashFlowProjection({ ...actor, tenantId: "22222222-2222-4222-8222-222222222222" }, { from: "2026-12-26", to: "2026-12-28", currency: "BRL" }, now);
  assert.equal(foreign.openingConfirmedBalance, "0.00");
  assert.equal(foreign.totals.forecastIn, "0.00");
});

test("filtros exigem datas válidas, período de até 366 dias e UUID", async () => {
  const { parseCashFlowProjectionFilters } = await import("../src/modules/reports/report.validators.js");
  for (const query of [
    { from: "2026-02-29", to: "2026-03-01" },
    { from: "2026-12-28", to: "2026-12-27" },
    { from: "2026-01-01", to: "2027-01-02" },
    { from: "2026-12-26", to: "2026-12-26", yard_id: "bad" },
  ]) assert.throws(() => parseCashFlowProjectionFilters(query), (error: unknown) => error instanceof ReportError && error.statusCode === 400);
  assert.deepEqual(parseCashFlowProjectionFilters({ from: "2026-12-26", to: "2026-12-26", tenant_id: "foreign" }), { from: "2026-12-26", to: "2026-12-26", currency: "BRL" });
});

test("T-01 série exige os dois guards na rota e ignora tenant da query", async (t) => {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { resetReportRuntimeForTests } = await import("../src/modules/reports/report.service.js");
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  resetReportRuntimeForTests();
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("address");
  const today = deriveBusinessDate(new Date());
  const url = `http://127.0.0.1:${address.port}/api/v1/reports/cash-flow-projection?from=${today}&to=${today}&tenant_id=22222222-2222-4222-8222-222222222222`;
  const base = { "x-tenant-id": tenant, "x-user-id": actor.userId, "x-role": "manager" };
  for (const permissions of ["reports:read", "reports:money:read"]) {
    const response = await fetch(url, { headers: { ...base, "x-permissions": permissions } });
    assert.equal(response.status, 403);
  }
  const response = await fetch(url, { headers: { ...base, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(response.status, 200);
  const yesterdayDate = new Date(`${today}T00:00:00Z`); yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0, 10);
  const past = await fetch(`http://127.0.0.1:${address.port}/api/v1/reports/cash-flow-projection?from=${yesterday}&to=${today}`, { headers: { ...base, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(past.status, 422);
  assert.equal(((await past.json()) as { error: { reason: string } }).error.reason, "projection_from_in_past");
  const body = await response.json() as { data: Record<string, unknown> };
  assert.equal(body.data.openingConfirmedBalance, "0.00");
  assert.equal(JSON.stringify(body).includes("tenant_id"), false);
  assert.deepEqual(Object.keys(body.data).sort(), ["consolidated", "currency", "days", "openingConfirmedBalance", "overdueOpen", "period", "totals"].sort());
});

test("consulta RLS aceita snapshot repetível sem mudar o padrão dos outros chamadores", async () => {
  const { withTenantRls } = await import("../src/database/rls.js");
  let observed: unknown = "unset";
  const fake = { async $transaction(work: (tx: unknown) => Promise<unknown>, options?: unknown) { observed = options; return work({ $executeRaw: async () => 1 }); } };
  const { Prisma } = await import("@prisma/client");
  const isolation = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
  await withTenantRls(fake as never, tenant, async () => true, isolation);
  assert.deepEqual(observed, isolation);
  await withTenantRls(fake as never, tenant, async () => true);
  assert.equal(observed, undefined);
});

test("repositório de projeção requisita snapshot repetível", async () => {
  const { queryCashFlowProjection } = await import("../src/modules/reports/report.cash-flow.repository.js");
  let observed: unknown;
  const tx = { $executeRaw: async () => 1, $queryRaw: async () => [], yard: { findMany: async () => [] }, financialAccount: { findMany: async () => [] }, financialEntry: { groupBy: async () => [] } };
  const fake = { async $transaction(work: (value: unknown) => Promise<unknown>, options?: unknown) { observed = options; return work(tx); } };
  await queryCashFlowProjection(fake as never, { tenantId: tenant, today: "2026-12-26", from: "2026-12-26", to: "2026-12-26", currency: "BRL", organizationWide: true, allowedBranchIds: [], allowedYardIds: [] });
  assert.deepEqual(observed, { isolationLevel: "RepeatableRead" });
});

test("T-17 saldo com lançamento anterior em outra moeda recusa série e detalhe", async () => {
  const { Prisma } = await import("@prisma/client");
  const { queryCashFlowProjection, queryCashFlowProjectionItems } = await import("../src/modules/reports/report.cash-flow.repository.js");
  const amount = new Prisma.Decimal("5.00");
  const input = {
    tenantId: tenant, today: "2026-12-26", from: "2026-12-27", to: "2026-12-27",
    currency: "BRL", organizationWide: true, allowedBranchIds: [], allowedYardIds: [],
  };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [],
    yard: { findMany: async () => [{ id: yardA, branch_id: branch, financial_account_id: "account" }] },
    financialAccount: { findMany: async () => [{
      id: "account", currency: "BRL", opening_balance: amount, yard_links: [{ yard_id: yardA }],
    }] },
    financialEntry: {
      groupBy: async (query: { by: string[] }) => query.by.includes("direction")
        ? [{ account_id: "account", direction: "in", currency: "USD", _sum: { amount } }]
        : [{ account_id: "account", yard_id: yardA, currency: "USD" }],
    },
  };
  const client = { async $transaction(work: (value: unknown) => Promise<unknown>) { return work(tx); } };
  const expected = { statusCode: 409, code: "REPORT_CURRENCY_MISMATCH", reason: "currency_mismatch" };

  await assert.rejects(queryCashFlowProjection(client as never, input), expected);
  await assert.rejects(queryCashFlowProjectionItems(client as never, { ...input, limit: 50, offset: 0 }), expected);
});

test("nova rota pertence ao módulo financeiro", async () => {
  const { classifyApiRoute, formatRouteModuleClass } = await import("../src/modules/navigation/route-modules.js");
  assert.equal(formatRouteModuleClass(classifyApiRoute("GET", "/api/v1/reports/cash-flow-projection")), "{finance}");
});

test("T-PROJ-ITENS-01 reconcilia o detalhe HTTP com a série em páginas curtas e vazias", async (t) => {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryReportRepositoryForTests, resetReportRuntimeForTests } = await import("../src/modules/reports/report.service.js");
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  const instant = new Date();
  const today = deriveBusinessDate(instant);
  resetReportRuntimeForTests();
  getMemoryReportRepositoryForTests().setProjectionData(tenant, {
    yards: [{ id: yardA, branchId: branch }],
    accounts: [{ id: "active", currency: "BRL", openingBalance: "100.00", yardIds: [yardA] }],
    entries: [
      { id: "z", accountId: "active", yardId: yardA, occurredAt: instant, direction: "in", amount: "5.00", currency: "BRL" },
      { id: "off", accountId: "inactive", yardId: yardA, occurredAt: instant, direction: "in", amount: "50.00", currency: "BRL" },
    ],
    titles: [
      { id: "b", yardId: yardA, dueDate: today, direction: "payable", amount: "0.10", paidAmount: "0.00", currency: "BRL", status: "open" },
      { id: "a", yardId: yardA, dueDate: today, direction: "receivable", amount: "9.00", paidAmount: "2.00", currency: "BRL", status: "partially_paid", description: "Parcela", partyName: "Parte" },
    ],
  });
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => {
    resetReportRuntimeForTests();
    return new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/reports/cash-flow-projection`;
  const query = `from=${today}&to=${today}&yard_id=${yardA}&tenant_id=22222222-2222-4222-8222-222222222222`;
  const get = (path: string, pagination = "", permissions = "reports:read,reports:money:read,parties:read_personal") =>
    fetch(`${baseUrl}${path}?${query}${pagination}`, {
      headers: { "x-tenant-id": tenant, "x-user-id": actor.userId, "x-role": "manager", "x-permissions": permissions },
    });
  const request = async (path: string, pagination = "") => {
    const response = await get(path, pagination);
    assert.equal(response.status, 200, path);
    return (await response.json()).data;
  };
  const first = await request("/items", "&limit=2");
  assert.deepEqual(first, {
    items: [
      { source: "entry", sourceId: "z", date: today, direction: "in", kind: "confirmed", amount: "5.00", currency: "BRL", description: null, partyName: null },
      { source: "title", sourceId: "a", date: today, direction: "in", kind: "forecast", amount: "7.00", currency: "BRL", description: "Parcela", partyName: "Parte" },
    ],
    total: 3, totalAmount: "12.10", limit: 2, offset: 0,
  });
  // Sem a permissão de dados pessoais, a rota devolve o nome mascarado e um texto genérico no lugar da descrição livre; o resto não muda.
  const masked = await (await get("/items", "&limit=2", "reports:read,reports:money:read")).json();
  assert.deepEqual(masked.data, { ...first, items: [{ ...first.items[0], description: "Recebimento" }, { ...first.items[1], partyName: "P.", description: "Título" }] });
  const short = await request("/items", "&limit=2&offset=2");
  assert.deepEqual(short, {
    items: [{ source: "title", sourceId: "b", date: today, direction: "out", kind: "forecast", amount: "0.10", currency: "BRL", description: null, partyName: null }],
    total: 3, totalAmount: "12.10", limit: 2, offset: 2,
  });
  assert.deepEqual(await request("/items", "&limit=2&offset=3"), { items: [], total: 3, totalAmount: "12.10", limit: 2, offset: 3 });
  const series = await request("");
  assert.deepEqual(series.totals, { confirmedIn: first.items[0].amount, confirmedOut: "0.00", forecastIn: first.items[1].amount, forecastOut: short.items[0].amount });
  for (const permission of ["reports:read", "reports:money:read"]) {
    assert.equal((await get("/items", "", permission)).status, 403);
  }
  for (const invalid of ["&limit=0", "&limit=201", "&offset=-1", "&offset=1000001"]) {
    assert.equal((await get("/items", invalid)).status, 400);
  }
});

test("sem a permissão de dados pessoais, o detalhe da projeção mascara o nome e não devolve a descrição livre", async () => {
  const repo = new InMemoryReportRepository();
  const title = (id: string, partyName: string | null, description: string | null) => ({ id, yardId: yardA, dueDate: "2026-12-26", direction: "receivable", amount: "7.00", paidAmount: "0.00", currency: "BRL", status: "open", partyName: partyName ?? undefined, description: description ?? undefined });
  const entry = (id: string, direction: string, description: string | null) => ({ id, accountId: "conta", yardId: yardA, occurredAt: now, direction, amount: "5.00", currency: "BRL", description });
  // Grafias diferentes do cadastro (sem acento, outra ordem, só o apelido) e lançamento, que nunca traz a contraparte.
  const titles = [title("a", "José Lima", "Parcela de Jose Lima"), title("b", "Maria (Lia) Souza", "Diárias da LIA, placa ABC1D23"), title("c", "Ana Prado", null), title("d", null, "Aluguel")];
  const entries = [entry("e", "in", "Recebimento de Ana Maria Lima"), entry("f", "out", "Vale do Zé"), entry("g", "in", null)];
  repo.setProjectionData(tenant, { yards: [{ id: yardA, branchId: branch }], accounts: [{ id: "conta", currency: "BRL", openingBalance: "0.00", yardIds: [yardA] }], entries, titles });
  const query = { from: "2026-12-26", to: "2026-12-26", currency: "BRL" };
  const read = async (permissions: string[]) => (await new ReportService(repo).listCashFlowProjectionItems({ ...actor, permissions }, query, { limit: 20, offset: 0 }, now)).items;
  const seen = (items: Awaited<ReturnType<typeof read>>) => Object.fromEntries(items.map((item) => [item.sourceId, [item.partyName, item.description]]));
  const masked = await read(actor.permissions as string[]);
  assert.deepEqual(seen(masked), { a: ["J. L.", "Título"], b: ["M. (. S.", "Título"], c: ["A. P.", "Título"], d: [null, "Título"], e: [null, "Recebimento"], f: [null, "Pagamento"], g: [null, "Recebimento"] });
  assert.doesNotMatch(JSON.stringify(masked), /Jos[eé]|Lima|Lia|Souza|Ana|Zé|ABC1D23/i);
  assert.deepEqual(seen(await read([...actor.permissions, "parties:read_personal"])), {
    a: ["José Lima", "Parcela de Jose Lima"], b: ["Maria (Lia) Souza", "Diárias da LIA, placa ABC1D23"], c: ["Ana Prado", null], d: [null, "Aluguel"],
    e: [null, "Recebimento de Ana Maria Lima"], f: [null, "Vale do Zé"], g: [null, null],
  });
});

// B-LEG-M04-06 06a (d1nm0406provas-2712) — harness HTTP mínimo partilhado por T-02/T-03: app em
// memória na porta 0, semente do tenant do claim com valores distintos e limpeza do runtime no fim.
async function projectionHttpHarness(t: { after(hook: () => unknown): void }, seedTenant: string) {
  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryReportRepositoryForTests, resetReportRuntimeForTests } = await import("../src/modules/reports/report.service.js");
  const { deriveBusinessDate } = await import("../src/config/business-time.js");
  const instant = new Date();
  const today = deriveBusinessDate(instant);
  resetReportRuntimeForTests();
  getMemoryReportRepositoryForTests().setProjectionData(seedTenant, {
    yards: [{ id: yardA, branchId: branch }],
    accounts: [{ id: "active", currency: "BRL", openingBalance: "100.00", yardIds: [yardA] }],
    entries: [{ id: "z", accountId: "active", yardId: yardA, occurredAt: instant, direction: "in", amount: "5.00", currency: "BRL" }],
    titles: [
      { id: "a", yardId: yardA, dueDate: today, direction: "receivable", amount: "9.00", paidAmount: "2.00", currency: "BRL", status: "partially_paid", description: "Parcela-T02", partyName: "Parte-T02" },
      { id: "b", yardId: yardA, dueDate: today, direction: "payable", amount: "0.10", paidAmount: "0.00", currency: "BRL", status: "open" },
    ],
  });
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => {
    resetReportRuntimeForTests();
    return new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    today,
    baseUrl: `http://127.0.0.1:${address.port}/api/v1/reports/cash-flow-projection`,
    headers: { "x-tenant-id": seedTenant, "x-user-id": actor.userId, "x-role": "manager" },
  };
}

test("T-02 bloqueia o detalhe sem reports:read e reports:money:read", async (t) => {
  const { today, baseUrl, headers } = await projectionHttpHarness(t, tenant);
  const url = `${baseUrl}/items?from=${today}&to=${today}&limit=10`;
  // Caso a caso: falta UMA das duas chaves → 403 e NADA devolvido (sem data, sem valor semeado),
  // e a mensagem nomeia a permissão que faltou (o guarda certo bloqueou).
  for (const [held, missing] of [["reports:read", "reports:money:read"], ["reports:money:read", "reports:read"]] as const) {
    const response = await fetch(url, { headers: { ...headers, "x-permissions": held } });
    assert.equal(response.status, 403, `segurando só ${held}`);
    const body = await response.json() as { data?: unknown; error?: { code: string; reason: string; message: string } };
    assert.deepEqual(Object.keys(body), ["error"]);
    assert.equal(body.data, undefined);
    assert.equal(body.error?.code, "FORBIDDEN");
    assert.equal(body.error?.reason, "permission_required");
    assert.equal(body.error?.message.includes(missing), true, `mensagem devia nomear ${missing}`);
    const serialized = JSON.stringify(body);
    for (const forbidden of ["Parcela-T02", "Parte-T02", "5.00", "7.00", "0.10", "12.10", "items", "amount"]) assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  // Com as DUAS: 200 e o detalhe vem — prova que o 403 acima é dos guardas, não de rota inexistente.
  const allowed = await fetch(url, { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(allowed.status, 200);
  const data = ((await allowed.json()) as { data: { items: readonly { sourceId: string }[]; total: number; totalAmount: string } }).data;
  assert.equal(data.total, 3);
  assert.equal(data.totalAmount, "12.10");
  assert.deepEqual(data.items.map((item) => item.sourceId).sort(), ["a", "b", "z"]);
});

// Coletor recursivo de chaves — a allowlist pública é o conjunto EXATO: qualquer chave a mais
// (tenant_id, conta, documento, token, chave técnica) ou a menos derruba T-03.
function collectKeys(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) { for (const entry of value) collectKeys(entry, into); return into; }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) { into.add(key); collectKeys(child, into); }
  }
  return into;
}

test("T-03 ignora tenant_id da query e aplica allowlist pública", async (t) => {
  const { today, baseUrl, headers } = await projectionHttpHarness(t, tenant);
  const foreign = "22222222-2222-4222-8222-222222222222";
  const authed = { ...headers, "x-permissions": "reports:read,reports:money:read" };
  const seriesResponse = await fetch(`${baseUrl}?from=${today}&to=${today}&tenant_id=${foreign}`, { headers: authed });
  assert.equal(seriesResponse.status, 200);
  const seriesBody = await seriesResponse.json() as { data: Record<string, unknown> };
  assert.deepEqual(Object.keys(seriesBody), ["data"]);
  const itemsResponse = await fetch(`${baseUrl}/items?from=${today}&to=${today}&tenant_id=${foreign}&limit=10`, { headers: authed });
  assert.equal(itemsResponse.status, 200);
  const itemsBody = await itemsResponse.json() as { data: Record<string, unknown> };
  assert.deepEqual(Object.keys(itemsBody), ["data"]);
  // Tenant forjado não altera nem aparece: só o tenant do claim (os valores semeados estão presentes;
  // a organização forjada não tem dado nenhum — se fosse honrada, tudo sairia zerado/vazio).
  for (const serialized of [JSON.stringify(seriesBody), JSON.stringify(itemsBody)]) {
    assert.equal(serialized.includes("tenant_id"), false);
    assert.equal(serialized.includes(foreign), false);
  }
  const series = seriesBody.data as { period: object; currency: string; consolidated: boolean; openingConfirmedBalance: string | null; totals: object; overdueOpen: object; days: object[] };
  assert.deepEqual(series.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.10" });
  const items = itemsBody.data as { items: object[]; total: number; totalAmount: string; limit: number; offset: number };
  assert.equal(items.total, 3);
  assert.equal(items.totalAmount, "12.10");
  assert.deepEqual((items.items as { sourceId: string }[]).map((item) => item.sourceId).sort(), ["a", "b", "z"]);
  // Conjunto EXATO de chaves da resposta da série.
  assert.deepEqual(Object.keys(series).sort(), ["consolidated", "currency", "days", "openingConfirmedBalance", "overdueOpen", "period", "totals"]);
  assert.deepEqual(Object.keys(series.period).sort(), ["from", "timezone", "to"]);
  assert.deepEqual(Object.keys(series.totals).sort(), ["confirmedIn", "confirmedOut", "forecastIn", "forecastOut"]);
  assert.deepEqual(Object.keys(series.overdueOpen).sort(), ["count", "payable", "receivable"]);
  assert.equal(series.days.length, 1);
  assert.deepEqual(Object.keys(series.days[0] as object).sort(), ["confirmedBalance", "confirmedIn", "confirmedOut", "date", "forecastIn", "forecastOut", "projectedBalance"]);
  // Conjunto EXATO de chaves da resposta dos itens.
  assert.deepEqual(Object.keys(items).sort(), ["items", "limit", "offset", "total", "totalAmount"]);
  for (const item of items.items) assert.deepEqual(Object.keys(item).sort(), ["amount", "currency", "date", "description", "direction", "kind", "partyName", "source", "sourceId"]);
  // União recursiva de TODAS as chaves das duas respostas = allowlist pública exata (plano §3.4).
  const union = collectKeys(itemsBody.data, collectKeys(seriesBody.data, new Set<string>()));
  assert.deepEqual([...union].sort(), ["amount", "confirmedBalance", "confirmedIn", "confirmedOut", "consolidated", "count", "currency", "date", "days", "description", "direction", "forecastIn", "forecastOut", "from", "items", "kind", "limit", "offset", "openingConfirmedBalance", "overdueOpen", "partyName", "payable", "period", "projectedBalance", "receivable", "source", "sourceId", "timezone", "to", "total", "totalAmount", "totals"]);
});
