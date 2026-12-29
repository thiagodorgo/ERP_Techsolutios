import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-15-db usa occurred_at e due_date no fuso de negócio", {
  skip: databaseUrl ? false : "DATABASE_URL ausente",
}, async (context) => {
  assert.ok(databaseUrl);
  const prisma = createPrismaClient(databaseUrl, { max: 2 });
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const accountId = randomUUID();
  const openingEntryId = randomUUID();
  const closingEntryId = randomUUID();
  const todayTitleId = randomUUID();
  const tomorrowTitleId = randomUUID();

  context.after(async () => {
    try {
      await prisma.$transaction([
        prisma.financialEntry.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.financialTitle.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.financialAccountYard.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.financialAccount.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.yard.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.branch.deleteMany({ where: { tenant_id: tenantId } }),
        prisma.tenant.deleteMany({ where: { id: tenantId } }),
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });

  // São Paulo ainda estava em UTC−02 no início do dia 16; o dia 17 começou em UTC−03.
  const beforeToday = new Date("2019-02-16T01:59:59.999Z");
  const startToday = new Date("2019-02-16T02:00:00.000Z");
  const beforeTomorrow = new Date("2019-02-17T02:59:59.999Z");
  const startTomorrow = new Date("2019-02-17T03:00:00.000Z");
  const today = "2019-02-16";
  const tomorrow = "2019-02-17";

  const entry = {
    tenant_id: tenantId,
    yard_id: yardId,
    account_id: accountId,
    currency: "BRL",
    direction: "in",
    payment_method: "pix",
    competencia: "2019-02",
    created_at: new Date("2019-02-18T12:00:00.000Z"),
  };
  const title = {
    tenant_id: tenantId,
    yard_id: yardId,
    currency: "BRL",
    direction: "receivable",
    party_type: "other",
    party_name: "Parte sintética",
    competencia: "2019-02",
    issue_date: new Date("2019-02-12T12:00:00.000Z"),
  };
<<<<<<< HEAD
  await prisma.tenant.create({ data: { id: tenantId, name: "Caixa sintético", slug: `cash-day-${tenantId}` } });
  const branchId = await insertFilialSql(prisma, tenantId);
  await prisma.$transaction([
    prisma.yard.create({ data: { id: yardId, tenant_id: tenantId, branch_id: branchId, name: "Pátio sintético", address: "Endereço sintético" } }),
    prisma.financialAccount.create({ data: { id: accountId, tenant_id: tenantId, name: "Conta sintética", currency: "BRL", opening_balance: "0.00" } }),
    prisma.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: accountId, yard_id: yardId } }),
    prisma.financialEntry.createMany({ data: [
=======
  await prisma.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, name: "Caixa sintético", slug: `cash-day-${tenantId}` } });
    const branchId = await insertFilialSql(tx, tenantId);
    await tx.yard.create({ data: { id: yardId, tenant_id: tenantId, branch_id: branchId, name: "Pátio sintético", address: "Endereço sintético" } });
    await tx.financialAccount.create({ data: { id: accountId, tenant_id: tenantId, name: "Conta sintética", currency: "BRL", opening_balance: "0.00" } });
    await tx.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: accountId, yard_id: yardId } });
    await tx.financialEntry.createMany({ data: [
>>>>>>> feat/n9zsrvsrv6
      { ...entry, occurred_at: beforeToday, amount: "0.17" },
      { ...entry, id: openingEntryId, occurred_at: startToday, amount: "0.11" },
      { ...entry, id: closingEntryId, occurred_at: beforeTomorrow, direction: "out", amount: "0.07" },
      { ...entry, occurred_at: startTomorrow, amount: "0.37" },
    ] });
    await tx.financialTitle.createMany({ data: [
      { ...title, due_date: beforeToday, amount: "0.19" },
      { ...title, id: todayTitleId, due_date: startToday, amount: "0.30", paid_amount: "0.07", status: "partially_paid" },
      { ...title, id: tomorrowTitleId, due_date: startTomorrow, amount: "0.45", direction: "payable" },
    ] });
  });

  const actor: ReportActor = {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["reports:read", "reports:money:read"],
    explicitPermissions: true,
  };
  const service = new ReportService(new PrismaReportRepository(prisma), {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const filters = { from: today, to: tomorrow, currency: "BRL" };
  const series = await service.listCashFlowProjection(actor, filters, startToday);
  const detail = await service.listCashFlowProjectionItems(actor, filters, { limit: 10, offset: 0 }, startToday);

  assert.deepEqual(series.period, { from: today, to: tomorrow, timezone: "America/Sao_Paulo" });
  assert.deepEqual(series.days.map(({ date, confirmedIn, confirmedOut, forecastIn, forecastOut }) => ({
    date, confirmedIn, confirmedOut, forecastIn, forecastOut,
  })), [
    { date: today, confirmedIn: "0.11", confirmedOut: "0.07", forecastIn: "0.23", forecastOut: "0.00" },
    { date: tomorrow, confirmedIn: "0.00", confirmedOut: "0.00", forecastIn: "0.00", forecastOut: "0.45" },
  ]);
  assert.deepEqual(series.totals, { confirmedIn: "0.11", confirmedOut: "0.07", forecastIn: "0.23", forecastOut: "0.45" });
  assert.deepEqual(series.overdueOpen, { receivable: "0.19", payable: "0.00", count: 1 });
  const items = detail.items.map(({ source, sourceId, date, kind, direction, amount }) => ({
    source, sourceId, date, kind, direction, amount,
  }));
  assert.equal(items.length, 4);
  assert.deepEqual(new Set(items), new Set([
    { source: "entry", sourceId: openingEntryId, date: today, kind: "confirmed", direction: "in", amount: series.totals.confirmedIn },
    { source: "entry", sourceId: closingEntryId, date: today, kind: "confirmed", direction: "out", amount: series.totals.confirmedOut },
    { source: "title", sourceId: todayTitleId, date: today, kind: "forecast", direction: "in", amount: series.totals.forecastIn },
    { source: "title", sourceId: tomorrowTitleId, date: tomorrow, kind: "forecast", direction: "out", amount: series.totals.forecastOut },
  ]));
  assert.equal(detail.total, 4);
  assert.equal(detail.totalAmount, "0.86");
});
