import test from "node:test";
import assert from "node:assert/strict";
import { sumCanonicalMoney } from "../src/modules/reports/billing/billing.money.js";

test("T-04a-05: soma exata, ajustes e média por processo distinto", () => {
  assert.deepEqual(sumCanonicalMoney([
    { amount: "90071992547409.91", currency: "BRL", processId: "a" },
    { amount: "0.10", currency: "BRL", processId: "a" },
    { amount: "-0.02", currency: "BRL", processId: "b" },
  ]), { total: "90071992547409.99", currency: "BRL", processCount: 2, average: "45035996273705.00" });
});

test("T-04a-05: rejeita moeda mista e valores não canônicos", () => {
  assert.throws(() => sumCanonicalMoney([
    { amount: "1.00", currency: "BRL", processId: "a" },
    { amount: "1.00", currency: "USD", processId: "b" },
  ]), /MIXED_CURRENCY/);
  assert.throws(() => sumCanonicalMoney([{ amount: "1.001", currency: "BRL", processId: "a" }]), /INVALID_MONEY/);
});

test("T-04a-05: arredonda meio centavo para longe de zero e lida com conjunto vazio", () => {
  assert.deepEqual(sumCanonicalMoney([]), { total: "0.00", currency: null, processCount: 0, average: "0.00" });
  assert.equal(sumCanonicalMoney([
    { amount: "-0.01", currency: "BRL", processId: "a" },
    { amount: "0.00", currency: "BRL", processId: "b" },
  ]).average, "-0.01");
});

test("T-04a-05: rejeita identificador de processo vazio", () => {
  assert.throws(() => sumCanonicalMoney([{ amount: "1.00", currency: "BRL", processId: "" }]), /INVALID_MONEY/);
});

test("F1: relatório informa apenas as pendências históricas fora da soma", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const report = buildBillingReport([], undefined, { pendingReviewCount: 2 });
  assert.match(report.notice ?? "", /registros históricos a conferir/i);
  assert.equal(report.pendingReviewCount, 2);
  assert.equal(buildBillingReport([]).notice, null);
  assert.equal(report.totals.total, "0.00");
});

test("F1: relatório soma todo o conjunto e expõe itens sem alterar os fatos", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const rows = [{ amount: "5.00", currency: "BRL", processId: "p1" }, { amount: "-1.00", currency: "BRL", processId: "p1" }];
  const report = buildBillingReport(rows);
  assert.deepEqual(report.items, rows);
  assert.equal(report.totals.total, "4.00");
  assert.equal(report.totals.processCount, 1);
});

test("F1: paginação não reduz o total financeiro", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const rows = [{ amount: "5.00", currency: "BRL", processId: "p1" }, { amount: "3.00", currency: "BRL", processId: "p2" }];
  const report = buildBillingReport(rows, { limit: 1, offset: 1 });
  assert.deepEqual(report.items, [rows[1]]);
  assert.equal(report.totals.total, "8.00");
  assert.equal(report.total, 2);
});

test("F1: exportação CSV contém aviso, linhas e total", async () => {
  const { buildBillingReport, exportBillingCsv } = await import("../src/modules/reports/billing/billing.report.js");
  const report = buildBillingReport([{ amount: "7.00", currency: "BRL", processId: "p1" }], undefined, { pendingReviewCount: 2 });
  const csv = exportBillingCsv(report);
  assert.match(csv, /registros históricos a conferir.*Registros: 2/i);
  assert.match(csv, /p1/);
  assert.match(csv, /7\.00/);
});

