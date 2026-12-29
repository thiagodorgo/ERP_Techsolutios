// Banco próprio do CI: não executado na máquina do dev. A consulta usa o repositório Prisma real sob RLS.
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { queryCashFlowProjection, queryCashFlowProjectionItems } from "../src/modules/reports/report.cash-flow.repository.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { ReportError, type ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
if (!url) {
  test("B-LEG-M04-06 projeção em PostgreSQL requer DATABASE_URL", { skip: "DATABASE_URL ausente" });
} else {
  const admin = createPrismaClient(url, { max: 2 });
  const tenant = randomUUID(); const yardA = randomUUID(); const yardB = randomUUID(); const account = randomUUID(); const off = randomUUID();
  const actor: ReportActor = { tenantId: tenant, userId: randomUUID(), roles: ["finance"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
  const entryId = randomUUID(); const partialId = randomUUID();
  const now = new Date("2026-12-26T12:00:00Z");
  let role: Awaited<ReturnType<typeof createEphemeralRole>>;
  let org: ReportService; let restricted: ReportService;
  test.before(async () => {
    role = await createEphemeralRole(admin, url, (connection) => createPrismaClient(connection, { max: 2 }));
    const posture = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    await admin.tenant.create({ data: { id: tenant, name: "Projeção", slug: `projection-${tenant}` } });
    await admin.yard.createMany({ data: [{ id: yardA, tenant_id: tenant, branch_id: await insertFilialSql(admin, tenant), name: "A", address: "A" }, { id: yardB, tenant_id: tenant, branch_id: await insertFilialSql(admin, tenant), name: "B", address: "B" }] });
    await admin.financialAccount.create({ data: { id: account, tenant_id: tenant, name: "Conta", currency: "BRL", opening_balance: "100.00" } });
    await admin.financialAccountYard.createMany({ data: [{ tenant_id: tenant, account_id: account, yard_id: yardA }, { tenant_id: tenant, account_id: account, yard_id: yardB }] });
    await admin.financialEntry.create({ data: { id: entryId, description: "Recebimento", tenant_id: tenant, account_id: account, yard_id: yardA, direction: "in", amount: "5.00", currency: "BRL", payment_method: "pix", occurred_at: new Date("2026-12-26T15:00:00Z"), competencia: "2026-12" } });
    await admin.financialAccount.create({ data: { id: off, tenant_id: tenant, name: "Desativada", currency: "BRL", opening_balance: "0.00", is_active: false } });
    await admin.financialEntry.create({ data: { tenant_id: tenant, account_id: off, yard_id: yardA, direction: "in", amount: "50.00", currency: "BRL", payment_method: "pix", occurred_at: new Date("2026-12-26T15:00:00Z"), competencia: "2026-12" } });
    const common = { tenant_id: tenant, party_type: "other", party_name: "Parte", currency: "BRL", competencia: "2026-12", issue_date: new Date("2026-12-01T12:00:00Z") };
    await admin.financialTitle.createMany({ data: [
      { ...common, id: partialId, description: "Parcela", yard_id: yardA, direction: "receivable", amount: "9.00", paid_amount: "2.00", status: "partially_paid", due_date: new Date("2026-12-26T00:00:00Z") },
      { ...common, yard_id: yardA, direction: "receivable", amount: "0.10", due_date: new Date("2026-12-27T12:00:00Z") },
      { ...common, yard_id: yardA, direction: "receivable", amount: "0.20", due_date: new Date("2026-12-28T12:00:00Z") },
      { ...common, yard_id: yardA, direction: "payable", amount: "8.00", paid_amount: "3.00", status: "partially_paid", due_date: new Date("2026-12-25T12:00:00Z") },
      { ...common, yard_id: yardB, direction: "receivable", amount: "999.00", due_date: new Date("2026-12-26T12:00:00Z") },
    ] });
    org = new ReportService(new PrismaReportRepository(role.client), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
    restricted = new ReportService(new PrismaReportRepository(role.client), { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardA }]; } });
  });
  test.after(async () => {
    await role?.drop();
    await admin.financialEntry.deleteMany({ where: { tenant_id: tenant } });
    await admin.financialTitle.deleteMany({ where: { tenant_id: tenant } });
    await admin.financialAccountYard.deleteMany({ where: { tenant_id: tenant } });
    await admin.financialAccount.deleteMany({ where: { tenant_id: tenant } });
    await admin.yard.deleteMany({ where: { tenant_id: tenant } });
    await admin.branch.deleteMany({ where: { tenant_id: tenant } });
    await admin.tenant.deleteMany({ where: { id: tenant } });
    await admin.$disconnect();
  });
  test("T-11/T-14-db saldo futuro inclui movimento entre hoje e from e vencido fica separado", async () => {
    const result = await org.listCashFlowProjection(actor, { from: "2026-12-28", to: "2026-12-28", currency: "BRL" }, now);
    assert.equal(result.openingConfirmedBalance, "105.00");
    assert.deepEqual(result.totals, { confirmedIn: "0.00", confirmedOut: "0.00", forecastIn: "0.20", forecastOut: "0.00" });
    assert.deepEqual(result.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
    assert.equal(result.days[0]?.projectedBalance, "1111.30");
  });
  test("-db filtro por pátio omite o saldo da conta que serve a dois, e conta desativada sai do realizado", async () => {
    const day = { from: "2026-12-26", to: "2026-12-26", currency: "BRL" };
    const filtered = await org.listCashFlowProjection(actor, { ...day, yardId: yardA }, now);
    assert.equal(filtered.consolidated, false); assert.equal(filtered.openingConfirmedBalance, null);
    assert.equal(filtered.totals.confirmedIn, "5.00"); assert.equal(filtered.totals.forecastIn, "7.00");
    const whole = await org.listCashFlowProjection(actor, day, now);
    assert.equal(whole.totals.confirmedIn, "5.00"); assert.equal(whole.openingConfirmedBalance, "105.00");
  });
  test("T-07F-01-db os quatro períodos conservam o acumulado após o último movimento", async () => {
    const from = "2026-12-26";
    const ends = [[7, "2027-01-01"], [30, "2027-01-24"], [60, "2027-02-23"], [90, "2027-03-25"]] as const;
    for (const [days, to] of ends) {
      const result = await org.listCashFlowProjection(actor, { from, to, currency: "BRL" }, now);
      assert.equal(result.days.length, days);
      assert.equal(result.days[0]?.date, from);
      assert.equal(result.days.at(-1)?.date, to);
      assert.deepEqual(result.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "1006.30", forecastOut: "0.00" });
      assert.equal(result.days.at(-1)?.projectedBalance, "1111.30");
    }
  });

  test("-db from passado recusa 422", async () => {
    await assert.rejects(org.listCashFlowProjection(actor, { from: "2026-12-25", to: "2026-12-26", currency: "BRL" }, now), (error: unknown) => error instanceof ReportError && error.statusCode === 422 && error.reason === "projection_from_in_past");
  });
  test("T-13-db conta de dois pátios omite todos os saldos para quem alcança apenas um", async () => {
    const result = await restricted.listCashFlowProjection(actor, { from: "2026-12-26", to: "2026-12-26", currency: "BRL" }, now);
    assert.equal(result.consolidated, false); assert.equal(result.openingConfirmedBalance, null);
    assert.deepEqual(result.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.00" });
    assert.deepEqual(result.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
    assert.deepEqual(result.days, [{ date: "2026-12-26", confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.00", confirmedBalance: null, projectedBalance: null }]);
  });

  test("T-PROJ-ITENS-01-db reconcilia a série e preserva totais na última página e além dela", async () => {
    const day = { from: "2026-12-26", to: "2026-12-26", currency: "BRL" };
    const series = await restricted.listCashFlowProjection(actor, day, now);
    const first = await restricted.listCashFlowProjectionItems(actor, day, { limit: 1, offset: 0 }, now);
    const second = await restricted.listCashFlowProjectionItems({ ...actor, permissions: [...actor.permissions, "parties:read_personal"] }, day, { limit: 2, offset: 1 }, now);
    assert.deepEqual(first, {
      items: [{ source: "entry", sourceId: entryId, date: day.from, direction: "in", kind: "confirmed", amount: "5.00", currency: "BRL", description: "Recebimento", partyName: null }],
      total: 2, totalAmount: "12.00", limit: 1, offset: 0,
    });
    assert.deepEqual(second, {
      items: [{ source: "title", sourceId: partialId, date: day.from, direction: "in", kind: "forecast", amount: "7.00", currency: "BRL", description: "Parcela", partyName: "Parte" }],
      total: 2, totalAmount: "12.00", limit: 2, offset: 1,
    });
    const masked = await restricted.listCashFlowProjectionItems(actor, day, { limit: 2, offset: 1 }, now);
    assert.deepEqual(masked, { ...second, items: [{ ...second.items[0], partyName: "P.", description: "Título" }] });
    assert.deepEqual(await restricted.listCashFlowProjectionItems(actor, day, { limit: 2, offset: 2 }, now),
      { items: [], total: 2, totalAmount: "12.00", limit: 2, offset: 2 });
    assert.deepEqual(series.totals, { confirmedIn: first.items[0]?.amount, confirmedOut: "0.00", forecastIn: second.items[0]?.amount, forecastOut: "0.00" });
    assert.deepEqual(series.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
    const future = await restricted.listCashFlowProjectionItems(actor, { ...day, from: "2026-12-28", to: "2026-12-28" }, { limit: 50, offset: 0 }, now);
    assert.deepEqual(future.items.map((item) => item.amount), ["0.20"]);
    assert.equal(future.totalAmount, "0.20");
  });

  test("T-17-db recusa moeda incompatível no saldo anterior em série e detalhe", async (t) => {
    const filters = { from: "2026-12-27", to: "2026-12-27", currency: "BRL" };
    const page = { limit: 50, offset: 0 };
    const series = () => org.listCashFlowProjection(actor, filters, now);
    const items = () => org.listCashFlowProjectionItems(actor, filters, page, now);
    const expected = { statusCode: 409, code: "REPORT_CURRENCY_MISMATCH", reason: "currency_mismatch" };
    const cleanSeries = await series();
    const cleanItems = await items();
    assert.equal(cleanSeries.openingConfirmedBalance, "105.00");
    assert.equal(cleanItems.totalAmount, "0.10");

    const id = randomUUID();
    const where = { id, tenant_id: tenant };
    t.after(async () => { await admin.financialEntry.deleteMany({ where }); });
    await admin.financialEntry.create({ data: {
      ...where, account_id: account, yard_id: yardA, direction: "in", amount: "4.00", currency: "USD",
      payment_method: "pix", occurred_at: new Date("2026-12-25T12:00:00Z"), competencia: "2026-12",
    } });
    await assert.rejects(series(), expected);
    await assert.rejects(items(), expected);

    await admin.financialEntry.updateMany({ where, data: { deleted_at: now } });
    assert.deepEqual(await series(), cleanSeries);
    assert.deepEqual(await items(), cleanItems);
  });

  // B-LEG-M04-06 06a (d1nm0406provas-2712, T-12 · CA A-02/A-11) — DUAS organizações no mesmo
  // PostgreSQL, ator da organização A sob o papel efêmero SEM bypass (rolsuper=false e
  // rolbypassrls=false, medidos no before): série, detalhe e totais de A nunca cruzam para B,
  // organização forjada no filtro é ignorada (a autoridade mora no ator) e, sob o GUC de A,
  // consulta direta nas tabelas com política RLS não enxerga nenhuma linha de B.
  test("T-12-db isola organizações na série no detalhe e nos totais", async (t) => {
    const tenantB = randomUUID(); const yardBorg = randomUUID(); const accountBorg = randomUUID();
    const entryBorg = randomUUID(); const titleBorg = randomUUID();
    await admin.tenant.create({ data: { id: tenantB, name: "Org B", slug: `projection-b-${tenantB}` } });
    await admin.yard.create({ data: { id: yardBorg, tenant_id: tenantB, branch_id: await insertFilialSql(admin, tenantB), name: "Pátio B", address: "B" } });
    await admin.financialAccount.create({ data: { id: accountBorg, tenant_id: tenantB, name: "Conta B", currency: "BRL", opening_balance: "777.00" } });
    await admin.financialAccountYard.create({ data: { tenant_id: tenantB, account_id: accountBorg, yard_id: yardBorg } });
    await admin.financialEntry.create({ data: { id: entryBorg, description: "Movimento B", tenant_id: tenantB, account_id: accountBorg, yard_id: yardBorg, direction: "in", amount: "123.00", currency: "BRL", payment_method: "pix", occurred_at: new Date("2026-12-26T15:00:00Z"), competencia: "2026-12" } });
    await admin.financialTitle.create({ data: { id: titleBorg, description: "Título B", tenant_id: tenantB, yard_id: yardBorg, party_type: "other", party_name: "Parte B", currency: "BRL", competencia: "2026-12", issue_date: new Date("2026-12-01T12:00:00Z"), direction: "receivable", amount: "456.00", paid_amount: "0.00", status: "open", due_date: new Date("2026-12-26T12:00:00Z") } });
    t.after(async () => {
      await admin.financialTitle.deleteMany({ where: { tenant_id: tenantB } });
      await admin.financialEntry.deleteMany({ where: { tenant_id: tenantB } });
      await admin.financialAccountYard.deleteMany({ where: { tenant_id: tenantB } });
      await admin.financialAccount.deleteMany({ where: { tenant_id: tenantB } });
      await admin.yard.deleteMany({ where: { tenant_id: tenantB } });
      await admin.branch.deleteMany({ where: { tenant_id: tenantB } });
      await admin.tenant.deleteMany({ where: { id: tenantB } });
    });
    const day = { from: "2026-12-26", to: "2026-12-26", currency: "BRL" };
    const pagination = { limit: 50, offset: 0 };
    const series = await org.listCashFlowProjection(actor, day, now);
    const items = await org.listCashFlowProjectionItems(actor, day, pagination, now);
    assert.equal(series.openingConfirmedBalance, "105.00");
    assert.equal(series.totals.confirmedIn, "5.00");
    assert.deepEqual(series.overdueOpen, { receivable: "0.00", payable: "5.00", count: 1 });
    const restrictedSeries = await restricted.listCashFlowProjection(actor, day, now);
    assert.deepEqual(restrictedSeries.totals, { confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.00" });
    const restrictedItems = await restricted.listCashFlowProjectionItems(actor, day, pagination, now);
    assert.equal(restrictedItems.total, 2);
    assert.deepEqual(restrictedItems.items.map((item) => item.sourceId).sort(), [entryId, partialId].sort());
    // A organização B (uuids e valores distintos: 777/123/456/"Parte B") NUNCA aparece na série,
    // no detalhe nem nos totais de A — em nenhum dos dois recortes (inteira e pátio único).
    const serialized = JSON.stringify({ series, items, restrictedSeries, restrictedItems });
    for (const forbidden of [tenantB, yardBorg, accountBorg, entryBorg, titleBorg, "777.00", "123.00", "456.00", "Parte B", "Movimento B", "Título B"]) {
      assert.equal(serialized.includes(forbidden), false, `vazou: ${forbidden}`);
    }
    // Organização forjada na consulta é ignorada: resultado IDÊNTICO ao da consulta sem o forge.
    const forgedSeries = await org.listCashFlowProjection(actor, { ...day, tenant_id: tenantB } as never, now);
    assert.deepEqual(forgedSeries, series);
    const forgedItems = await org.listCashFlowProjectionItems(actor, { ...day, tenant_id: tenantB } as never, pagination, now);
    assert.deepEqual(forgedItems, items);
    // Papel sem bypass + GUC do tenant A: consulta DIRETA nas tabelas de política RLS
    // (financial_titles_tenant_isolation / financial_entries_tenant_isolation) não vê linha de B.
    const leaked = await withTenantRls(role.client, tenant, (tx) => tx.$queryRaw<Array<{ tenant_id: string }>>`
      SELECT tenant_id::text FROM financial_titles WHERE tenant_id = ${tenantB}::uuid
      UNION ALL
      SELECT tenant_id::text FROM financial_entries WHERE tenant_id = ${tenantB}::uuid
    `);
    assert.deepEqual(leaked, []);
    // Camada do PREDICADO provada sem a proteção da RLS (o admin ignora as políticas): aqui só o
    // `tenant_id = input.tenantId` das consultas separa as organizações. É a sonda que derruba a
    // mutação M-02 do plano (ausência do predicado tenant no helper projectionScope) mesmo quando
    // a RLS mascararia o vazamento no fluxo do serviço.
    const input = { tenantId: tenant, today: "2026-12-26", from: "2026-12-26", to: "2026-12-26", currency: "BRL", organizationWide: true, allowedBranchIds: [], allowedYardIds: [] };
    const rawSeries = await queryCashFlowProjection(admin, input);
    const rawItems = await queryCashFlowProjectionItems(admin, { ...input, limit: 50, offset: 0 });
    assert.equal(rawSeries.consolidated, true);
    assert.equal(rawSeries.openingConfirmedBalance, "105.00");
    assert.equal(rawItems.total, 3);
    assert.equal(rawItems.totalAmount, "1011.00");
    const rawSerialized = JSON.stringify({ rawSeries, rawItems });
    for (const forbidden of [tenantB, yardBorg, accountBorg, entryBorg, titleBorg, "777.00", "123.00", "456.00", "Parte B", "Movimento B", "Título B"]) {
      assert.equal(rawSerialized.includes(forbidden), false, `predicado vazou: ${forbidden}`);
    }
  });
}
