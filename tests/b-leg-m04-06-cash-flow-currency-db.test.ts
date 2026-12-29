import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { ReportError, type ReportActor } from "../src/modules/reports/report.types.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const now = new Date("2026-12-26T15:00:00Z");
const day = "2026-12-26";
const pagination = { limit: 10, offset: 0 };

const mismatch = {
  name: ReportError.name,
  statusCode: 409,
  code: "REPORT_CURRENCY_MISMATCH",
  reason: "currency_mismatch",
};

test("T-17-db recusa mistura de moeda sem gravar nem somar", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "T-17-db requer o Postgres da suíte de banco");
  const client = createPrismaClient(url, { max: 2 });
  t.after(() => client.$disconnect());

  const service = new ReportService(new PrismaReportRepository(client), {
    async listByUserForTenant() {
      return [{ scope_type: "ORGANIZATION" }];
    },
  });

  for (const source of ["título previsto", "lançamento confirmado"] as const) {
    await t.test(source, async (scenario) => {
      const tenantId = randomUUID();
      const yardId = randomUUID();
      const accountId = randomUUID();
      const tenantFilter = { tenant_id: tenantId };
      const financialFilter = { where: tenantFilter, orderBy: { id: "asc" as const } };

      scenario.after(async () => {
        await client.financialEntry.deleteMany({ where: tenantFilter });
        await client.financialTitle.deleteMany({ where: tenantFilter });
        await client.yard.deleteMany({ where: tenantFilter });
        await client.branch.deleteMany({ where: tenantFilter });
        await client.financialAccount.deleteMany({ where: tenantFilter });
        await client.tenant.deleteMany({ where: { id: tenantId } });
      });

      await client.tenant.create({ data: { id: tenantId, name: "Projeção por moeda", slug: `projection-currency-${tenantId}` } });
      await client.financialAccount.create({ data: {
        ...tenantFilter, id: accountId, name: "Conta ativa BRL", currency: "BRL", opening_balance: "100.00", is_active: true,
      } });
      await client.yard.create({ data: {
        ...tenantFilter, branch_id: await insertFilialSql(client, tenantId), id: yardId, name: "Pátio do recorte", address: "Pátio de teste", financial_account_id: accountId,
      } });

      const title = {
        ...tenantFilter,
        yard_id: yardId,
        direction: "receivable",
        party_type: "other",
        party_name: "Parte",
        status: "open",
        amount: "7.00",
        paid_amount: "0.00",
        issue_date: now,
        due_date: now,
        competencia: "2026-12",
      };
      const entry = {
        ...tenantFilter,
        yard_id: yardId,
        account_id: accountId,
        direction: "in",
        amount: "5.00",
        payment_method: "pix",
        occurred_at: now,
        competencia: "2026-12",
      };
      await client.financialTitle.create({ data: { ...title, currency: "BRL" } });
      await client.financialEntry.create({ data: { ...entry, currency: "BRL" } });

      const actor: ReportActor = {
        tenantId,
        userId: randomUUID(),
        roles: ["finance"],
        permissions: ["reports:read", "reports:money:read"],
        explicitPermissions: true,
      };
      const filters = { from: day, to: day, currency: "BRL", yardId };
      const series = () => service.listCashFlowProjection(actor, filters, now);
      const items = () => service.listCashFlowProjectionItems(actor, filters, pagination, now);

      const controlSeries = await series();
      assert.equal(controlSeries.openingConfirmedBalance, "105.00");
      assert.deepEqual(controlSeries.totals, {
        confirmedIn: "5.00", confirmedOut: "0.00", forecastIn: "7.00", forecastOut: "0.00",
      });
      const controlItems = await items();
      assert.deepEqual(controlItems.items.map(({ kind, amount, currency }) => ({ kind, amount, currency })), [
        { kind: "confirmed", amount: "5.00", currency: "BRL" },
        { kind: "forecast", amount: "7.00", currency: "BRL" },
      ]);
      assert.equal(controlItems.total, 2);
      assert.equal(controlItems.totalAmount, "12.00");

      if (source === "título previsto") {
        await client.financialTitle.create({ data: { ...title, currency: "USD" } });
      } else {
        await client.financialEntry.create({ data: { ...entry, currency: "USD" } });
      }

      const financialState = () => Promise.all([
        client.financialAccount.findMany(financialFilter),
        client.financialTitle.findMany(financialFilter),
        client.financialEntry.findMany(financialFilter),
      ]);
      const before = await financialState();

      await assert.rejects(series, mismatch, `série com ${source} em USD`);
      assert.deepEqual(await financialState(), before, "a série não altera os registros financeiros");
      await assert.rejects(items, mismatch, `itens com ${source} em USD`);
      assert.deepEqual(await financialState(), before, "os itens não alteram os registros financeiros");
    });
  }
});