test("F1: exportação CSV rejeita página incompleta e neutraliza fórmulas", async () => {
  const { buildBillingReport, exportBillingCsv } = await import("../src/modules/reports/billing/billing.report.js");
  const rows = [{ amount: "1.00", currency: "BRL", processId: "=1+1" }, { amount: "2.00", currency: "BRL", processId: "p2" }];
  assert.throws(() => exportBillingCsv(buildBillingReport(rows, { limit: 1, offset: 0 })), /INCOMPLETE_BILLING_EXPORT/);
  assert.match(exportBillingCsv(buildBillingReport(rows)), /'=1\+1/);
});

test("F1: exportação XLSX produz arquivo com aviso e totais", async () => {
  const { buildBillingReport, exportBillingXlsx } = await import("../src/modules/reports/billing/billing.report.js");
  const file = exportBillingXlsx(buildBillingReport([{ amount: "7.00", currency: "BRL", processId: "p1" }]));
  assert.equal(file.contentType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(file.rowCount, 1);
  assert.equal(file.body.subarray(0, 2).toString(), "PK");
});

test("F1: exportação XLSX rejeita página incompleta", async () => {
  const { buildBillingReport, exportBillingXlsx } = await import("../src/modules/reports/billing/billing.report.js");
  const rows = [{ amount: "1.00", currency: "BRL", processId: "p1" }, { amount: "2.00", currency: "BRL", processId: "p2" }];
  assert.throws(() => exportBillingXlsx(buildBillingReport(rows, { limit: 1, offset: 0 })), /INCOMPLETE_BILLING_EXPORT/);
});

test("F1: serviço restringe totais aos pátios autorizados", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const repository = { async list() { return [{ amount: "1.00", currency: "BRL", processId: "a", yardId: "allowed" }, { amount: "9.00", currency: "BRL", processId: "b", yardId: "other" }]; } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "allowed" }]; } };
  const report = await new BillingReportService(repository, scopes).list({ tenantId: "tenant", userId: "user", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
  assert.equal(report.totals.total, "1.00");
  assert.equal(report.total, 1);
});

test("F1: serviço passa organização e escopo à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  let received: { tenantId: string; yards: string[] } | undefined;
  const source = { async list(tenantId: string, scope: { yardIds: ReadonlySet<string> }) { received = { tenantId, yards: [...scope.yardIds] }; return []; } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "yard-a" }]; } };
  await new BillingReportService(source, scopes).list({ tenantId: "org-a", userId: "u", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
  assert.deepEqual(received, { tenantId: "org-a", yards: ["yard-a"] });
});

test("F1: serviço passa período e filtros à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const query = { view: "vehicles" as const, from: "2026-01-01", to: "2026-01-31", orderBy: "payment" as const };
  let received: unknown;
  const source = { async list(_tenant: string, _scope: unknown, filters: unknown) { received = filters; return []; } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
  await new BillingReportService(source, scopes).list({ tenantId: "org", userId: "u", roles: ["manager"] }, query);
  assert.deepEqual(received, query);
});

test("F1: consulta de encargos exige organização e pátio autorizado", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set(["yard-a"]), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const where = billingChargeWhere("org-a", scope, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", orderBy: "payment" });
  assert.equal(where.tenant_id, "org-a");
  assert.deepEqual(where.process, { yard_id: { in: ["yard-a"] } });
  assert.equal(Object.hasOwn(where, "settled_at"), false);
});

test("F1: janela civil respeita horário de verão histórico e transição", async () => {
  const { billingWindow } = await import("../src/modules/reports/billing/billing.repository.js");
  const summer = billingWindow({ from: "2018-01-15", to: "2018-01-15" });
  assert.equal(summer.gte.toISOString(), "2018-01-15T02:00:00.000Z");
  assert.equal(summer.lt.toISOString(), "2018-01-16T02:00:00.000Z");
  const transition = billingWindow({ from: "2018-11-04", to: "2018-11-04" });
  assert.equal(transition.gte.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(transition.lt.toISOString(), "2018-11-05T02:00:00.000Z");
});

test("F1: agrupamento por pátio preserva a leitura dos atos financeiros", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  let where: unknown;
  const tx = { $executeRaw: async () => 1, impoundManualSettlement: { findMany: async (args: { where: unknown }) => { where = args.where; return []; } } };
  const source = new PrismaBillingSource({ $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) } as never);
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const result = await source.list("org", scope, { view: "vehicles", from: "2018-01-01", to: "2018-01-31", groupBy: "yard" });
  const window = { gte: new Date("2018-01-01T02:00:00Z"), lt: new Date("2018-02-01T02:00:00Z") };
  assert.deepEqual(result, []);
  assert.deepEqual(where, { tenant_id: "org", OR: [{ paid_at: window }, { reversal: { is: { occurred_at: window } } }] });
});

