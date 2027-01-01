import "dotenv/config";

import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createVehicleMarginReportRepository } from "../src/modules/impound-payments/vehicle-margin-report.prisma.js";
import { withTenantRls } from "../src/database/rls.js";
import { createPayoutRefundTx, type PayoutRefundPartInput } from "../src/modules/payouts/payout-refund.service.js";
import { PrismaPaymentReceiptSource } from "../src/modules/reports/payment-receipts.repository.js";
import { PaymentReceiptReportService } from "../src/modules/reports/payment-receipts.service.js";
import type { PaymentReceiptFilters } from "../src/modules/reports/payment-receipts.types.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M13-05c — recebimentos e repasses por destinatário lidos do livro no PostgreSQL, sob papel sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const start = new Date("2025-01-01T00:00:00Z");
const issuedAt = new Date("2026-06-10T12:00:00Z");
const paidAt = "2026-06-11T15:00:00Z";
const JUNE = { from: "2026-06-01", to: "2026-06-30" };
const PAGE = { limit: 100, offset: 0 };
let role: EphemeralRole;

before(async () => {
  // O cluster de testes pode ter outros bancos: esta suíte só cria e remove a sua própria role.
  role = await createEphemeralRole(admin, connectionString, createPrismaClient, { sweepOrphans: false });
  const [flags] = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}`;
  assert.deepEqual(flags, { rolsuper: false, rolbypassrls: false });
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

async function seedOrganization(options: { margin?: boolean } = {}) {
  const slug = `payment-receipts-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` } });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start } });
  const by = { created_by: actorId, updated_by: actorId };
  const organizationAccountRef = "fixture-organization";
  const { id: organizationId } = await admin.payoutRecipient.create({ data: {
    tenant_id: tenantId, yard_id: null, kind: "ORGANIZATION", display_name: "Organização", effective_from: start, ...by,
    status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start,
  } });
  let platformId: string | undefined;
  if (options.margin) {
    platformId = (await admin.payoutRecipient.create({ data: {
      tenant_id: tenantId, kind: "PLATFORM", display_name: "Plataforma", effective_from: start, status: "ACTIVE", ...by,
    } })).id;
    await admin.platformPayoutShareRate.create({ data: {
      tenant_id: tenantId, version: 1, rate_percent: "2.50", status: "ACTIVE", effective_from: start, reason: "Margem do cenário",
      contract_approved_at: start, contract_approved_by: actorId, ...by,
    } });
  }
  const yard = async (name: string) => {
    const branchId = await insertFilialSql(admin, tenantId);
    const { id } = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo" } });
    return { id, branchId };
  };
  return { tenantId, actorId, jurisdictionId, organizationId, organizationAccountRef, platformId, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

/** Regra do pátio com três sócios (50/30/20); quem fica fora de `eligible` perde a conta depois da ativação e tem a parte retida. */
async function seedRule(org: Organization, yardId: string, eligible: readonly number[]) {
  const by = { created_by: org.actorId, updated_by: org.actorId };
  return admin.$transaction(async (tx) => {
    const partners: string[] = [];
    for (const index of [0, 1, 2]) {
      partners.push((await tx.payoutRecipient.create({ data: {
        tenant_id: org.tenantId, yard_id: yardId, kind: "YARD", display_name: `Sócio ${index + 1}`, effective_from: start, ...by,
        status: "ACTIVE", payment_account_ref: `fixture-${index}`, account_confirmed_at: start,
      } })).id);
    }
    const profile = await tx.yardPayoutProfile.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, receipt_mode: "PLATFORM_ACCOUNT", status: "ACTIVE", version: 1, ...by,
    } });
    await tx.yardPayoutProfileShare.createMany({ data: partners.map((recipient_id, index) => ({
      tenant_id: org.tenantId, profile_id: profile.id, recipient_id, percentage: [50, 30, 20][index]!, entry_seq: BigInt(index + 1), entered_profile_at: start,
    })) });
    const rule = await tx.payoutRule.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, scope: "YARD", profile_id: profile.id, yard_percentage: "100", status: "ACTIVE", version: 1,
      reason: "Fixture do relatório", confirmed_at: start, confirmed_by: org.actorId, effective_from: start, ...by,
    } });
    await tx.payoutRecipient.updateMany({
      where: { tenant_id: org.tenantId, id: { in: partners.filter((_, index) => !eligible.includes(index)) } },
      data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
    });
    return { rule, profile, partners, eligiblePartnerIndices: eligible };
  });
}

type SeedOptions = { rule?: Awaited<ReturnType<typeof seedRule>>; methods?: string[]; at?: Date };
const seedCharge = async (org: Organization, yardId: string, plate: string, { rule, methods, at = issuedAt }: SeedOptions = {}) =>
  ({ ...await seedLedgerCharge(admin, role.client, org, yardId, plate, start, at, rule, { methods, platformId: org.platformId }), yardId });
type Charge = Awaited<ReturnType<typeof seedCharge>>;

/** Crédito confirmado de um único destinatário, como a baixa do provedor grava. */
async function confirmCredit(org: Organization, charge: Charge, recipientId: string, amount: number, creditedAt: string) {
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const receipt = await tx.payoutObligationReceipt.create({ data: {
      tenant_id: org.tenantId, yard_id: charge.yardId, process_id: charge.processId, obligation_key: `${org.tenantId}:titulo:${charge.chargeId}`, channel: "NEW",
      payment_ref: `ch_${randomUUID()}`, kind: "PRIMARY", payout: "RELEASABLE", expected_cents: 10_000n, accumulated_cents: 10_000n, currency: "BRL",
      confirmed_at: paidAt, evidence_ref: "evidencia-fixture", recipient_credits: [],
    } });
    const part = await tx.payoutAllocation.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.chargeId, recipient_id: recipientId } });
    await tx.payoutAllocation.update({ where: { id: part.id, tenant_id: org.tenantId }, data: { status: "SENT" } });
    await tx.$executeRaw`INSERT INTO payout_settlements (tenant_id, allocation_id, receipt_id, credit_ref, credited_amount, credited_at)
      VALUES (${org.tenantId}::uuid, ${part.id}::uuid, ${receipt.id}::uuid, ${`credito-${part.id}`}, ${amount}, ${new Date(creditedAt)})`;
  });
}

const refund = (org: Organization, charge: Charge, parts: PayoutRefundPartInput[]) => withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
  tenantId: org.tenantId, chargeId: charge.chargeId, intentId: charge.intentId, processId: charge.processId, refundRef: `re-${randomUUID()}`,
  reason: "Estorno do cenário", target: "asaas", occurredAt: new Date(paidAt), parts,
}));

const holdOf = (org: Organization, charge: Charge) => admin.payoutHold.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.chargeId } });
const residualOf = (org: Organization, charge: Charge) => admin.payoutAllocation.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.chargeId, kind: "RESIDUAL" } });

/** O serviço de verdade, com a leitura no banco sob o papel sem bypass; `yards` ausente = alcance da organização inteira. */
function read(org: Organization, filters: Partial<PaymentReceiptFilters> = {}, yards?: readonly string[]) {
  return serviceOf(yards).list(actorOf(org), { ...JUNE, ...filters }, PAGE);
}
const serviceOf = (yards?: readonly string[]) => new PaymentReceiptReportService(new PrismaPaymentReceiptSource(role.client), {
  listByUserForTenant: async () => yards ? yards.map((yard_id) => ({ scope_type: "YARD", yard_id })) : [{ scope_type: "ORGANIZATION" }],
});
const actorOf = (org: Organization): ReportActor => ({
  tenantId: org.tenantId, userId: org.actorId, roles: ["manager"], explicitPermissions: false,
  permissions: ["reports:read", "reports:money:read", "reports:export", "parties:read_personal"],
});

test("T-RC-01/02/05/08/09 · Pix e cartão, sócios, organização e margem: só o crédito confirmado de cada um é recebido", async () => {
  const org = await seedOrganization({ margin: true });
  const north = await org.yard("Pátio Norte"), south = await org.yard("Pátio Sul");
  const rule = await seedRule(org, north.id, [0, 1, 2]);
  // 01/07 à 01:00 UTC ainda é 30/06 no pátio; às 04:00 UTC já é julho.
  const pix = await seedCharge(org, north.id, "ABC1D23", { rule });
  const card = await seedCharge(org, south.id, "XYZ9K88", { methods: ["credit_card"], at: new Date("2026-07-01T01:00:00Z") });
  const july = await seedCharge(org, south.id, "QWE4R56", { at: new Date("2026-07-01T04:00:00Z") });
  assert.deepEqual((await read(org)).items, [], "cobrança que ninguém pagou não entra");
  for (const charge of [pix, card, july]) await charge.settle(paidAt);
  await confirmCredit(org, pix, rule.partners[0]!, 46.5, "2026-06-13T01:00:00Z");

  const june = await read(org);
  assert.deepEqual(june.items.map((item) => [item.vehiclePlate, item.partKind, item.recipientName, item.amount, item.status, item.receivedAmount, item.confirmedOn]), [
    ["XYZ9K88", "HOLD", null, "93.00", "RETAINED", "0.00", null],
    ["XYZ9K88", "RESIDUAL", "Organização", "7.00", "TO_PAY", "0.00", null],
    ["XYZ9K88", "PLATFORM_MARGIN", "Plataforma", "2.50", "PLATFORM_MARGIN", "0.00", null],
    ["ABC1D23", "RULE", "Sócio 1", "46.50", "RECEIVED", "46.50", "2026-06-12"],
    ["ABC1D23", "RULE", "Sócio 2", "27.90", "TO_PAY", "0.00", null],
    ["ABC1D23", "RULE", "Sócio 3", "18.60", "TO_PAY", "0.00", null],
    ["ABC1D23", "RESIDUAL", "Organização", "7.00", "TO_PAY", "0.00", null],
    ["ABC1D23", "PLATFORM_MARGIN", "Plataforma", "2.50", "PLATFORM_MARGIN", "0.00", null],
  ]);
  assert.deepEqual([june.items[0]!.issuedOn, june.items[0]!.yardName, june.items[0]!.branchId], ["2026-06-30", "Pátio Sul", south.branchId]);
  const { byMethod, byStatus: _byStatus, ...totals } = june.totals;
  assert.deepEqual(totals, {
    currency: "BRL", parts: 8, payments: 2, amount: "205.00", received: "46.50", toPay: "60.50", retained: "93.00", refunded: "0.00", platformMargin: "5.00",
    gross: "205.00", gatewayFee: "0.00", invoiceTax: "10.00", municipalTax: "4.00",
  });
  assert.deepEqual(byMethod, [{ key: "credit_card", count: 3, amount: "102.50" }, { key: "pix", count: 5, amount: "102.50" }]);

  const plates = async (filters: Partial<PaymentReceiptFilters>, yards?: readonly string[]) =>
    [...new Set((await read(org, filters, yards)).items.map((item) => item.vehiclePlate))];
  assert.deepEqual(await plates({ from: "2026-07-01", to: "2026-07-31" }), ["QWE4R56"]);
  assert.deepEqual(await plates({ yardId: north.id }), ["ABC1D23"]);
  assert.deepEqual(await plates({ branchId: south.branchId }), ["XYZ9K88"]);
  assert.deepEqual(await plates({ method: "credit_card" }), ["XYZ9K88"]);
  assert.deepEqual(await plates({ method: "boleto" }), []);
  assert.deepEqual(await plates({}, [north.id]), ["ABC1D23"], "quem só alcança um pátio não vê o outro");
  assert.deepEqual(await plates({ yardId: south.id }, [north.id]), [], "pedir o outro pelo filtro não abre");
  assert.deepEqual(await plates({}, []), []);
  const partner = await read(org, { recipientId: rule.partners[1]! });
  assert.deepEqual([partner.items.map((item) => item.amount), partner.totals.amount, partner.totals.invoiceTax], [["27.90"], "27.90", "5.00"]);
  assert.deepEqual((await read(org, { status: "RECEIVED" })).items.map((item) => item.recipientId), [rule.partners[0]]);
});

test("T-RC-03/04/06 · retido é devido com o beneficiário; pago em parte não distribui; cancelada fica fora", async () => {
  const org = await seedOrganization();
  const yard = await org.yard("Pátio Norte");
  const rule = await seedRule(org, yard.id, [0]);
  const paid = await seedCharge(org, yard.id, "ABC1D23", { rule });
  const partial = await seedCharge(org, yard.id, "XYZ9K88", { rule });
  const cancelled = await seedCharge(org, yard.id, "QWE4R56", { rule });
  await paid.settle(paidAt);
  await admin.impoundPaymentIntent.update({ where: { id: partial.intentId }, data: { status: "funds_held", paid_amount: "40.00", held_amount: "40.00", held_reason: "amount_short" } });
  await admin.impoundPaymentIntent.update({ where: { id: cancelled.intentId }, data: { status: "cancel_requested", cancel_reason: "cancel" } });
  await withTenantRls(admin, org.tenantId, async (tx) => {
    const target = { tenant_id: org.tenantId, charge_id: cancelled.chargeId };
    await tx.impoundPaymentIntent.update({ where: { id: cancelled.intentId }, data: { status: "cancelled" } });
    await tx.payoutCharge.update({ where: { id: cancelled.chargeId }, data: { status: "CANCELLED", cancelled_at: new Date(paidAt), cancelled_by: org.actorId, cancel_reason: "reissue" } });
    await tx.payoutAllocation.updateMany({ where: target, data: { status: "CANCELLED" } });
    await tx.payoutHold.updateMany({ where: target, data: { status: "CANCELLED" } });
  });

  const report = await read(org);
  assert.deepEqual(report.items.map((item) => [item.vehiclePlate, item.recipientId, item.amount, item.status, item.holdReason, item.pendingAmount]), [
    ["ABC1D23", rule.partners[0], "46.50", "TO_PAY", null, "46.50"],
    ["ABC1D23", rule.partners[1], "27.90", "RETAINED", "PENDING_ACCOUNT", "27.90"],
    ["ABC1D23", rule.partners[2], "18.60", "RETAINED", "PENDING_ACCOUNT", "18.60"],
    ["ABC1D23", org.organizationId, "7.00", "TO_PAY", null, "7.00"],
  ]);
  assert.deepEqual([report.totals.payments, report.totals.received, report.totals.retained, report.totals.gross], [1, "0.00", "46.50", "100.00"]);
  assert.deepEqual(report.heldPayments, { count: 1, amount: "40.00" }, "o pago em parte aparece só como valor não distribuído");
});

test("T-RC-07 · estorno reduz a parte devolvida; estorno recusado não reduz; devolução inteira do retido continua visível", async () => {
  const org = await seedOrganization();
  const yard = await org.yard("Pátio Norte");
  const partly = await seedCharge(org, yard.id, "ABC1D23");
  const whole = await seedCharge(org, yard.id, "XYZ9K88", { at: new Date("2026-06-09T12:00:00Z") });
  await partly.settle(paidAt);
  await whole.settle(paidAt);
  await confirmCredit(org, partly, org.organizationId, 7, paidAt);
  const allocationId = (await residualOf(org, partly)).id;
  await refund(org, partly, [{ kind: "hold", holdId: (await holdOf(org, partly)).id, cents: 4_000n }, { kind: "allocation", allocationId, cents: 300n }]);
  const refused = await refund(org, partly, [{ kind: "allocation", allocationId, cents: 100n }]);
  assert.ok(refused.status === "CREATED");
  // O estorno só vira recusado com a recusa confirmada na segunda consulta (20270114060001): a tentativa em posse e, depois, o encerramento.
  await withTenantRls(admin, org.tenantId, async (tx) => {
    assert.equal(await tx.$executeRaw`
      UPDATE payout_outbox_events SET claim_token = ${randomUUID()}::uuid, lease_until = now() + interval '1 minute',
        attempts = 2, operation_fingerprint = 'refund_refused_once'
      WHERE tenant_id = ${org.tenantId}::uuid AND id = ${refused.outboxEventId}::uuid AND status = 'PENDING'`, 1);
    assert.equal(await tx.$executeRaw`
      UPDATE payout_outbox_events SET status = 'FAILED', last_error = 'recipient_recovery_refused', claim_token = NULL, lease_until = NULL
      WHERE tenant_id = ${org.tenantId}::uuid AND id = ${refused.outboxEventId}::uuid`, 1);
    assert.equal(await tx.$executeRaw`UPDATE payout_refunds SET status = 'FAILED' WHERE tenant_id = ${org.tenantId}::uuid AND id = ${refused.refundId}::uuid`, 1);
  });
  await refund(org, whole, [{ kind: "hold", holdId: (await holdOf(org, whole)).id, cents: 9_300n }]);

  const report = await read(org);
  assert.deepEqual(report.items.map((item) => [item.vehiclePlate, item.partKind, item.status, item.amount, item.refundedAmount, item.receivedAmount, item.pendingAmount]), [
    ["ABC1D23", "HOLD", "RETAINED", "93.00", "40.00", "0.00", "53.00"],
    ["ABC1D23", "RESIDUAL", "RECEIVED", "7.00", "3.00", "4.00", "0.00"],
    ["XYZ9K88", "HOLD", "REFUNDED", "93.00", "93.00", "0.00", "0.00"],
    ["XYZ9K88", "RESIDUAL", "TO_PAY", "7.00", "0.00", "0.00", "7.00"],
  ]);
  const { amount, received, toPay, retained, refunded } = report.totals;
  assert.deepEqual([amount, received, toPay, retained, refunded], ["200.00", "4.00", "7.00", "53.00", "136.00"]);
});

test("T-RC-08 · total cobrado, tarifa e forma vêm do livro da cobrança; forma sem evidência fica sem identificação", async () => {
  const org = await seedOrganization();
  const yard = await org.yard("Pátio Norte");
  const booked = await seedCharge(org, yard.id, "ABC1D23", { methods: ["pix", "credit_card"] });
  const unknown = await seedCharge(org, yard.id, "XYZ9K88", { methods: ["pix", "credit_card"], at: new Date("2026-06-09T12:00:00Z") });
  // A tarifa é da plataforma inteira e a vigência é única por forma: data sorteada para não disputar com outra suíte no mesmo banco.
  const effectiveFrom = new Date(Date.UTC(2023, 0, 1) + randomInt(300 * 86_400_000));
  const tariffId = randomUUID();
  await withTenantRls(admin, org.tenantId, async (tx) => {
    await tx.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment", environment: "sandbox" }, update: {} });
    await tx.$executeRaw`
      INSERT INTO billing_provider_tariffs
        (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES (${tariffId}::uuid, 'stripe', 'BRL', 'pix', 'not_applicable', 0, 250, 0, 'gross_up_minimum_net_v1', ${effectiveFrom})`;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (
        id, tenant_id, yard_id, intent_id, operation, provider, external_reference, status, currency,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at, request_fingerprint, created_by
      ) VALUES (
        ${randomUUID()}::uuid, ${org.tenantId}::uuid, ${yard.id}::uuid, ${booked.intentId}::uuid, 'charge:pix', 'stripe', 'ledger-fixture', 'PENDING', 'BRL',
        10000, 0, 0, 250, 10250, ${tariffId}::uuid, ${effectiveFrom}, 'pix', 'not_applicable', 0,
        250, 0, 'gross_up_minimum_net_v1', ${issuedAt}, ${"ab".repeat(32)}, NULL
      )`;
  });
  await booked.settle(paidAt);
  await unknown.settle(paidAt);

  const { totals } = await read(org);
  assert.deepEqual([totals.payments, totals.gross, totals.gatewayFee], [2, "202.50", "2.50"]);
  assert.deepEqual(totals.byMethod, [{ key: "pix", count: 2, amount: "100.00" }, { key: null, count: 2, amount: "100.00" }]);
});

