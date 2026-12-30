import { insertFilialSql } from "./helpers/yard-branch-seed.js";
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
      const vehicleType = await tx.vehicleType.create({ data: { tenant_id: tenantId, name: "Automóvel", category: "CAR" } });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, origin_authority: "Autoridade", vehicle_plate: "TST1A23",
        vehicle_type_id: vehicleType.id,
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
    const actor = { tenantId, userId: randomUUID(), roles: ["finance"] };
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
    assert.equal(february.items[0]?.vehicleTypeName, "Automóvel");
    assert.deepEqual(february.items[0]?.lines?.filter((line) => line.days === 1).map((line) => line.unitAmount),
      Array<string>(10).fill("10.00"));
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
        await tx.vehicleType.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tariff.deleteMany({ where: { tenant_id: tenantId } });
        await tx.priceTable.deleteMany({ where: { tenant_id: tenantId } });
        await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      });
      await db.branch.deleteMany({ where: { tenant_id: tenantId } });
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
      const yardA = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio A", address: "Rua Um" } });
      const yardB = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio B", address: "Rua Dois" } });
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
    const report = await service.list({ tenantId, userId: adminId, roles: ["tenant_admin"] }, query);
    assert.deepEqual(report.items.map((item) => item.processId), [ids.processId]);
    assert.equal(report.totals.days, 1);
    assert.equal(report.totals.total, "10.00");

    // A exportação usa o mesmo alcance efetivo: CSV com a mesma linha e o mesmo total.
    const exported = await service.requestExport({ tenantId, userId: adminId, roles: ["tenant_admin"] }, query, "csv");
    assert.equal(exported.status, 200);
    const csv = (exported as { file?: { body: Buffer } }).file!.body.toString("utf8");
    assert.ok(csv.includes(`"${ids.processId}"`), "o CSV tem de trazer o processo do pátio A");
    assert.ok(csv.trimEnd().endsWith('"10.00"'), "o CSV tem de fechar no mesmo total da tela");

    // Contraste: quem tem alcance gravado segue restrito — o pátio B não tem fato e a diária do A não aparece.
    const restrito = await service.list({ tenantId, userId: restritoId, roles: ["tenant_admin"] }, query);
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
      await db.branch.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await db.$disconnect();
    }
  }
});

test("T-04b-06/07/08-db: serviços por UUID, alcance e CSV preservam as alocações", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const selectedId = randomUUID();
  const neighborId = randomUUID();
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Serviços", slug: `services-${tenantId}` } });
    const ids = await withTenantRls(db, tenantId, async (tx) => {
      await tx.user.create({ data: { id: actorId, tenant_id: tenantId, name: "Operador", email: `operator-${actorId}@example.invalid` } });
      const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio", address: "Rua Um" } });
      const otherYard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Outro pátio", address: "Rua Dois" } });
      const profile = await tx.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [] } });
      await tx.serviceCatalog.createMany({ data: [
        { id: selectedId, tenant_id: tenantId, name: "Serviço A", description: "Serviço igual" },
        { id: neighborId, tenant_id: tenantId, name: "Serviço B", description: "Serviço igual" },
      ] });
      const account = await tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Caixa", kind: "cash", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
      const processIds: string[] = [];
      for (const [index, yardId] of [yard.id, yard.id, otherYard.id, yard.id].entries()) {
        const process = await tx.impoundProcess.create({ data: {
          tenant_id: tenantId, profile_id: profile.id, yard_id: yardId, origin_authority: "Autoridade", vehicle_plate: `TST${index}A23`,
          status: "ACTIVE_CUSTODY", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
          regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        } });
        processIds.push(process.id);
        const charges = [];
        for (const [catalogId, amount, quantity, unitAmount] of [
          [selectedId, "15.01", ["0.10", "0.20"][index] ?? "1.00", ["150.10", "75.05"][index] ?? "15.01"],
          [neighborId, "30.02", "1.00", "30.02"],
        ]) {
          charges.push(await tx.processCharge.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "ADDITIONAL", description: "Serviço igual", service_catalog_id: catalogId, quantity, unit_amount: unitAmount, total_amount: amount, currency: "BRL" } }));
        }
        const date = new Date(index === 3 ? "2026-02-01T12:00:00Z" : `2026-01-0${index + 2}T12:00:00Z`);
        const competence = date.toISOString().slice(0, 7);
        const actId = randomUUID();
        const title = await tx.financialTitle.create({ data: { tenant_id: tenantId, direction: "receivable", party_type: "other", party_name: "Cliente", amount: "45.03", currency: "BRL", issue_date: date, due_date: date, paid_amount: "45.03", status: "paid", competencia: competence, source_type: "impound_process", source_id: actId, created_by: actorId, updated_by: actorId } });
        const entry = await tx.financialEntry.create({ data: { tenant_id: tenantId, account_id: account.id, title_id: title.id, direction: "in", amount: "45.03", currency: "BRL", payment_method: "cash", occurred_at: date, competencia: competence, client_action_id: randomUUID(), created_by: actorId, updated_by: actorId } });
        await tx.impoundManualSettlement.create({ data: { id: actId, tenant_id: tenantId, process_id: process.id, actor_user_id: actorId, client_action_id: randomUUID(), request_fingerprint: "0".repeat(64), title_id: title.id, entry_id: entry.id, account_id: account.id, payment_method: "cash", amount: "45.03", paid_at: date, receipt_snapshot: { currency: "BRL" }, created_by: actorId } });
        await tx.impoundManualSettlementLine.createMany({ data: charges.map((charge) => ({ tenant_id: tenantId, settlement_id: actId, charge_id: charge.id, amount: charge.total_amount })) });
      }
      return { yardId: yard.id, processIds };
    });
    const service = new BillingReportService(new PrismaBillingSource(db), { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: ids.yardId }]; } });
    const actor = { tenantId, userId: actorId, roles: ["finance"] };
    const filters = { view: "services", from: "2026-01-01", to: "2026-01-31", yard_id: ids.yardId };
    const query = parseBillingReportQuery({ ...filters, service_catalog_id: selectedId });
    const report = await service.list(actor, query);
    assert.deepEqual(report.items.map((item) => [item.processId, item.amount]), ids.processIds.slice(0, 2).map((id) => [id, "15.01"]));
    assert.equal(report.totals.total, "30.02");
    assert.equal(report.totals.quantity, "0.30");
    const page = await service.list(actor, query, { limit: 1, offset: 1 });
    assert.deepEqual(page.items, report.items.slice(1));
    assert.equal(page.total, 2);
    assert.deepEqual(page.totals, report.totals);
    const neighbor = await service.list(actor, parseBillingReportQuery({ ...filters, service_catalog_id: neighborId }));
    assert.equal(neighbor.totals.total, "60.04");
    assert.equal(neighbor.totals.quantity, "2.00");
    const empty = await service.list(actor, parseBillingReportQuery({ ...filters, service_catalog_id: randomUUID() }));
    assert.deepEqual(empty.items, []);
    assert.equal(empty.totals.quantity, "0.00");
    const exported = await service.requestExport(actor, query, "csv");
    assert.equal(exported.status, 200);
    const csv = (exported as { file?: { body: Buffer } }).file!.body.toString("utf8").trim().split("\r\n");
    assert.deepEqual(csv.slice(1, -1).map((line) => line.split(",")[0]), report.items.map((item) => `"${item.processId}"`));
    assert.deepEqual(csv.at(-1)?.split(",").slice(12), ['"30.02"', '"0.30"']);
  } finally {
    await db.$disconnect();
  }
});
