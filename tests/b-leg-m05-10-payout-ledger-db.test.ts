import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { RlsPrismaPayoutLedgerReader } from "../src/modules/payouts/payout-ledger.prisma.js";
import type { PayoutLedgerFilter } from "../src/modules/payouts/payout-ledger.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M05-10 (F1) — a leitura do livro de repasses no PostgreSQL, sob papel sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const start = new Date("2025-01-01T00:00:00Z");
const businessAt = new Date("2026-06-01T00:00:00Z");
const now = new Date("2026-07-20T12:00:00Z");
const FIRST_PAGE: PayoutLedgerFilter = { page: 1, pageSize: 25 };
let role: EphemeralRole;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, createPrismaClient);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

async function seedOrganization() {
  const slug = `payout-reading-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` } });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start } });
  const organizationAccountRef = "fixture-organization";
  const organization = await admin.payoutRecipient.create({ data: {
    tenant_id: tenantId, yard_id: null, kind: "ORGANIZATION", display_name: "Organização", effective_from: start, created_by: actorId, updated_by: actorId,
    status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start,
  } });
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo" } })).id;
  return { tenantId, actorId, jurisdictionId, organizationId: organization.id, organizationAccountRef, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

/** Regra do pátio com três sócios: 50% apto, 30% e 20% sem conta confirmada. */
async function seedRule(org: Organization, yardId: string) {
  return admin.$transaction(async (tx) => {
    const partners: string[] = [];
    for (const index of [0, 1, 2]) {
      partners.push((await tx.payoutRecipient.create({ data: {
        tenant_id: org.tenantId, yard_id: yardId, kind: "YARD", display_name: `Sócio ${index + 1}`, effective_from: start, created_by: org.actorId,
        updated_by: org.actorId, status: "ACTIVE", payment_account_ref: `fixture-${index}`, account_confirmed_at: start,
      } })).id);
    }
    const profile = await tx.yardPayoutProfile.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, receipt_mode: "PLATFORM_ACCOUNT", status: "ACTIVE", version: 1, created_by: org.actorId, updated_by: org.actorId,
    } });
    await tx.yardPayoutProfileShare.createMany({ data: partners.map((recipient_id, index) => ({
      tenant_id: org.tenantId, profile_id: profile.id, recipient_id, percentage: [50, 30, 20][index]!, entry_seq: BigInt(index + 1), entered_profile_at: start,
    })) });
    const rule = await tx.payoutRule.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, scope: "YARD", profile_id: profile.id, yard_percentage: "100", status: "ACTIVE", version: 1, reason: "Fixture da leitura",
      confirmed_at: start, confirmed_by: org.actorId, effective_from: start, created_by: org.actorId, updated_by: org.actorId,
    } });
    await tx.payoutRecipient.updateMany({ where: { id: { in: partners.slice(1) } }, data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null } });
    return { rule, profile, partners };
  });
}

/** Cobrança de R$ 100,00 (nota 5%, município 2%) gravada antes do pagamento, como o produto grava. */
async function seedCharge(org: Organization, yardId: string, plate: string, ruled?: Awaited<ReturnType<typeof seedRule>>) {
  return seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt, ruled);
}