test("T-RC-11/12 · três organizações: cada uma só lê e só exporta o próprio livro", async () => {
  const seeded = [];
  for (const plate of ["AAA1A01", "AAA1A02", "AAA1A03"]) {
    const org = await seedOrganization();
    const yard = await org.yard("Pátio Norte");
    await (await seedCharge(org, yard.id, plate)).settle(paidAt);
    seeded.push({ org, yard, plate });
  }
  for (const [index, { org, plate }] of seeded.entries()) {
    const other = seeded[(index + 1) % seeded.length]!;
    const report = await read(org);
    assert.deepEqual([report.items.map((item) => item.vehiclePlate), report.totals.amount], [[plate, plate], "100.00"]);
    for (const filters of [{ yardId: other.yard.id }, { branchId: other.yard.branchId }, { recipientId: other.org.organizationId }]) {
      assert.deepEqual((await read(org, filters)).items, [], JSON.stringify(Object.keys(filters)));
    }
    assert.deepEqual((await read(org, {}, [other.yard.id])).items, [], "alcance apontando para outra organização não abre nada");
  }
  const [{ org }] = seeded as [typeof seeded[number]];
  await serviceOf().requestExport(actorOf(org), JUNE, "csv");
  const audits = await admin.auditLog.findMany({ where: { tenant_id: { in: seeded.map((entry) => entry.org.tenantId) }, entity: "payment_receipts_report" } });
  assert.deepEqual(audits.map((audit) => [audit.tenant_id, audit.actor_user_id, audit.action, audit.metadata]),
    [[org.tenantId, org.actorId, "reports.export.completed", { report: "payment_receipts", format: "csv", ...JUNE, record_count: 2 }]]);
});