test("F1: relatório mantém os filtros aplicados na resposta", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const query = { view: "vehicles" as const, from: "2026-01-01", to: "2026-01-31" };
  const source = { list: async () => [] };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const result = await new BillingReportService(source, scopes).list({ tenantId: "org", userId: "user", roles: ["manager"] }, query);
  assert.deepEqual(result.appliedFilters, query);
});

test("F1: resposta do serviço identifica a visão solicitada", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const source = { list: async () => [] };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const result = await new BillingReportService(source, scopes).list({ tenantId: "org", userId: "user", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
  assert.equal(result.view, "vehicles");
});

test("F1: total de moedas acompanha os totais financeiros", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const report = buildBillingReport([{ processId: "p", amount: "10.00", currency: "BRL" }]);
  assert.equal(report.currency, "BRL");
});

test("F1: relatório limita a página sem alterar os totais", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const source = { list: async () => [{ processId: "a", amount: "10.00", currency: "BRL", yardId: "y" }, { processId: "b", amount: "20.00", currency: "BRL", yardId: "y" }] };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const result = await new BillingReportService(source, scopes).list({ tenantId: "org", userId: "user", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" }, { limit: 1, offset: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].processId, "b");
  assert.equal(result.totals.total, "30.00");
});

test("F1: paginação informa limite e deslocamento aplicados", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const report = buildBillingReport([], { limit: 10, offset: 5 });
  assert.equal(report.limit, 10);
  assert.equal(report.offset, 5);
});

test("F1: janelas de entrada e saída usam suas datas de negócio", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set(["yard-a"]), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const entry = billingChargeWhere("org", scope, { view: "vehicles", from: "2018-01-15", to: "2018-01-15", orderBy: "entry" });
  assert.deepEqual(entry.process, { yard_id: { in: ["yard-a"] }, entered_at: { gte: new Date("2018-01-15T02:00:00Z"), lt: new Date("2018-01-16T02:00:00Z") } });
  const exit = billingChargeWhere("org", scope, { view: "vehicles", from: "2018-01-15", to: "2018-01-15", orderBy: "exit" });
  assert.deepEqual(exit.process, { yard_id: { in: ["yard-a"] }, releases: { some: { status: "COMPLETED", released_at: { gte: new Date("2018-01-15T02:00:00Z"), lt: new Date("2018-01-16T02:00:00Z") } } } });
});

test("F1: janela por entrada não restringe a data de quitação", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const where = billingChargeWhere("org", scope, { view: "vehicles", from: "2018-01-15", to: "2018-01-15", orderBy: "entry" });
  assert.equal(Object.hasOwn(where, "settled_at"), false);
  assert.ok(where.process?.entered_at);
});

test("F1: pátio solicitado fora do alcance não chega à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  let called = false;
  const source = { list: async () => { called = true; return []; } };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: "allowed" }] };
  await assert.rejects(new BillingReportService(source, scopes).list({ tenantId: "org", userId: "user", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", yardId: "other" }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  assert.equal(called, false);
});

test("F1: filial fora do alcance não chega à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  let called = false;
  const source = { list: async () => { called = true; return []; } };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: "allowed" }] };
  await assert.rejects(new BillingReportService(source, scopes).list({ tenantId: "org", userId: "user", roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", branchId: "other" }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  assert.equal(called, false);
});

test("F1: filtro de ajuste seleciona processos com ou sem ajuste", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const base = { view: "vehicles" as const, from: "2026-01-01", to: "2026-01-31" };
  const change = [{ charges: { some: { kind: "ADJUSTMENT" } } }, { settlement_reversals: { some: {} } }];
  assert.deepEqual(billingChargeWhere("org", scope, { ...base, withAdjustment: true }).process?.OR, change);
  assert.deepEqual(billingChargeWhere("org", scope, { ...base, withAdjustment: false }).process?.NOT, change);
});

test("F1: situação limita os processos pelo estado de custódia", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const where = billingChargeWhere("org", scope, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", situation: "released" });
  assert.deepEqual(where.process?.status, { in: ["RELEASED", "RELEASED_FOR_REPAIR"] });
});

