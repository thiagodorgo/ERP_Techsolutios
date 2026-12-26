import test from "node:test";
import assert from "node:assert/strict";
import { parseBillingReportQuery } from "../src/modules/reports/billing/billing.validators.js";

test("F1: aceita janela civil válida e rejeita período invertido", () => {
  assert.equal(parseBillingReportQuery({view: "vehicles", from: "2026-01-01", to: "2026-01-31"}).view, "vehicles");
  assert.throws(() => parseBillingReportQuery({view: "vehicles", from: "2026-02-01", to: "2026-01-31"}));
  assert.throws(() => parseBillingReportQuery({view: "vehicles", from: "2026-02-30", to: "2026-03-01"}));
});

test("F1: valida agrupamento e fonte temporal", () => {
  const result = parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", group_by: "yard", order_by: "exit" });
  assert.equal(result.groupBy, "yard");
  assert.equal(result.orderBy, "exit");
  assert.throws(() => parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", group_by: "unknown" }));
});

test("F1: rejeita fonte temporal desconhecida", () => {
  assert.throws(() => parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", order_by: "updated_at" }));
});

test("F1: valida situação e seleção de ajuste", () => {
  const base = { view: "vehicles", from: "2026-01-01", to: "2026-01-31" };
  const result = parseBillingReportQuery({ ...base, situation: "released", with_adjustment: "false" });
  assert.equal(result.situation, "released");
  assert.equal(result.withAdjustment, false);
  assert.throws(() => parseBillingReportQuery({ ...base, situation: "unknown" }));
  assert.throws(() => parseBillingReportQuery({ ...base, with_adjustment: "0" }));
});

test("F1: rejeita filtro de organização no pedido", () => {
  assert.throws(() => parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", tenant_id: "other" }), /INVALID_BILLING_QUERY/);
});

test("F1: rejeita filtro camelCase de organização no pedido", () => {
  assert.throws(() => parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", tenantId: "other" }), /INVALID_BILLING_QUERY/);
});

test("F1: aceita filtros nominais de pátio e filial e rejeita identificadores inválidos", () => {
  const base = { view: "vehicles", from: "2026-01-01", to: "2026-01-31" };
  const yard = "11111111-1111-4111-8111-111111111111";
  const branch = "22222222-2222-4222-8222-222222222222";
  const result = parseBillingReportQuery({ ...base, yard_id: yard, branch_id: branch });
  assert.equal(result.yardId, yard);
  assert.equal(result.branchId, branch);
  assert.throws(() => parseBillingReportQuery({ ...base, yard_id: "inválido" }), /INVALID_BILLING_QUERY/);
});

test("F1: filtros camelCase de pátio e filial são aplicados", () => {
  const result = parseBillingReportQuery({ view: "vehicles", from: "2026-01-01", to: "2026-01-31", yardId: "11111111-1111-4111-8111-111111111111", branchId: "22222222-2222-4222-8222-222222222222" });
  assert.equal(result.yardId, "11111111-1111-4111-8111-111111111111");
  assert.equal(result.branchId, "22222222-2222-4222-8222-222222222222");
});

test("F1: filtros duplicados divergentes são rejeitados", () => {
  const base = { view: "vehicles", from: "2026-01-01", to: "2026-01-31" };
  assert.throws(() => parseBillingReportQuery({ ...base, yard_id: "11111111-1111-4111-8111-111111111111", yardId: "22222222-2222-4222-8222-222222222222" }), /INVALID_BILLING_QUERY/);
});