test("T-RC-13 · trocar a regra e o imposto depois não muda o que já foi repartido", async () => {
  const org = await seedOrganization();
  const yard = await org.yard("Pátio Norte");
  const rule = await seedRule(org, yard.id, [0]);
  await (await seedCharge(org, yard.id, "ABC1D23", { rule })).settle(paidAt);
  const before = await read(org);
  assert.equal(before.items.length, 4);

  const changedAt = new Date("2026-06-20T12:00:00Z");
  await withTenantRls(admin, org.tenantId, async (tx) => {
    await tx.payoutRule.update({ where: { id: rule.rule.id }, data: { status: "ARCHIVED", effective_to: changedAt } });
    await tx.tenantPayoutSetting.updateMany({ where: { tenant_id: org.tenantId }, data: { valid_to: changedAt } });
    await tx.tenantPayoutSetting.create({ data: { tenant_id: org.tenantId, invoice_tax_rate: "10", municipal_tax_rate: "10", valid_from: changedAt } });
  });
  assert.deepEqual(await read(org), before);
});


test("T-RC-PLACA-DB busca por placa e sem forma conserva total e arquivo do mesmo conjunto", async () => {
  const org = await seedOrganization();
  const yard = await org.yard("Pátio do relatório");
  const identified = await seedCharge(org, yard.id, "ABC1D23");
  const unknown = await seedCharge(org, yard.id, "XYZ9K88", { methods: ["pix", "credit_card"] });
  for (const charge of [identified, unknown]) await charge.settle(paidAt);
  const report = await read(org, { search: "xyz9", method: "unknown" });
  assert.equal(report.total, 2);
  assert.equal(report.totals.amount, "100.00");
  assert.ok(report.items.every((item) => item.vehiclePlate === "XYZ9K88" && item.paymentMethod === null));
  const filtered = { ...JUNE, search: "xyz9", method: "unknown" as const };
  const file = await serviceOf().requestExport(actorOf(org), filtered, "csv");
  assert.equal(file.status, 200);
  assert.equal(file.file!.rowCount, report.total);
  const body = file.file!.body.toString();
  assert.match(body, /XYZ9K88/);
  assert.doesNotMatch(body, /ABC1D23/);
  assert.deepEqual((await read(org, { search: "ABC", method: "unknown" })).items, []);
});