test("B-LEG-M05-10 (F1): o livro só conta o que foi pago, com organização e pátio recortados no banco", async () => {
  const org = await seedOrganization();
  const other = await seedOrganization();
  const north = await org.yard("Pátio Norte"), south = await org.yard("Pátio Sul");
  const ruled = await seedCharge(org, north, "ABC1D23", await seedRule(org, north));
  const unruled = await seedCharge(org, south, "XYZ9K88");
  const unpaid = await seedCharge(org, south, "QWE4R56");
  const reader = new RlsPrismaPayoutLedgerReader(role.client);
  const whole = { tenantId: org.tenantId };

  assert.equal((await reader.list(whole, FIRST_PAGE, now)).total, 0, "cobrança que ninguém pagou não vira repasse");
  assert.equal((await reader.summary(whole, now)).toPay.amount, "0.00");
  assert.equal(await reader.find(whole, unpaid.chargeId), null);

  // 01/07 às 01:00 UTC ainda é 30/06 no pátio.
  await ruled.settle("2026-07-10T15:00:00Z");
  await unruled.settle("2026-07-01T01:00:00Z");

  const all = await reader.list(whole, FIRST_PAGE, now);
  assert.equal(all.total, 4);
  assert.deepEqual(all.rows.map(({ payoutId, intentId }) => [payoutId, intentId]), [
    [ruled.chargeId, ruled.intentId], [ruled.chargeId, ruled.intentId], [ruled.chargeId, ruled.intentId],
    [unruled.chargeId, unruled.intentId],
  ]);
  // P-REPASSE-LISTA-SEM-COBRANCA: a lista e o detalhe devolvem o id da cobrança (payout_charges.id).
  assert.deepEqual(all.rows.map((row) => row.chargeId), [ruled.chargeId, ruled.chargeId, ruled.chargeId, unruled.chargeId]);
  assert.deepEqual(all.rows.map((row) => [row.vehiclePlate, row.kind, row.recipientName, row.percentage, row.amount, row.status, row.holdReason]), [
    ["ABC1D23", "share", "Sócio 1", "50.000000", "46.50", "TO_PAY", null],
    ["ABC1D23", "hold", "Sócio 2", "30.000000", "27.90", "RETAINED", "PENDING_ACCOUNT"],
    ["ABC1D23", "hold", "Sócio 3", "20.000000", "18.60", "RETAINED", "PENDING_ACCOUNT"],
    ["XYZ9K88", "hold", null, null, "93.00", "RETAINED", "NO_RULE"],
  ]);
  assert.deepEqual([all.rows[0]!.paidAmount, all.rows[0]!.taxes, all.rows[0]!.gatewayFee, all.rows[0]!.paymentMethod], ["100.00", "7.00", "0.00", "pix"]);
  const second = await reader.list(whole, { page: 2, pageSize: 3 }, now);
  assert.deepEqual([second.total, second.rows.map((row) => row.vehiclePlate)], [4, ["XYZ9K88"]]);

  const totals = async (view: PayoutLedgerFilter["view"], extra: Partial<PayoutLedgerFilter> = {}) => (await reader.list(whole, { ...FIRST_PAGE, view, ...extra }, now)).total;
  assert.deepEqual([await totals("to_pay"), await totals("settled"), await totals("retained"), await totals("month_fees"), await totals("month_taxes")], [1, 0, 3, 0, 3]);
  assert.equal(await totals("retained", { yardId: south }), 1);
  const byPlate = await reader.list(whole, { page: 2, pageSize: 1, plate: "C1D" }, now);
  assert.deepEqual([byPlate.total, byPlate.totalAmount, byPlate.rows.length], [3, "93.00", 1]);
  assert.deepEqual([await totals(undefined, { month: "2026-06" }), await totals(undefined, { month: "2026-07" })], [1, 3], "o mês é o do pátio");

  const summary = await reader.summary(whole, now);
  assert.deepEqual([summary.toPay, summary.settled, summary.retained], [{ amount: "46.50", count: 1 }, { amount: "0.00", count: 0 }, { amount: "139.50", count: 3 }]);
  assert.deepEqual(summary.monthTaxes, { amount: "7.00", count: 1 }, "o imposto é do pagamento, uma vez só, no mês do pátio");
  assert.deepEqual(summary.retainedByReason, [{ reason: "NO_RULE", amount: "93.00", count: 1 }, { reason: "PENDING_ACCOUNT", amount: "46.50", count: 2 }]);
  assert.deepEqual(summary.months, [
    { month: "2026-06", yards: "0.00", retained: "93.00", organization: "0.00", platformMargin: "0.00", charges: "7.00", gross: "100.00" },
    { month: "2026-07", yards: "46.50", retained: "46.50", organization: "0.00", platformMargin: "0.00", charges: "7.00", gross: "100.00" },
  ]);
  assert.deepEqual(summary.yards.map((yard) => yard.name), ["Pátio Norte", "Pátio Sul"]);

  const detail = await reader.find(whole, ruled.chargeId);
  assert.equal(detail?.intentId, ruled.intentId);
  assert.equal(detail?.chargeId, ruled.chargeId);
  assert.equal((await reader.find(whole, unruled.chargeId))?.calculation.yardPercentage, null);
  assert.deepEqual(detail?.calculation, {
    yardPercentage: "100.000000",
    gross: "100.00", platformMargin: "0.00", serviceDue: "100.00", gatewayFee: "0.00", invoiceTax: "5.00", municipalTax: "2.00", distributableBase: "93.00", organizationNet: "0.00",
  });
  assert.deepEqual(detail?.parts.map((part) => [part.amount, part.percentage]), [
    ["46.50", "50.000000"], ["27.90", "30.000000"], ["18.60", "20.000000"],
  ]);

  // Quem só alcança um pátio não lista, não soma e não abre o do outro; pedir o outro pelo filtro também não abre.
  const onlySouth = { tenantId: org.tenantId, yardIds: [south] };
  assert.deepEqual((await reader.list(onlySouth, FIRST_PAGE, now)).rows.map((row) => row.yardId), [south]);
  assert.equal((await reader.list(onlySouth, { ...FIRST_PAGE, yardId: north }, now)).total, 0);
  const southSummary = await reader.summary(onlySouth, now);
  assert.ok(southSummary.yardMonthlyPayouts.length > 0);
  assert.ok(southSummary.yardMonthlyPayouts.every((row) => row.yardId === south));
  assert.deepEqual((await reader.summary({ tenantId: org.tenantId, yardIds: [] }, now)).yardMonthlyPayouts, []);
  assert.deepEqual((await reader.summary({ tenantId: other.tenantId }, now)).yardMonthlyPayouts, []);
  assert.deepEqual([southSummary.toPay.amount, southSummary.retained.amount, southSummary.yards.map((yard) => yard.id)], ["0.00", "93.00", [south]]);
  assert.equal(await reader.find(onlySouth, ruled.chargeId), null);
  assert.equal((await reader.list({ tenantId: org.tenantId, yardIds: [] }, FIRST_PAGE, now)).total, 0, "sem alcance gravado, nada");

  assert.equal((await reader.list({ tenantId: other.tenantId }, FIRST_PAGE, now)).total, 0);
  assert.equal((await reader.summary({ tenantId: other.tenantId }, now)).retained.amount, "0.00");
  assert.equal(await reader.find({ tenantId: other.tenantId }, ruled.chargeId), null);
});

