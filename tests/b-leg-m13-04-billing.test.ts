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

test("F1: relatório informa explicitamente a exclusão do período anterior", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const report = buildBillingReport([]);
  assert.match(report.notice, /período do sistema antigo não está incluído/i);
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
  const report = buildBillingReport([{ amount: "7.00", currency: "BRL", processId: "p1" }]);
  const csv = exportBillingCsv(report);
  assert.match(csv, /O período do sistema antigo não está incluído/);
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
  const report = await new BillingReportService(repository, scopes).list({ tenantId: "tenant", userId: "user" }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
  assert.equal(report.totals.total, "1.00");
  assert.equal(report.total, 1);
});

test("F1: serviço passa organização e escopo à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  let received: { tenantId: string; yards: string[] } | undefined;
  const source = { async list(tenantId: string, scope: { yardIds: ReadonlySet<string> }) { received = { tenantId, yards: [...scope.yardIds] }; return []; } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "yard-a" }]; } };
  await new BillingReportService(source, scopes).list({ tenantId: "org-a", userId: "u" }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
  assert.deepEqual(received, { tenantId: "org-a", yards: ["yard-a"] });
});

test("F1: serviço passa período e filtros à fonte", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const query = { view: "vehicles" as const, from: "2026-01-01", to: "2026-01-31", orderBy: "payment" as const };
  let received: unknown;
  const source = { async list(_tenant: string, _scope: unknown, filters: unknown) { received = filters; return []; } };
  const scopes = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
  await new BillingReportService(source, scopes).list({ tenantId: "org", userId: "u" }, query);
  assert.deepEqual(received, query);
});