/** Ato e ingresso com as mesmas referências que a quitação grava; sem recalcular encargo ou split. */
async function seedCounterReceipt(org: Organization, yardId: string, amount: string, plate: string, at = paidAt) {
  const process = await seedCharge(org, yardId, plate);
  const account = await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: `Conta sintética ${randomUUID()}`, kind: "bank" } });
  const id = randomUUID();
  const title = await admin.financialTitle.create({ data: {
    tenant_id: org.tenantId, yard_id: yardId, account_id: account.id, direction: "receivable", party_type: "customer", party_name: "Pagador sintético",
    amount, paid_amount: amount, status: "paid", issue_date: new Date(at), due_date: new Date(at), competencia: at.slice(0, 7), source_type: "impound_process", source_id: id,
  } });
  const entry = await admin.financialEntry.create({ data: {
    tenant_id: org.tenantId, yard_id: yardId, title_id: title.id, account_id: account.id, direction: "in", amount, currency: "BRL", payment_method: "pix",
    occurred_at: new Date(at), competencia: at.slice(0, 7),
  } });
  const receipt = await admin.impoundManualSettlement.create({ data: {
    id, tenant_id: org.tenantId, process_id: process.processId, actor_user_id: org.actorId, created_by: org.actorId, client_action_id: randomUUID(),
    request_fingerprint: "a".repeat(64), title_id: title.id, entry_id: entry.id, account_id: account.id, payment_method: "pix", amount, paid_at: new Date(at),
    origin: "counter", receipt_snapshot: { version: 1, currency: "BRL" },
  } });
  return { receipt, entry, title, process };
}