test("T-GAVREP-02: resumo agrupa o repasse pelo mês civil do pátio e só compara meses fechados consecutivos", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio das quedas");
  const rule = await seedRule(org, yardId);
  for (const [count, settledAt] of [[5, "2026-07-01T01:00:00Z"], [4, "2026-08-01T01:00:00Z"]] as const) {
    for (let index = 0; index < count; index++) {
      const charge = await seedCharge(org, yardId, "ABC1D23", rule);
      await charge.settle(settledAt);
    }
  }
  const reader = new RlsPrismaPayoutLedgerReader(role.client);
  const reach = { tenantId: org.tenantId, yardIds: [yardId] };
  const open = await reader.summary(reach, new Date("2026-08-01T02:59:59Z"));
  assert.deepEqual(open.yardMonthlyPayouts?.slice(-2), [
    { yardId, month: "2026-06", closed: true, payoutCents: "23250", previousPayoutCents: null, dropAlert: false },
    { yardId, month: "2026-07", closed: false, payoutCents: "18600", previousPayoutCents: "23250", dropAlert: false },
  ]);

  const closed = await reader.summary(reach, new Date("2026-09-01T03:00:00Z"));
  assert.deepEqual(closed.yardMonthlyPayouts.slice(-2), [
    { yardId, month: "2026-07", closed: true, payoutCents: "18600", previousPayoutCents: "23250", dropAlert: true },
    { yardId, month: "2026-08", closed: true, payoutCents: "0", previousPayoutCents: "18600", dropAlert: true },
  ]);
});
