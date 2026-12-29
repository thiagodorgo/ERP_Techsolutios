import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

const entryCount = 5_000;
const titleCount = 5_000;
const selectedCount = entryCount + titleCount;
const pageSize = 128;
const today = "2026-12-26";
const tomorrow = "2026-12-27";
const todayNoon = new Date(`${today}T12:00:00Z`);
const tomorrowNoon = new Date(`${tomorrow}T12:00:00Z`);

function toCents(amount: string): bigint {
  return BigInt(new Prisma.Decimal(amount).times(100).toString());
}

test("T-16-db mantém lista total paginação e volume no mesmo conjunto", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "T-16 requer DATABASE_URL de um PostgreSQL de teste provisionado");

  const client = createPrismaClient(url, { max: 2 });
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const accountId = randomUUID();
  t.after(async () => {
    try {
      await client.financialEntry.deleteMany({ where: { tenant_id: tenantId } });
      await client.financialTitle.deleteMany({ where: { tenant_id: tenantId } });
      await client.financialAccountYard.deleteMany({ where: { tenant_id: tenantId } });
      await client.financialAccount.deleteMany({ where: { tenant_id: tenantId } });
      await client.yard.deleteMany({ where: { tenant_id: tenantId } });
      await client.branch.deleteMany({ where: { tenant_id: tenantId } });
      await client.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await client.$disconnect();
    }
  });

  await client.tenant.create({ data: { id: tenantId, name: "Volume de caixa", slug: `cash-flow-volume-${tenantId}` } });
  await client.yard.create({ data: { id: yardId, tenant_id: tenantId, branch_id: await insertFilialSql(client, tenantId), name: "Pátio", address: "Endereço sintético" } });
  await client.financialAccount.create({
    data: { id: accountId, tenant_id: tenantId, name: "Conta", currency: "BRL", opening_balance: "0.00" },
  });
  await client.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: accountId, yard_id: yardId } });

  const rowId = (sequence: number) => `${tenantId.slice(0, 24)}${sequence.toString(16).padStart(12, "0")}`;
  const common = { tenant_id: tenantId, yard_id: yardId, currency: "BRL", competencia: "2026-12" };
  const entry = { ...common, account_id: accountId, payment_method: "pix", occurred_at: todayNoon };
  const title = {
    ...common,
    party_type: "other",
    party_name: "Contraparte sintética",
    issue_date: new Date("2026-12-01T12:00:00Z"),
    amount: "0.30",
    status: "partially_paid",
  };

  // IDs menores nos títulos e no dia mais recente, para que ordenar só pelo ID falhe.
  const lateTitleCount = 8;
  const entries = Array.from({ length: entryCount }, (_, index) => ({
    ...entry,
    id: rowId(titleCount + index),
    direction: index % 2 === 0 ? "in" : "out",
    amount: index % 2 === 0 ? "0.10" : "0.20",
  }));
  const titles = Array.from({ length: titleCount }, (_, index) => ({
    ...title,
    id: rowId(index),
    due_date: index < lateTitleCount ? tomorrowNoon : todayNoon,
    direction: index % 2 === 0 ? "receivable" : "payable",
    paid_amount: index % 2 === 0 ? "0.23" : "0.19",
  }));
  const entrySeed = await client.financialEntry.createMany({ data: [
    ...entries.slice().reverse(),
    { ...entry, direction: "in", amount: "999.00", deleted_at: todayNoon },
    { ...entry, direction: "in", amount: "999.00", occurred_at: tomorrowNoon },
  ] });
  const titleSeed = await client.financialTitle.createMany({ data: [
    ...titles.slice().reverse(),
    { ...title, direction: "payable", status: "cancelled", due_date: todayNoon },
    { ...title, direction: "payable", due_date: new Date("2026-12-28T12:00:00Z") },
  ] });
  assert.equal(entrySeed.count, entryCount + 2);
  assert.equal(titleSeed.count, titleCount + 2);

  const service = new ReportService(new PrismaReportRepository(client));
  const actor: ReportActor = { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
  const filters = { from: today, to: tomorrow, currency: "BRL", yardId };

  const measure = async <Result>(label: string, query: () => Promise<Result>) => {
    const start = performance.now();
    try {
      return await query();
    } finally {
      t.diagnostic(`T-16 volume=${selectedCount} ${label} duração_ms=${(performance.now() - start).toFixed(1)}`);
    }
  };

  const series = await measure("série", () => service.listCashFlowProjection(actor, filters, todayNoon));
  assert.deepEqual(series.totals, {
    confirmedIn: "250.00", confirmedOut: "500.00", forecastIn: "175.00", forecastOut: "275.00",
  });
  const seriesCents = Object.values(series.totals).reduce((sum, amount) => sum + toCents(amount), 0n);
  assert.equal(seriesCents, 120_000n);

  const expectedIds = [
    ...entries.map(({ id }) => id),
    ...titles.slice(lateTitleCount).map(({ id }) => id),
    ...titles.slice(0, lateTitleCount).map(({ id }) => id),
  ];
  // A série não expõe contagem de itens do período. A seleção semeada é o oráculo da contagem.
  const lastOffset = Math.floor((selectedCount - 1) / pageSize) * pageSize;
  for (const [label, offset] of [
    ["primeira", 0],
    ["transição realizado/previsto", entryCount - 1],
    ["última", lastOffset],
    ["vazia", selectedCount],
  ] as const) {
    const page = await measure(label, () =>
      service.listCashFlowProjectionItems(actor, filters, { limit: pageSize, offset }, todayNoon));
    assert.deepEqual(
      { total: page.total, totalCents: toCents(page.totalAmount) },
      { total: selectedCount, totalCents: seriesCents },
      `${label}: contagem e centavos devem refletir a seleção inteira`,
    );
    assert.equal(page.totalAmount, "1200.00");
    assert.deepEqual({ limit: page.limit, offset: page.offset }, { limit: pageSize, offset });
    assert.deepEqual(
      page.items.map(({ sourceId }) => sourceId),
      expectedIds.slice(offset, offset + pageSize),
      `${label}: composição e ordenação por data, tipo e ID`,
    );
  }
});