test("T-BAL-DB-01 balcão e on-line com espelho de caixa: uma contribuição por fonte, pátio e centavos iguais no arquivo", async () => {
  const org = await seedOrganization();
  const north = await org.yard("Pátio Norte"), south = await org.yard("Pátio Sul");
  const counter = await seedCounterReceipt(org, north.id, "0.10", "BAL1A11");
  await seedCounterReceipt(org, south.id, "0.20", "BAL2A22");
  const other = await seedOrganization();
  await seedCounterReceipt(other, (await other.yard("Pátio externo")).id, "700.00", "OUT1A11");
  const before = await read(org, {}, [north.id]);
  assert.deepEqual(before.items.map((item) => [item.id, item.origin, item.amount, item.receivedAmount]), [[counter.receipt.id, "counter", "0.10", "0.10"]]);
  const online = await seedCharge(org, north.id, "WEB1A11");
  await online.settle(paidAt);
  // O ingresso financeiro do on-line não é um segundo ato de balcão.
  const onlineActId = randomUUID();
  const onlineTitle = await admin.financialTitle.create({ data: {
    tenant_id: org.tenantId, yard_id: north.id, account_id: counter.entry.account_id, direction: "receivable", party_type: "customer", party_name: "Pagador on-line sintético",
    amount: "100.00", paid_amount: "100.00", status: "paid", issue_date: new Date(paidAt), due_date: new Date(paidAt), competencia: "2026-06", source_type: "impound_process", source_id: onlineActId,
  } });
  const onlineEntry = await admin.financialEntry.create({ data: {
    tenant_id: org.tenantId, yard_id: north.id, title_id: onlineTitle.id, account_id: counter.entry.account_id, direction: "in", amount: "100.00", payment_method: "pix",
    occurred_at: new Date(paidAt), competencia: "2026-06", description: "Espelho on-line sintético",
  } });
  const onlineReceipt = await admin.impoundPaymentReceipt.create({ data: {
    tenant_id: org.tenantId, intent_id: online.intentId, provider: "asaas", external_charge_id: randomUUID(), provider_payment_intent_id: randomUUID(),
    gross_cents: 10_000n, service_cents: 10_000n, applied_service_cents: 10_000n, provider_paid_at: new Date(paidAt), origin_account_id: counter.entry.account_id,
  } });
  await admin.impoundManualSettlement.create({ data: {
    id: onlineActId, tenant_id: org.tenantId, process_id: online.processId, actor_user_id: org.actorId, created_by: org.actorId, client_action_id: randomUUID(),
    request_fingerprint: "c".repeat(64), title_id: onlineTitle.id, entry_id: onlineEntry.id, account_id: counter.entry.account_id, payment_method: "pix", amount: "100.00", paid_at: new Date(paidAt),
    origin: "online", payment_intent_id: online.intentId, receipt_id: onlineReceipt.id, act_n: 1, posting_date: new Date("2026-06-11T00:00:00Z"), receipt_snapshot: { version: 1, currency: "BRL" },
  } });
  const report = await read(org, {}, [north.id]);
  assert.equal(report.items.filter((item) => item.origin === "counter").length, 1);
  assert.equal(report.items.filter((item) => item.origin === "online").length, 2, "duas partes congeladas do mesmo pagamento on-line");
  assert.equal(report.totals.payments, 2);
  assert.equal(report.totals.amount, "100.10");
  assert.equal(report.totals.gross, "100.10");
  assert.equal(report.totals.received, "0.10", "parte on-line sem confirmação individual não vira recebida");
  assert.ok(report.items.every((item) => item.yardId === north.id));
  assert.deepEqual((await read(org, { yardId: south.id }, [north.id])).items, []);
  assert.deepEqual((await read(org, {}, [])).items, []);
  assert.equal((await read(org)).totals.amount, "100.30");
  for (const format of ["csv", "xlsx"] as const) {
    const file = await serviceOf([north.id]).requestExport(actorOf(org), JUNE, format);
    assert.equal(file.status, 200);
    assert.equal(file.file!.rowCount, report.total);
    const { readXlsx } = await import("../src/modules/auction/auction-result-xlsx.js");
    const rows = format === "csv" ? file.file!.body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n").map((line) => line.split(";")) : readXlsx(file.file!.body).rows.map((row) => row.cells.map((cell) => cell.text));
    const value = rows[0]!.indexOf("Valor");
    assert.equal(rows.find((row) => row[0] === "TOTAL")?.[value], report.totals.amount);
    assert.ok(rows.some((row) => row.includes("Balcão")));
    assert.ok(rows.some((row) => row.includes("On-line")));
  }
});

