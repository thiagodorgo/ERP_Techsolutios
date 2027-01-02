import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

if (!process.env.DATABASE_URL) {
  test("L17 -db: executado na janela PostgreSQL do GitHub", { skip: "DATABASE_URL é fornecida pelo job postgres" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaAuctionAccountingStore } = await import("../src/modules/auction/auction-accounting.prisma.js");
  const { createApp } = await import("../src/app.js");
  const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
  const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");

  test("L17 -db: dinheiro e abatimento confirmam juntos; crédito sem lastro é recusado pelo banco", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!), mark = randomUUID();
    const tenant = await db.tenant.create({ data: { name: `Prestação de teste ${mark}`, slug: `accounting-${mark}`, modules: ["dashboard", "patios", "finance"] } });
    let server: Server | undefined;
    const roleIds: string[] = [];
    try {
      const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Atendente de teste", email: `accounting-${mark}@example.invalid`, status: "active" } });
      const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestão de teste", scope: "tenant" } });
      roleIds.push(role.id);
      for (const key of ["impound:read", "impound:transition", "charging:read", "charging:settle"]) {
        const permission = await ensurePermission(db, key);
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
      await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      const account = await db.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta de teste", kind: "bank", currency: "BRL", is_active: true, opening_balance: 0 } });
      const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: await insertFilialSql(db, tenant.id), name: "Pátio de teste", address: "Endereço sintético", financial_account_id: account.id, timezone: "America/Sao_Paulo" } });
      const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: [] } });
      const now = new Date();
      const process = await db.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id, status: "AUCTION_CLOSED",
        origin_authority: "Autoridade municipal", vehicle_unidentified: false, vehicle_plate: "ABC1D23",
        entered_at: now, frozen_at: now, custody_seq_head: 0,
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap,
        regime_release_requirements: [],
      } });
      const charge = await db.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "1000.00", total_amount: "1000.00", currency: "BRL" } });
      await db.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: process.id, round_number: 1, conduct: "AUCTIONEER", status: "LOTTED" } });
      await db.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: process.id, round_number: 1, outcome: "SOLD", sold_amount: "5000.00", recorded_by: user.id } });
      await assert.rejects(withTenantRls(db, tenant.id, (tx) => tx.$executeRaw`UPDATE process_charges SET paid_amount=1 WHERE tenant_id=${tenant.id}::uuid AND id=${charge.id}::uuid`));
      assert.equal((await db.processCharge.findFirstOrThrow({ where: { tenant_id: tenant.id, id: charge.id } })).paid_amount.toFixed(2), "0.00");
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email!, roles: ["manager"] });
      server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db)).listen(0, "127.0.0.1");
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${process.id}/auction/accounting`;
      const input = { client_action_id: randomUUID(), statement_reference: "PRESTACAO-TESTE", received_cents: 33333 };
      const post = async () => {
        const reply = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/patios/leiloes" }, body: JSON.stringify(input) });
        return { status: reply.status, body: await reply.json() as { data?: { remainingDebtCents: number }; error?: { reason: string } } };
      };
      const original = PrismaAuctionAccountingStore.prototype.insert;
      let rejectedSnapshot: unknown;
      PrismaAuctionAccountingStore.prototype.insert = async function(receipt) {
        const actualTx = (this as unknown as { tx: import("@prisma/client").Prisma.TransactionClient }).tx;
        const proxy = new Proxy(actualTx, { get(target, key) {
          if (key === "$executeRaw") return async (strings: TemplateStringsArray, ...values: unknown[]) => {
            const snapshot = JSON.parse(String(values.at(-1))) as Record<string,unknown>;
            values[values.length-1] = JSON.stringify({ ...snapshot, receivedCents: null });
            return target.$executeRaw(strings,...values);
          };
          return Reflect.get(target,key);
        } });
        try { await original.call(new PrismaAuctionAccountingStore(proxy),receipt); }
        catch(error) { rejectedSnapshot=error; throw error; }
      };
      try { const refused=await post(); assert.ok(refused.status>=400 && refused.status<600,JSON.stringify(refused.body)); }
      finally { PrismaAuctionAccountingStore.prototype.insert=original; }
      assert.match(String(rejectedSnapshot),/auction_accounting_snapshot_chk/);
      assert.equal(await db.financialEntry.count({where:{tenant_id:tenant.id}}),0);
      assert.equal(await db.financialTitle.count({where:{tenant_id:tenant.id}}),0);
      assert.equal((await db.processCharge.findFirstOrThrow({where:{tenant_id:tenant.id,id:charge.id}})).paid_amount.toFixed(2),"0.00");

      PrismaAuctionAccountingStore.prototype.insert = async function (receipt) { await original.call(this, receipt); if (receipt.processId === process.id) throw Object.assign(new Error("falha sintética após o recibo"), { code: "ECONNRESET" }); };
      try { assert.equal((await post()).status, 500); } finally { PrismaAuctionAccountingStore.prototype.insert = original; }
      assert.equal(await db.financialEntry.count({ where: { tenant_id: tenant.id } }), 0);
      assert.equal(await db.financialTitle.count({ where: { tenant_id: tenant.id } }), 0);
      assert.equal(await db.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: process.id } }), 0);
      assert.equal((await db.processCharge.findFirstOrThrow({ where: { tenant_id: tenant.id, id: charge.id } })).paid_amount.toFixed(2), "0.00");
      const done = await post();
      assert.equal(done.status, 201, JSON.stringify(done.body));
      assert.equal(done.body.data?.remainingDebtCents, 66667);
      assert.equal((await post()).status, 200);
      assert.equal(await db.financialEntry.count({ where: { tenant_id: tenant.id } }), 1);
      assert.equal((await db.processCharge.findFirstOrThrow({ where: { tenant_id: tenant.id, id: charge.id } })).paid_amount.toFixed(2), "333.33");
      // gfimleilb -db: o painel mede recorded_at (não receivedAt nem paid_amount atual).
      const { RlsPatiosDashboardRepository } = await import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js");
      const dashboard = new RlsPatiosDashboardRepository(db);
      const receiptTimes = () => withTenantRls(db, tenant.id, tx => tx.$queryRaw<Array<{ recorded_at: Date }>>`
        SELECT recorded_at FROM auction_accounting_receipts
        WHERE tenant_id=${tenant.id}::uuid AND process_id=${process.id}::uuid ORDER BY recorded_at`);
      const checkDashboard = async (cutoff: Date, debt: string, pending: number) => {
        const query = { tenantId: tenant.id, startDate: now.toISOString().slice(0, 10), endDate: now.toISOString().slice(0, 10), start: new Date(now.getTime() - 86400000), endExclusive: new Date(now.getTime() + 86400000), cutoff };
        const statistics = await dashboard.getStatistics(query);
        assert.equal(statistics.analyticalList.find(row => row.processId === process.id)?.debts, debt, "gfimleilb dívida no corte");
        const filtered = await dashboard.getStatistics({ ...query, indicator: "financial_pending" });
        assert.equal(filtered.analyticalList.length, pending, "gfimleilb pendência no corte");
      };
      const [partialReceipt] = await receiptTimes();
      await checkDashboard(partialReceipt.recorded_at, "1000.00", 1);
      await checkDashboard(new Date(partialReceipt.recorded_at.getTime() + 1), "666.67", 1);
      await assert.rejects(withTenantRls(db, tenant.id, tx => tx.$executeRaw`UPDATE process_charges SET currency='USD' WHERE tenant_id=${tenant.id}::uuid AND id=${charge.id}::uuid`));
      await db.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "ADJUSTMENT", adjustment_of_charge_id: charge.id, quantity: "1.00", unit_amount: "100.00", total_amount: "100.00", currency: "BRL" } });
      input.client_action_id = randomUUID(); input.statement_reference = "PRESTACAO-COMPLEMENTAR"; input.received_cents = 76667;
      const completed = await post();
      assert.equal(completed.status, 201, JSON.stringify(completed.body));
      assert.equal(completed.body.data?.remainingDebtCents, 0);
      const fullyPaid = await db.processCharge.findFirstOrThrow({ where: { tenant_id: tenant.id, id: charge.id } });
      assert.equal(fullyPaid.paid_amount.toFixed(2), "1100.00");
      assert.equal(fullyPaid.total_amount.toFixed(2), "1000.00");
      const [, fullReceipt] = await receiptTimes();
      await checkDashboard(fullReceipt.recorded_at, "766.67", 1);
      await checkDashboard(new Date(fullReceipt.recorded_at.getTime() + 1), "0.00", 0);
      assert.equal(await db.financialEntry.count({ where: { tenant_id: tenant.id } }), 2);
      const functions = await db.$queryRaw<Array<{ proname: string; prosrc: string }>>`SELECT proname,prosrc FROM pg_proc WHERE proname='auction_accounting_check_credit' AND pronamespace='public'::regnamespace`;
      const source = readFileSync(new URL("../prisma/migrations/20270118202000_auction_accounting/migration.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
      const body = source.split("CREATE FUNCTION auction_accounting_check_credit() RETURNS trigger LANGUAGE plpgsql AS $$\n")[1]?.split("\n$$;")[0];
      assert.ok(body);
      assert.equal(functions.length, 1);
      assert.equal(functions[0].prosrc.replace(/\r\n/g, "\n").trim(), body.trim(), "o nome e o predicado inteiro da regra diferida conferem");
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      try { await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL); await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); await sweepTenant(tx, tenant.id, roleIds); }, { timeout: 120_000 }); }
      finally { await db.$disconnect(); }
    }
  });
}
