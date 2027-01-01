import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma, type PrismaClient } from "@prisma/client";

import { parseBusinessDate } from "../src/config/business-time.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { PrismaChargeRepository, PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { postSettlementMoneyInUnit } from "../src/modules/charging/charge.settlement-core.js";
import type { SettlementUnitContext } from "../src/modules/charging/charge.types.js";
import { periodClosedError } from "../src/modules/financial-titles/financial-title.repository.js";
import { readOnlineIngressAvailability, registerOnlineIngressInUnit } from "../src/modules/impound-payments/impound-payment.online-money.js";

const real = new Date("2027-02-01T01:40:00Z");
const postingDate = "2027-02-01";
const resolved = { kind: "open", postingDate, competencia: "2027-02" } as const;

async function fixtures(prisma: PrismaClient) {
  return prisma.$transaction(async (tx) => {
    const id = async (query: Prisma.Sql) => (await tx.$queryRaw<{ id: string }[]>(query))[0]!.id;
    const key = randomUUID();
    const tenantId = await id(Prisma.sql`INSERT INTO tenants (name, slug) VALUES (${key}, ${key}) RETURNING id`);
    await setTenantRlsContext(tx, tenantId);
    const makeAccount = (name: string) => id(Prisma.sql`
      INSERT INTO financial_accounts (tenant_id, name, kind) VALUES (${tenantId}::uuid, ${name}, 'bank') RETURNING id
    `);
    const a = await makeAccount("Conta A");
    const b = await makeAccount("Conta B");
    const profileId = await id(Prisma.sql`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `);
    const processId = await id(Prisma.sql`
      INSERT INTO impound_processes (tenant_id, profile_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profileId}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY')
      RETURNING id
    `);
    const connectionId = await id(Prisma.sql`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `);
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connectionId}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
    `;
    const actorUserId = await id(Prisma.sql`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenantId}::uuid, 'Operador', ${key + "@example.invalid"}, 'active') RETURNING id
    `);
    const paymentIntentId = await id(Prisma.sql`
      INSERT INTO impound_payment_intents
        (tenant_id, process_id, status, amount, methods, payer_name, payer_document, provider, payment_connection_id,
         expires_at, settled_charge_ids, created_by)
      VALUES (${tenantId}::uuid, ${processId}::uuid, 'pending', 6, ARRAY['pix'], 'Pagador', '00000000000', 'stripe',
        ${connectionId}::uuid, now(), ARRAY[]::uuid[], ${actorUserId}::uuid)
      RETURNING id
    `);
    const receiptId = await id(Prisma.sql`
      INSERT INTO impound_payment_receipts
        (tenant_id, intent_id, provider, external_charge_id, provider_payment_intent_id,
         gross_cents, service_cents, provider_paid_at, held_service_cents, held_reason)
      VALUES (${tenantId}::uuid, ${paymentIntentId}::uuid, 'stripe', ${"ch_" + key}, ${"pi_" + key},
        1000, 1000, ${real}, 1000, 'overpayment')
      RETURNING id
    `);
    const january = await tx.financialPeriodClose.create({
      data: { tenant_id: tenantId, period: "2027-01", status: "closed", snapshot: { frozen: true } },
    });
    const line = await new PrismaChargeRepository(tx).createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "6.00",
      totalAmount: "6.00", currency: "BRL", actorId: actorUserId, occurredAt: real,
    });
    const scope = { tenantId, processId, paymentIntentId, receiptId };
    const ingress = {
      ...scope, fact: { kind: "capture", providerFactKey: "ch_" + key, grossCents: 1000, occurredAt: real },
      serviceCents: 1000, yardAccountId: a, actorUserId, currency: "BRL", paymentMethod: "pix", resolved,
    } as const;
    return { scope, a, b, line, ingress, january };
  });
}

const databaseUrl = process.env.DATABASE_URL;
test("CA-1 PostgreSQL · data real, competência, fontes, saldo, replay e rollback do recibo", {
  skip: databaseUrl ? false : "Executado no backend-postgres com DATABASE_URL.",
}, async () => {
  assert.ok(databaseUrl);
  const prisma = createPrismaClient(databaseUrl);
  try {
    const { scope, a, b, line, ingress, january } = await fixtures(prisma);
    const { tenantId, processId, receiptId } = scope;
    const runner = new PrismaSettlementUnitRunner(prisma);
    const failure = new Error("Falha de recibo depois da escrita");
    const clientActionId = "online:" + receiptId + ":1";
    const apply = async (unit: SettlementUnitContext, fail = false) => {
      await assert.rejects(unit.fin.assertPeriodOpenShared("2027-01", periodClosedError), { reason: "period_closed" });
      await unit.fin.assertPeriodOpenShared("2027-02", periodClosedError);
      const process = await unit.findProcessForUpdate(tenantId, processId);
      const accrual = await unit.charges.loadAccrualContext(tenantId, processId);
      assert.ok(process && accrual);
      const { event } = await registerOnlineIngressInUnit(unit, ingress);
      assert.equal(event.state, "posted");
      assert.equal(await unit.fin.entries.hasYardSettlement(tenantId, event.entryId), true);
      const transactional = fail ? {
        ...unit, settlements: { ...unit.settlements, async insert(input: Parameters<typeof unit.settlements.insert>[0]) {
          await unit.settlements.insert(input);
          throw failure;
        } },
      } : unit;
      const { result } = await postSettlementMoneyInUnit(transactional, {
        ...scope, process, accrual,
        selection: { kind: "settlement", coversAll: true, currency: "BRL", totalDueCents: 600,
          lines: [{ charge: line, amountCents: 600 }], stampChargeIds: [line.id] },
        estornos: [], suspendedFrom: undefined, stoppedAt: undefined, registeredAt: new Date("2027-02-01T20:00:00Z"),
        account: { id: a, name: "Conta A", currency: "BRL", isActive: true, openingBalance: 0 },
        competencia: "2027-02", actorUserId: ingress.actorUserId, occurredAt: real, paymentMethod: "pix", clientActionId,
        requestFingerprint: "a".repeat(64), amount: "6.00", amountCents: 600, titleDescription: "Quitação on-line",
        origin: "online", actNumber: 1, postingDate, allocations: [{ moneyEventId: event.id, serviceCents: 600 }],
      });
      return result;
    };
    await assert.rejects(runner.run(tenantId, (unit) => apply(unit, true)), (error) => error === failure);
    await withTenantRls(prisma, tenantId, async (tx) => {
      assert.equal(await tx.financialEntry.count({ where: { tenant_id: tenantId } }), 0);
      assert.equal(await tx.financialTitle.count({ where: { tenant_id: tenantId } }), 0);
      assert.equal(await tx.impoundManualSettlement.count({ where: { tenant_id: tenantId } }), 0);
      assert.equal(await tx.impoundOnlineSettlementAllocation.count({ where: { tenant_id: tenantId } }), 0);
      assert.equal(await tx.impoundPaymentMoneyEvent.count({ where: { tenant_id: tenantId, receipt_id: receiptId } }), 0);
      const receipt = await tx.impoundPaymentReceipt.findFirstOrThrow({ where: { tenant_id: tenantId, id: receiptId } });
      assert.equal(receipt.origin_account_id, null);
      assert.equal((await new PrismaChargeRepository(tx).listCharges({ tenantId, processId }))[0]?.settledAt, undefined);
    });

    const pending = await runner.run(tenantId, (unit) => registerOnlineIngressInUnit(unit, {
      ...ingress, resolved: { kind: "no_open_day" },
    }));
    assert.equal(pending.pendingCode, "no_open_day");
    await withTenantRls(prisma, tenantId, async (tx) => {
      const fact = await tx.impoundPaymentMoneyEvent.findFirstOrThrow({
        where: { tenant_id: tenantId, id: pending.event.id },
      });
      assert.deepEqual([fact.occurred_at, fact.posting_date, fact.entry_id], [real, null, null]);
      const observed = await tx.impoundPaymentReceipt.findFirstOrThrow({ where: { tenant_id: tenantId, id: receiptId } });
      assert.deepEqual([observed.origin_account_id, observed.pending_code], [null, "no_open_day"]);
    });
    const { receipt } = await runner.run(tenantId, apply);
    assert.equal(receipt.version, 2);
    assert.equal(receipt.postingDate, postingDate);
    assert.equal(receipt.paidAt, real.toISOString());
    const act = await runner.findSettlementById(tenantId, receipt.settlementId);
    assert.equal(act?.postingDate, postingDate);
    assert.equal(act?.accountId, a);
    assert.equal(act?.entryId, receipt.entryId);
    assert.equal(act?.allocations?.length, 1);
    assert.deepEqual(act?.allocations?.[0], {
      moneyEventId: pending.event.id, entryId: receipt.entryId,
      serviceCents: 600, occurredAt: real.toISOString(), postingDate,
    });
    const available = await runner.run(tenantId, (unit) => readOnlineIngressAvailability(unit.onlineMoney, scope));
    assert.deepEqual(available.map((source) => source.availableCents), [400]);
    await withTenantRls(prisma, tenantId, async (tx) => {
      const entries = await tx.financialEntry.findMany({ where: { tenant_id: tenantId } });
      assert.deepEqual(entries.map((entry) => ({
        id: entry.id, account: entry.account_id, title: entry.title_id, direction: entry.direction,
        occurredAt: entry.occurred_at, competencia: entry.competencia, amount: Number(entry.amount),
      })), [{ id: receipt.entryId, account: a, title: null, direction: "in",
        occurredAt: parseBusinessDate(postingDate), competencia: "2027-02", amount: 10 }]);
      const title = await tx.financialTitle.findFirstOrThrow({ where: { tenant_id: tenantId, id: receipt.titleId } });
      assert.deepEqual([title.status, Number(title.paid_amount), title.competencia, title.issue_date.toISOString().slice(0, 10)],
        ["paid", 6, "2027-02", postingDate]);
      assert.deepEqual(await tx.financialPeriodClose.findFirst({ where: { tenant_id: tenantId, period: "2027-01" } }), january);
      await tx.financialPeriodClose.create({ data: { tenant_id: tenantId, period: "2027-02", status: "closed" } });
    });
    const replay = await runner.run(tenantId, (unit) => registerOnlineIngressInUnit(unit, {
      ...ingress, yardAccountId: b, resolved: { kind: "no_open_day" },
    }));
    assert.deepEqual(replay.event, available[0]?.event);
    assert.equal(await withTenantRls(prisma, tenantId, (tx) => tx.financialEntry.count({ where: { tenant_id: tenantId } })), 1);
  } finally {
    await prisma.$disconnect();
  }
});
