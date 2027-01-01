import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaPatiosDashboardRepository } from "../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// Regressões funcionais #783-A02/ACH-03/ACH-04. Não afirma cobertura de política RLS.
// Toda a semente é revertida pela transação, inclusive se uma asserção falhar.
test("T-01/T-23-Prisma-db: fronteiras, Liberados e rótulo Pendências Financeiras", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "executar na janela PostgreSQL migrada com DATABASE_URL");
  const client = createPrismaClient(url);
  const rollback = new Error("rollback da semente de estatísticas");
  try {
    await assert.rejects(client.$transaction(async (tx) => {
      const suffix = randomUUID();
      const tenant = await tx.tenant.create({ data: { name: "Estatísticas fictícias", slug: `stats-regression-${suffix}` } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil fictício", scope: "PUBLIC_AGREEMENT" } });
      const branchId = await insertFilialSql(tx, tenant.id);
      const yard = await tx.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio fictício", address: "Rua fictícia, 1" } });
      const start = new Date("2026-11-01T03:00:00.000Z"); // meia-noite de São Paulo, como o serviço monta a janela
      const endExclusive = new Date("2026-12-01T03:00:00.000Z");
      const processes: string[] = [];
      for (const at of [new Date(start.getTime() - 1), start, endExclusive]) {
        const process = await tx.impoundProcess.create({ data: {
          tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements ?? [],
          origin_authority: "Autoridade fictícia", vehicle_unidentified: true,
          unidentified_reason: "Identificação fictícia", status: "RELEASED", entered_at: at,
        } });
        processes.push(process.id);
        await tx.impoundRelease.create({ data: {
          tenant_id: tenant.id, process_id: process.id, status: "COMPLETED",
          released_at: at, settled_total: "0.00",
        } });
      }
      const pending = await tx.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id,
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements ?? [],
        origin_authority: "Autoridade fictícia", vehicle_unidentified: true,
        unidentified_reason: "Identificação fictícia", status: "ACTIVE_CUSTODY", entered_at: start,
      } });
      await tx.processLegalRestriction.create({ data: {
        tenant_id: tenant.id, process_id: pending.id, type: "FINANCING", origin: "MANUAL",
        reason: "Financiamento fictício", valid_from: start,
      } });
      await tx.processCharge.create({ data: {
        tenant_id: tenant.id, process_id: pending.id, kind: "REMOVAL", quantity: 1,
        unit_amount: "10.00", total_amount: "10.00", created_at: start,
      } });
      const result = await new PrismaPatiosDashboardRepository(tx as never).getStatistics({
        tenantId: tenant.id, startDate: "2026-11-01", endDate: "2026-11-30", start, endExclusive, cutoff: endExclusive,
      });
      assert.deepEqual(result.analyticalList.map(({ processId }) => processId).sort(), [processes[1], pending.id].sort());
      assert.equal(result.indicators.find(({ key }) => key === "apprehended")?.count, 2);
      assert.deepEqual(result.indicators.find(({ key }) => key === "released"), {
        key: "released", label: "Liberados", count: 1, percent: "50.00", enabled: true,
      });
      assert.deepEqual(result.indicators.find(({ key }) => key === "financial_pending"), {
        key: "financial_pending", label: "Pendências Financeiras", count: 1, percent: "50.00", enabled: true,
      });
      assert.equal(result.monthlySeries.reduce((sum, point) => sum + point.releases, 0), 1);
      throw rollback;
    }, { timeout: 30_000 }), (error: unknown) => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
