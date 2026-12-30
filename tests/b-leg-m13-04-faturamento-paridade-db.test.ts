import "./helpers/forcar-prisma.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { createPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { createDefaultChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaFinancialStatementReader } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { parseCents } from "../src/modules/reports/billing/billing.money.js";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";
import { BillingReportService } from "../src/modules/reports/billing/billing.service.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";

const civilDay = "2026-02-10";
const civilRange = { from: civilDay, to: civilDay };
const ledgerWindow = { gte: new Date("2026-02-10T03:00:00Z"), lt: new Date("2026-02-11T03:00:00Z") };
const enteredAt = new Date("2026-02-10T22:30:00Z");
const paidAt = new Date("2026-02-10T23:45:00Z");
const reversedAt = new Date("2026-02-11T02:30:00Z"); // Ainda é dia 10 em São Paulo.
const amount = "137.29";
const cents = 13_729n;

test("T-04a-15: quitação e estorno fecham no ledger, no Financeiro e no relatório na mesma janela", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória para T-04a-15");
  const { prisma: db } = await import("../src/database/prisma.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const actor: ChargeActorContext = {
    tenantId, userId, roles: ["tenant_admin"],
    permissions: ["impound:read", "charging:settle", "charging:reverse_settlement"],
  };
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Paridade de faturamento", slug: `fat-paridade-${tenantId}` } });
    await concederOrganizacao(db, tenantId, userId);
    const { accountId, yardId, processId } = await seedCustody(db, tenantId);
    const chargeRepository = await createPrismaChargeRepository();
    await chargeRepository.createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00",
      unitAmount: amount, totalAmount: amount, currency: "BRL", actorId: userId, occurredAt: enteredAt,
    });
    const charge = await createDefaultChargeService();
    const financeiro = new RlsPrismaFinancialStatementReader(db);
    const billing = new BillingReportService(new PrismaBillingSource(db, civilDay), new RlsUserAccessScopeRepository(db));

    async function readParity() {
      const [ledger, statement, report] = await Promise.all([
        readLedger(db, tenantId, processId),
        financeiro.listStatement({ tenantId, accountId, yardIds: [yardId], ...civilRange, limit: 10, offset: 0, ordering: "asc" }, 0),
        billing.list(actor, { view: "vehicles", orderBy: "payment", yardId, ...civilRange }),
      ]);
      return {
        ledger,
        statement,
        report,
        totals: {
          ledger: ledger.totalCents,
          financeiro: BigInt(statement.totals.netCents),
          faturamento: parseCents(report.totals.total),
        },
      };
    }

    t.mock.timers.enable({ apis: ["Date"], now: paidAt });
    const payment = await charge.settle(actor, processId, {
      account_id: accountId, payment_method: "pix", amount,
      occurred_at: paidAt.toISOString(), client_action_id: randomUUID(),
    });
    assert.equal(payment.kind, "settlement");
    assert.equal(payment.receipt.paidAt, paidAt.toISOString());

    const before = await readParity();
    assert.deepEqual(before.totals, { ledger: cents, financeiro: cents, faturamento: cents }, "antes do estorno");
    assert.equal(before.ledger.reversals.length, 0);
    assert.deepEqual(before.statement.totals, { inflowCents: Number(cents), outflowCents: 0, netCents: Number(cents), count: 1 });
    assert.deepEqual(reportMovements(before.report), [[processId, "receipt", civilDay, cents]]);

    t.mock.timers.setTime(reversedAt.getTime());
    const reversal = await charge.reverseSettlement(actor, processId, payment.receipt.settlementId, {
      client_action_id: randomUUID(), reason: "Estorno sintético para conciliação",
    });

    const after = await readParity();
    assert.deepEqual(after.totals, { ledger: 0n, financeiro: 0n, faturamento: 0n }, "depois do estorno, por fonte");
    assert.deepEqual({
      ledger: after.totals.ledger - before.totals.ledger,
      financeiro: after.totals.financeiro - before.totals.financeiro,
      faturamento: after.totals.faturamento - before.totals.faturamento,
    }, { ledger: -cents, financeiro: -cents, faturamento: -cents }, "delta do estorno, uma vez em cada fonte");

    assert.deepEqual(after.ledger.reversals, [{
      id: reversal.reversal.id, settlementId: payment.receipt.settlementId, occurredAt: reversedAt.toISOString(),
    }]);
    assert.deepEqual(after.statement.totals, { inflowCents: Number(cents), outflowCents: Number(cents), netCents: 0, count: 2 });
    assert.deepEqual(after.statement.items.map(({ entry }) => [entry.id, entry.reversalOf, entry.occurredAt.toISOString()]), [
      [payment.receipt.entryId, undefined, paidAt.toISOString()],
      [reversal.reversal.counterEntryId, payment.receipt.entryId, reversedAt.toISOString()],
    ]);
    assert.deepEqual(reportMovements(after.report), [
      [processId, "receipt", civilDay, cents],
      [processId, "reversal", civilDay, -cents],
    ]);
    t.diagnostic("Ledger, Financeiro e Faturamento, em centavos por fonte: 13729 antes, 0 depois, delta -13729.");
  } finally {
    try {
      await purgeFixture(db, tenantId);
    } finally {
      await db.$disconnect();
    }
  }
});