test("T-BAL-DB-02 cancelamento avulso e exclusão não somam; estorno canônico compensa sem duplicar o caixa", async () => {
  const org = await seedOrganization(), yard = await org.yard("Pátio do balcão");
  const cancelled = await seedCounterReceipt(org, yard.id, "11.00", "CAN1A11");
  await admin.financialTitle.update({ where: { id: cancelled.title.id }, data: { status: "cancelled", paid_amount: 0 } });
  const deleted = await seedCounterReceipt(org, yard.id, "12.00", "DEL1A11");
  await admin.financialEntry.update({ where: { id: deleted.entry.id }, data: { deleted_at: new Date(paidAt) } });
  const reversed = await seedCounterReceipt(org, yard.id, "13.00", "REV1A11");
  const contra = await admin.financialEntry.create({ data: {
    tenant_id: org.tenantId, yard_id: yard.id, title_id: reversed.title.id, account_id: reversed.entry.account_id, direction: "out", amount: "13.00", payment_method: "pix",
    occurred_at: new Date(paidAt), competencia: "2026-06", reversal_of: reversed.entry.id,
  } });
  const reversal = await admin.impoundSettlementReversal.create({ data: {
    tenant_id: org.tenantId, process_id: reversed.process.processId, settlement_id: reversed.receipt.id, title_id: reversed.title.id,
    original_entry_id: reversed.entry.id, counter_entry_id: contra.id, actor_user_id: org.actorId, client_action_id: randomUUID(), request_fingerprint: "b".repeat(64),
    reason: "Estorno sintético", reopened_charge_count: 0, occurred_at: new Date(paidAt),
  } });
  const boundary = await seedCounterReceipt(org, yard.id, "0.31", "DAT1A11", "2026-07-01T01:00:00Z");
  await seedCounterReceipt(org, yard.id, "99.00", "DAT2A22", "2026-07-01T04:00:00Z");
  const report = await read(org);
  assert.deepEqual(report.items.map((item) => [item.id, item.paidOn]).sort(), [
    [boundary.receipt.id, "2026-06-30"], [reversed.receipt.id, "2026-06-11"], [reversal.id, "2026-06-11"],
  ].sort());
  assert.equal(report.totals.amount, "0.31");
  assert.equal(report.totals.received, "0.31");
  assert.equal((await read(org, { method: "cash" })).total, 0);
  assert.equal((await read(org, { search: "DAT1" })).total, 1);
  assert.equal((await read(org, { branchId: randomUUID() })).total, 0);
  assert.equal((await read(org, { recipientId: org.organizationId })).total, 0, "balcão não inventa destinatário do livro de repasse");
});

