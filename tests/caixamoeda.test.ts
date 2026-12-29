import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { type ProjectionData, type ReportActor } from "../src/modules/reports/report.types.js";

const actor: ReportActor = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "33333333-3333-4333-8333-333333333333",
  roles: ["finance"],
  permissions: ["reports:read", "reports:money:read"],
  explicitPermissions: true,
};
const yardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const date = "2026-12-26";
const now = new Date("2026-12-26T15:00:00Z");
const filters = { from: date, to: date, yardId, currency: "BRL" };
const pagination = { limit: 10, offset: 0 };

function makeService(divergent?: "account" | "title" | "entry") {
  const data: ProjectionData = {
    yards: [{ id: yardId, branchId: null }],
    accounts: [{
      id: "account",
      currency: divergent === "account" ? "USD" : "BRL",
      openingBalance: "100.00",
      yardIds: [yardId],
    }],
    titles: [{
      id: "title",
      yardId,
      dueDate: date,
      direction: "receivable",
      amount: "8.25",
      paidAmount: "1.10",
      currency: divergent === "title" ? "USD" : "BRL",
      status: "partially_paid",
    }],
    entries: [{
      id: "entry",
      accountId: "account",
      yardId,
      occurredAt: now,
      direction: "in",
      amount: "2.35",
      currency: divergent === "entry" ? "USD" : "BRL",
    }],
  };
  const repository = new InMemoryReportRepository();
  repository.setProjectionData(actor.tenantId, data);
  return new ReportService(repository);
}

test("controle BRL consolida o saldo e devolve o lançamento e o título no detalhe", async () => {
  const service = makeService();
  const totals = { confirmedIn: "2.35", confirmedOut: "0.00", forecastIn: "7.15", forecastOut: "0.00" };
  assert.deepEqual(await service.listCashFlowProjection(actor, filters, now), {
    period: { from: date, to: date, timezone: "America/Sao_Paulo" },
    currency: "BRL",
    consolidated: true,
    openingConfirmedBalance: "102.35",
    totals,
    overdueOpen: { receivable: "0.00", payable: "0.00", count: 0 },
    days: [{ date, ...totals, confirmedBalance: "102.35", projectedBalance: "109.50" }],
  });
  assert.deepEqual(await service.listCashFlowProjectionItems(actor, filters, pagination, now), {
    ...pagination,
    total: 2,
    totalAmount: "9.50",
    items: [
      { source: "entry", sourceId: "entry", date, direction: "in", kind: "confirmed", amount: "2.35", currency: "BRL", description: "Recebimento", partyName: null },
      { source: "title", sourceId: "title", date, direction: "in", kind: "forecast", amount: "7.15", currency: "BRL", description: "Título", partyName: null },
    ],
  });
});

const currencyMismatch = {
  name: "ReportError",
  statusCode: 409,
  code: "REPORT_CURRENCY_MISMATCH",
  reason: "currency_mismatch",
};

for (const [source, description] of [
  ["account", "uma conta"],
  ["title", "um título"],
  ["entry", "um lançamento"],
] as const) {
  test(`série rejeita apenas ${description} em USD no recorte BRL`, async () => {
    await assert.rejects(
      makeService(source).listCashFlowProjection(actor, filters, now),
      currencyMismatch,
    );
  });

  test(`detalhe rejeita apenas ${description} em USD no recorte BRL`, async () => {
    await assert.rejects(
      makeService(source).listCashFlowProjectionItems(actor, filters, pagination, now),
      currencyMismatch,
    );
  });
}