function reportMovements(report: Awaited<ReturnType<BillingReportService["list"]>>) {
  return report.items.flatMap(({ lines }) => (lines ?? []).map((line) =>
    [line.processId, line.eventKind, line.date, parseCents(line.amount)],
  ));
}

function readLedger(db: PrismaClient, tenantId: string, processId: string) {
  return withTenantRls(db, tenantId, async (tx) => {
    const scope = { tenant_id: tenantId, process_id: processId };
    const receipts = await tx.impoundManualSettlement.aggregate({
      where: { ...scope, paid_at: ledgerWindow }, _sum: { amount: true },
    });
    const reversals = await tx.impoundSettlementReversal.findMany({
      where: { ...scope, occurred_at: ledgerWindow },
      select: { id: true, occurred_at: true, settlement_id: true, settlement: { select: { amount: true } } },
    });
    const received = receipts._sum.amount;
    const receivedCents = received ? BigInt(received.mul(100).toFixed(0)) : 0n;
    const reversedCents = reversals.reduce((sum, { settlement }) => sum + BigInt(settlement.amount.mul(100).toFixed(0)), 0n);
    return {
      totalCents: receivedCents - reversedCents,
      reversals: reversals.map((row) => ({
        id: row.id, settlementId: row.settlement_id, occurredAt: row.occurred_at.toISOString(),
      })),
    };
  });
}

function seedCustody(db: PrismaClient, tenantId: string) {
  return withTenantRls(db, tenantId, async (tx) => {
    const tenant = { tenant_id: tenantId };
    const account = await tx.financialAccount.create({ data: {
      ...tenant, name: "Conta sintética do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true,
    } });
    const branch = await tx.branch.create({ data: { ...tenant, name: "Filial de teste", code: "F1" } });
    const yard = await tx.yard.create({ data: {
      ...tenant, branch_id: branch.id, name: "Pátio de teste", address: "Rua de teste", financial_account_id: account.id,
    } });
    const profile = await tx.jurisdictionProfile.create({ data: { ...tenant, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT" } });
    const custodyHash = "a".repeat(64);
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate,
        vehicle_model, vehicle_color, owner_name, status, entered_at, custody_seq_head, custody_hash_head)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade sintética',
        ${`M13P${randomUUID().slice(0, 6).replace(/-/g, "").toUpperCase()}`},
        'Modelo', 'Cinza', 'Proprietario Teste', 'ACTIVE_CUSTODY', ${enteredAt}, 1, ${custodyHash})
      RETURNING id`;
    assert.ok(process);
    await tx.custodyEvent.create({ data: {
      ...tenant, process_id: process.id, seq: 1, type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" },
      occurred_at: enteredAt, prev_hash: "b".repeat(64), hash: custodyHash,
    } });
    return { accountId: account.id, yardId: yard.id, processId: process.id };
  });
}

async function purgeFixture(db: PrismaClient, tenantId: string) {
  await db.$transaction(async (tx) => {
    // A CI usa um banco descartável. A limpeza do livro imutável se limita ao tenant criado acima.
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const table of [
      "impound_settlement_reversals", "impound_manual_settlement_lines", "impound_manual_settlements",
      "financial_title_changes", "financial_entries", "financial_titles", "release_requirement_checks",
      "process_charges", "impound_outbox_events", "custody_events", "impound_processes",
      "yards", "branches", "financial_accounts", "jurisdiction_profiles", "user_access_scopes", "users", "audit_logs",
    ]) {
      await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
    }
    await tx.tenant.deleteMany({ where: { id: tenantId } });
  });
}