test("T-EST-DB-01 junho permanece cheio e julho recebe um único estorno no fuso do pátio, com filtros e arquivos", async () => {
  const org = await seedOrganization(), north = await org.yard("Norte"), south = await org.yard("Sul");
  const other = await seedOrganization(), external = await other.yard("Externo");
  async function reversedReceipt(owner: Organization, yardId: string, amount: string, plate: string, occurredAt: string) {
    const seeded = await seedCounterReceipt(owner, yardId, amount, plate);
    const contra = await admin.financialEntry.create({ data: {
      tenant_id: owner.tenantId, yard_id: yardId, title_id: seeded.title.id, account_id: seeded.entry.account_id,
      direction: "out", amount, payment_method: "pix", occurred_at: new Date(occurredAt), competencia: occurredAt.slice(0, 7), reversal_of: seeded.entry.id,
    } });
    const reversal = await admin.impoundSettlementReversal.create({ data: {
      tenant_id: owner.tenantId, process_id: seeded.process.processId, settlement_id: seeded.receipt.id, title_id: seeded.title.id,
      original_entry_id: seeded.entry.id, counter_entry_id: contra.id, actor_user_id: owner.actorId, client_action_id: randomUUID(),
      request_fingerprint: "d".repeat(64), reason: "Estorno sintético", reopened_charge_count: 0, occurred_at: new Date(occurredAt),
    } });
    await admin.financialTitle.update({ where: { id: seeded.title.id }, data: { status: "cancelled", paid_amount: 0 } });
    return { ...seeded, reversal };
  }
  const main = await reversedReceipt(org, north.id, "42.17", "EST1A11", "2026-07-01T03:30:00Z");
  await reversedReceipt(org, south.id, "99.00", "EST2A22", "2026-07-01T03:30:00Z");
  await reversedReceipt(other, external.id, "888.00", "EST3A33", "2026-07-01T03:30:00Z");
  const boundary = await reversedReceipt(org, north.id, "0.31", "EST4A44", "2026-07-01T02:30:00Z");
  // Tudo o que esta organização recebeu no balcão foi estornado: a margem de veículos não conta nada.
  const margin = await createVehicleMarginReportRepository(admin).read(org.tenantId);
  assert.deepEqual([margin.totalCount, margin.totalReceivedCents], [0, 0]);
  const june = await read(org, { search: "EST1" }, [north.id]);
  assert.deepEqual(june.items.map((item) => [item.id, item.amount, item.paidOn]), [[main.receipt.id, "42.17", "2026-06-11"]]);
  assert.equal(june.totals.received, "42.17");
  const julyFilters = { from: "2026-07-01", to: "2026-07-31", method: "pix" as const };
  const july = await read(org, julyFilters, [north.id]);
  assert.deepEqual(july.items.map((item) => [item.id, item.partKind, item.amount, item.paidOn]), [[main.reversal.id, "COUNTER_REVERSAL", "-42.17", "2026-07-01"]]);
  assert.equal(july.totals.received, "-42.17");
  assert.equal(july.totals.gross, "-42.17");
  const together = await read(org, { from: JUNE.from, to: julyFilters.to }, [north.id]);
  assert.equal(together.total, 4);
  assert.equal(together.totals.amount, "0.00");
  assert.equal(together.totals.received, "0.00");
  const localJune = await read(org, { search: "EST4" }, [north.id]);
  assert.equal(localJune.total, 2);
  assert.equal(localJune.totals.received, "0.00");
  assert.equal(localJune.items.find((item) => item.id === boundary.reversal.id)?.paidOn, "2026-06-30");
  assert.equal((await read(org, { ...julyFilters, method: "cash" }, [north.id])).total, 0);
  assert.equal((await read(org, { ...julyFilters, yardId: south.id }, [north.id])).total, 0);
  assert.equal((await read(org, { ...julyFilters, branchId: south.branchId }, [north.id])).total, 0);
  assert.equal((await read(org, { ...julyFilters, recipientId: org.organizationId }, [north.id])).total, 0);
  assert.equal((await read(org, { ...julyFilters, search: "EST2" }, [north.id])).total, 0);
  assert.equal((await read(other, { ...julyFilters, search: "EST1" })).total, 0);
  for (const format of ["csv", "xlsx"] as const) {
    const file = await serviceOf([north.id]).requestExport(actorOf(org), julyFilters, format);
    assert.equal(file.status, 200);
    assert.equal(file.file!.rowCount, 1);
    const { readXlsx } = await import("../src/modules/auction/auction-result-xlsx.js");
    const rows = format === "csv" ? file.file!.body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n").map((line) => line.split(";")) : readXlsx(file.file!.body).rows.map((row) => row.cells.map((cell) => cell.text));
    const value = rows[0]!.indexOf("Valor");
    assert.equal(rows.find((row) => row[0] === "TOTAL")?.[value], july.totals.amount);
    assert.equal(rows.find((row) => row[0] === "Recebido")?.[value], july.totals.received);
    assert.ok(rows.some((row) => row.includes("Estorno de balcão")));
  }
});