test("F1: situação de custódia usa a lista canônica de estados", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const where = billingChargeWhere("org", scope, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", situation: "in_custody" });
  assert.deepEqual(where.process?.status, { in: ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"] });
});

test("F1: situação de arremate filtra estados de arremate", async () => {
  const { billingChargeWhere } = await import("../src/modules/reports/billing/billing.repository.js");
  const scope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const where = billingChargeWhere("org", scope, { view: "vehicles", from: "2026-01-01", to: "2026-01-31", situation: "auctioned" });
  assert.deepEqual(where.process?.status, { in: ["AUCTIONED", "AUCTION_CLOSED"] });
});

test("T-04a-02: quatro agrupamentos fecham o mesmo valor e agrupam antes da paginação", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const rows = [
    { processId: "a", yardId: "y1", branchId: "b1", description: "Guarda", amount: "4.00", currency: "BRL" },
    { processId: "a", yardId: "y1", branchId: "b1", description: "Remoção", amount: "3.00", currency: "BRL" },
    { processId: "b", yardId: "y2", branchId: "b1", description: "Guarda", amount: "2.00", currency: "BRL" },
    { processId: "c", yardId: "y1", branchId: "b2", description: "Guarda", amount: "1.00", currency: "BRL" },
  ];
  const expected = { vehicle: 3, item: 2, yard: 2, branch: 2 } as const;
  for (const groupBy of ["vehicle", "item", "yard", "branch"] as const) {
    const result = buildBillingReport(rows, { limit: 1, offset: 0 }, { groupBy });
    assert.equal(result.total, expected[groupBy], groupBy);
    assert.equal(result.items.length, 1, groupBy);
    assert.equal(result.totals.total, "10.00", groupBy);
    assert.equal(result.totals.processCount, 3, groupBy);
  }
});

test("T-04a-06: veículo expõe referência fiscal pública sem campos internos", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const row = {
    processId: "p", amount: "2.40", currency: "BRL", source: "erp" as const,
    publicDfeReference: ["NF-42"], access_key: "privada", tenant_id: "interno",
    payload: { storage_key: "interno" },
  };
  const report = buildBillingReport([row], undefined, { groupBy: "vehicle" });
  assert.deepEqual(report.items[0].publicDfeReference, ["NF-42"]);
  assert.deepEqual(report.items[0].lines?.[0].publicDfeReference, ["NF-42"]);
  assert.doesNotMatch(JSON.stringify(report), /access_key|tenant_id|payload|storage_key|privada|interno/);
});

test("folha por veículo entrega DRV e protege o nome do proprietário no servidor", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { maskName } = await import("../src/modules/parties/party.dto.js");
  const { exportBillingCsv } = await import("../src/modules/reports/billing/billing.report.js");
  const ownerName = "Pessoa Fictícia";
  const source = { list: async () => [{
    amount: "1.25", currency: "BRL", processId: "p1", yardId: "yard",
    removalDocumentNumber: "DRV-100", ownerName,
  }] };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const service = new BillingReportService(source, scopes);
  const actor = { tenantId: "org", userId: "u", roles: ["manager"], permissions: ["reports:read", "reports:money:read"] };
  const query = { view: "vehicles", from: "2026-01-01", to: "2026-01-31", groupBy: "vehicle" } as const;

  const allowed = await service.list({ ...actor, permissions: [...actor.permissions, "parties:read_personal"] }, query);
  assert.equal(allowed.items[0]?.removalDocumentNumber, "DRV-100");
  assert.equal(allowed.items[0]?.ownerName, ownerName);
  assert.equal(allowed.items[0]?.lines?.[0]?.ownerName, undefined);
  assert.doesNotMatch(exportBillingCsv(allowed), /Pessoa Fictícia/);

  const masked = await service.list(actor, query);
  assert.equal(masked.items[0]?.ownerName, maskName(ownerName));
  assert.doesNotMatch(JSON.stringify(masked), /Pessoa Fictícia/);

  const grouped = await service.list(actor, { ...query, groupBy: "yard" });
  assert.equal(grouped.items[0]?.ownerName, undefined);
  assert.equal(grouped.items[0]?.removalDocumentNumber, undefined);
  assert.equal(grouped.totals.total, "1.25");
});
