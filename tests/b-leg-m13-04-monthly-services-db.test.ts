import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";
import { BillingReportService } from "../src/modules/reports/billing/billing.service.js";
import { parseBillingReportQuery } from "../src/modules/reports/billing/billing.validators.js";

test("T-04b-01/02/03/04/05: diárias congeladas e ajuste no mês da referência", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const tenantId = randomUUID();
  const tariffId = randomUUID();
  const service = new BillingReportService(new PrismaBillingSource(db), {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Teste de diárias", slug: `dailies-${tenantId}` } });
    await withTenantRls(db, tenantId, async (tx) => {
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [],
      } });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, origin_authority: "Autoridade", vehicle_plate: "TST1A23",
        status: "ACTIVE_CUSTODY", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
        regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
      const prices = await tx.priceTable.create({ data: { tenant_id: tenantId, name: "Tarifas", currency: "BRL", status: "published", is_active: true } });
      await tx.tariff.create({
        data: { id: tariffId, tenant_id: tenantId, price_table_id: prices.id, service_catalog_id: catalog.id,
          name: "Diária", unit_price: "10.00", currency: "BRL", origin: "test", status: "active", is_active: true },
      });
      const oldDailyId = randomUUID();
      const charge = { tenant_id: tenantId, process_id: process.id, quantity: "1.00", currency: "BRL" };
      const daily = { ...charge, kind: "DAILY", unit_amount: "10.00", total_amount: "10.00", tariff_id: tariffId, service_catalog_id: catalog.id };
      await tx.processCharge.createMany({ data: [
        { ...daily, id: oldDailyId, period_seq: 1, ref_date: new Date("2026-01-31T00:00:00Z") },
        ...Array.from({ length: 9 }, (_, index) => ({
          ...daily, period_seq: index + 2, ref_date: new Date(Date.UTC(2026, 1, index + 1)),
        })),
        { ...daily, period_seq: 11, ref_date: new Date("2026-02-28T00:00:00Z") },
        { ...daily, period_seq: 12, ref_date: new Date("2026-03-01T00:00:00Z") },
        { ...charge, kind: "ADJUSTMENT", ref_date: new Date("2026-02-02T00:00:00Z"), adjustment_of_charge_id: oldDailyId, unit_amount: "0.00", total_amount: "-2.00" },
      ] });
    });
    const actor = { tenantId, userId: randomUUID() };
    const query = parseBillingReportQuery({ view: "monthly_dailies", competence: "2026-02" });
    const february = await service.list(actor, query);
    await withTenantRls(db, tenantId, (tx) => tx.tariff.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: tariffId } },
      data: { unit_price: "88.00" },
    }));
    assert.deepEqual(await service.list(actor, query), february);
    const march = await service.list(actor, parseBillingReportQuery({ view: "monthly_dailies", competence: "2026-03" }));
    assert.equal(february.totals.days, 10);
    assert.equal(february.totals.total, "98.00");
    assert.equal(march.totals.days, 1);
    assert.equal(march.totals.total, "10.00");
    assert.equal(march.series12Months.length, 12);
    assert.deepEqual(march.series12Months.slice(-3), [
      { competence: "2026-01", total: "10.00", currency: "BRL" },
      { competence: "2026-02", total: "98.00", currency: "BRL" },
      { competence: "2026-03", total: "10.00", currency: "BRL" },
    ]);
  } finally {
    try {
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.processCharge.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tariff.deleteMany({ where: { tenant_id: tenantId } });
        await tx.priceTable.deleteMany({ where: { tenant_id: tenantId } });
        await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-04b-07-db: o alcance efetivo do administrador antigo chega à lista e à exportação de diárias", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const tenantId = randomUUID();
  const service = new BillingReportService(new PrismaBillingSource(db), new RlsUserAccessScopeRepository(db));
  const adminId = randomUUID();
  const restritoId = randomUUID();
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Teste de alcance", slug: `alcance-${tenantId}` } });
    const ids = await withTenantRls(db, tenantId, async (tx) => {
      // Administrador antigo: cadastrado, papel tenant_admin, SEM linha em user_access_scopes
      // ⇒ o leitor efetivo (readEffectiveReachForTenant) vale empresa inteira; o cru não alcança nada.
      await tx.user.create({ data: { id: adminId, tenant_id: tenantId, name: "Admin antigo", email: `admin-${adminId}@example.invalid` } });
      const role = await tx.role.create({ data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: adminId, role_id: role.id } });
      // Restrito: MESMO papel, mas com alcance gravado (pátio B) ⇒ segue restrito.
      await tx.user.create({ data: { id: restritoId, tenant_id: tenantId, name: "Restrito", email: `restrito-${restritoId}@example.invalid` } });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: restritoId, role_id: role.id } });
      const yardA = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio A", address: "Rua Um" } });
      const yardB = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio B", address: "Rua Dois" } });
      await tx.userAccessScope.create({ data: { tenant_id: tenantId, user_id: restritoId, scope_type: "YARD", yard_id: yardB.id, created_by: restritoId, updated_by: restritoId } });
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [],
      } });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yardA.id, origin_authority: "Autoridade", vehicle_plate: "TST2B34",
        status: "ACTIVE_CUSTODY", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
        regime_notice_edict_day: 20, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
      const prices = await tx.priceTable.create({ data: { tenant_id: tenantId, name: "Tarifas", currency: "BRL", status: "published", is_active: true } });
      const tariff = await tx.tariff.create({
        data: { tenant_id: tenantId, price_table_id: prices.id, service_catalog_id: catalog.id,
          name: "Diária", unit_price: "10.00", currency: "BRL", origin: "test", status: "active", is_active: true },
      });
      await tx.processCharge.create({ data: {
        tenant_id: tenantId, process_id: process.id, kind: "DAILY", period_seq: 1, ref_date: new Date("2026-02-15T00:00:00Z"),
        quantity: "1.00", unit_amount: "10.00", total_amount: "10.00", currency: "BRL", tariff_id: tariff.id, service_catalog_id: catalog.id,
      } });
      return { processId: process.id };
    });
    const query = parseBillingReportQuery({ view: "monthly_dailies", competence: "2026-02" });

    // O administrador antigo vê a diária do pátio A, que não está em nenhum alcance gravado dele.
    const report = await service.list({ tenantId, userId: adminId }, query);
    assert.deepEqual(report.items.map((item) => item.processId), [ids.processId]);
    assert.equal(report.totals.days, 1);
    assert.equal(report.totals.total, "10.00");

    // A exportação usa o mesmo alcance efetivo: CSV com a mesma linha e o mesmo total.
    const exported = await service.requestExport({ tenantId, userId: adminId }, query, "csv");
    assert.equal(exported.status, 200);
    const csv = (exported as { file?: { body: Buffer } }).file!.body.toString("utf8");
    assert.ok(csv.includes(`"${ids.processId}"`), "o CSV tem de trazer o processo do pátio A");
    assert.ok(csv.trimEnd().endsWith('"10.00"'), "o CSV tem de fechar no mesmo total da tela");

    // Contraste: quem tem alcance gravado segue restrito — o pátio B não tem fato e a diária do A não aparece.
    const restrito = await service.list({ tenantId, userId: restritoId }, query);
    assert.deepEqual(restrito.items, []);
    assert.equal(restrito.totals.days, 0);
    assert.equal(restrito.totals.total, "0.00");
  } finally {
    try {
      await withTenantRls(db, tenantId, async (tx) => {
        // A exportação grava audit_logs (FK Restrict no tenant): apagar no contexto da organização, antes do tenant.
        await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
        await tx.processCharge.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tariff.deleteMany({ where: { tenant_id: tenantId } });
        await tx.priceTable.deleteMany({ where: { tenant_id: tenantId } });
        await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
        await tx.role.deleteMany({ where: { tenant_id: tenantId } });
        await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId } });
      });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await db.$disconnect();
    }
  }
});
