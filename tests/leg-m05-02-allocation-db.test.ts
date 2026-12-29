import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { PrismaPayoutAllocationRepository } from "../src/modules/payouts/payout-allocation-prisma.repository.js";
import type { PayoutCalculationInput } from "../src/modules/payouts/payout-allocation.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(databaseUrl);
const repository = new PrismaPayoutAllocationRepository();
const effectiveFrom = new Date("2025-01-01T00:00:00Z");
const businessAt = new Date("2026-06-01T00:00:00Z");
let role: EphemeralRole | undefined;

before(async () => {
  role = await createEphemeralRole(admin, databaseUrl);
});
after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

function inTenant<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  assert.ok(role);
  return withTenantRls(role.client, tenantId, work, { isolationLevel: "ReadCommitted" });
}

async function seed(yardActive = true) {
  const slug = `payout-reserve-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({
    data: { tenant_id: tenantId, name: "Operador", email: `${slug}@example.invalid` },
  });
  const { id: yardId } = await admin.yard.create({
    data: { tenant_id: tenantId, name: "Pátio", address: "Rua de teste", active: yardActive },
  });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" },
  });
  const { id: processId } = await admin.impoundProcess.create({
    data: {
      tenant_id: tenantId, yard_id: yardId, profile_id: jurisdictionId, origin_authority: "Autoridade",
      vehicle_plate: "ABC1D23", entered_at: effectiveFrom, status: "ACTIVE_CUSTODY",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    },
  });
  const { id: intentId } = await admin.impoundPaymentIntent.create({
    data: {
      tenant_id: tenantId, process_id: processId, amount: "100.00", methods: ["pix"], status: "pending",
      payer_name: "Pagador", payer_document: "00000000000", provider: "stripe",
      expires_at: new Date("2030-01-01T00:00:00Z"), settled_charge_ids: [], created_at: businessAt,
    },
  });
  const tax = await admin.tenantPayoutSetting.create({
    data: { tenant_id: tenantId, invoice_tax_rate: 5, municipal_tax_rate: 2, valid_from: effectiveFrom },
  });
  return { tenantId, actorId, yardId, processId, intentId, yardActive, taxId: tax.id };
}

type Fixture = Awaited<ReturnType<typeof seed>>;

function createRecipient(base: Fixture, kind: "YARD" | "ORGANIZATION" | "PLATFORM", active = true) {
  return admin.payoutRecipient.create({
    data: {
      tenant_id: base.tenantId, yard_id: kind === "YARD" ? base.yardId : null, kind, display_name: kind,
      status: active ? "ACTIVE" : "PENDING_ACCOUNT",
      payment_account_ref: active && kind !== "PLATFORM" ? `acct-${kind}` : null,
      account_confirmed_at: active && kind !== "PLATFORM" ? effectiveFrom : null, effective_from: effectiveFrom,
      created_by: base.actorId, updated_by: base.actorId,
    },
  });
}

async function createDirectRule(base: Fixture) {
  const partner = await createRecipient(base, "YARD");
  const rule = await admin.payoutRule.create({
    data: {
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", recipient_id: partner.id,
      percentage: 80, status: "ACTIVE", version: 1, effective_from: effectiveFrom,
      reason: "Regra de teste", confirmed_by: base.actorId, confirmed_at: effectiveFrom,
      created_by: base.actorId, updated_by: base.actorId,
    },
  });
  return {
    kind: "DIRECT" as const, id: rule.id, recipientId: partner.id, version: rule.version, percentage: "80",
    recipient: { status: "ACTIVE" as const, accountConfirmed: true, paymentAccountRef: "acct-YARD" },
  };
}

function reserve(base: Fixture, overrides: Partial<PayoutCalculationInput> = {}) {
  const calculation: PayoutCalculationInput = {
    serviceDueCents: 10_000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2",
    platformMarginRate: "0", yardActive: base.yardActive, rule: null, profileShares: [], ...overrides,
  };
  const plan = calculatePayoutPlan(calculation);
  return (tx: Prisma.TransactionClient) => repository.reservePlan(tx, {
    ...base, rule: calculation.rule, plan,
  });
}

function readBook(base: Fixture) {
  const where = { tenant_id: base.tenantId, intent_id: base.intentId, process_id: base.processId };
  return inTenant(base.tenantId, async (tx) => ({
    charges: await tx.payoutCharge.findMany({ where }),
    allocations: await tx.payoutAllocation.findMany({ where, orderBy: { kind: "asc" } }),
    holds: await tx.payoutHold.findMany({ where, orderBy: { amount: "desc" } }),
    outbox: await tx.patioChargeOutbox.count({ where: { tenant_id: base.tenantId } }),
  }));
}

test("T-25-db · política tributária mantém predicados integrais e vigência da organização", async () => {
  const policies = await admin.$queryRaw<Array<{ read: string; write: string }>>`
    SELECT qual AS "read", with_check AS "write" FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'tenant_payout_settings'
      AND policyname = 'tenant_payout_settings_tenant_isolation' AND cmd = 'ALL'
  `;
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policies, [{ read: predicate, write: predicate }]);

  const base = await seed();
  const rows = await inTenant(base.tenantId, (tx) => tx.tenantPayoutSetting.findMany({
    where: { tenant_id: base.tenantId, valid_from: { lte: businessAt }, valid_to: null },
    select: { id: true },
  }));
  assert.deepEqual(rows, [{ id: base.taxId }]);
});

test("T-26-db · regra e conta aptas em pátio inativo gravam reserva integral sem RULE", async () => {
  const base = await seed(false);
  const organization = await createRecipient(base, "ORGANIZATION");
  const rule = await createDirectRule(base);
  const chargeId = await inTenant(base.tenantId, reserve(base, { rule }));

  const { charges, allocations, holds, outbox } = await readBook(base);
  assert.deepEqual(charges.map((row) => [row.id, row.yard_active, row.rule_id]), [[chargeId, false, rule.id]]);
  assert.deepEqual(allocations.map((part) => [part.kind, part.recipient_id, part.amount.toFixed(2)]), [
    ["RESIDUAL", organization.id, "7.00"],
  ]);
  assert.deepEqual(holds.map((hold) => [hold.due_recipient_id, hold.reason, hold.remaining_amount.toFixed(2)]), [
    [rule.recipientId, "YARD_INACTIVE", "93.00"],
  ]);
  assert.equal(outbox, 0);

  // A zero-valued RULE preserves the arithmetic and exercises the inactive-yard invariant at commit.
  let reachedCommit = false;
  await assert.rejects(inTenant(base.tenantId, async (tx) => {
    await tx.payoutAllocation.create({
      data: {
        tenant_id: base.tenantId, charge_id: chargeId, intent_id: base.intentId, process_id: base.processId,
        kind: "RULE", recipient_id: rule.recipientId, rule_id: rule.id, rule_version: rule.version,
        payment_account_ref: "acct-YARD", rate: "80", amount: 0,
      },
    });
    reachedCommit = true;
  }), /inactive_yard_has_rule/);
  assert.equal(reachedCommit, true);
  assert.equal((await readBook(base)).allocations.length, 1);
});

test("T-33-db · perfil grava versão da RULE e conserva o destino de cada reserva", async () => {
  const base = await seed();
  await createRecipient(base, "ORGANIZATION");
  const partners: Array<{ recipient: Awaited<ReturnType<typeof createRecipient>>; percentage: string }> = [];
  for (const percentage of ["50", "30", "20"]) {
    partners.push({ recipient: await createRecipient(base, "YARD"), percentage });
  }

  const profile = await admin.$transaction(async (tx) => {
    const profileRow = await tx.yardPayoutProfile.create({
      data: {
        tenant_id: base.tenantId, yard_id: base.yardId, receipt_mode: "PLATFORM_ACCOUNT",
        status: "ACTIVE", version: 3, created_by: base.actorId, updated_by: base.actorId,
      },
    });
    await tx.yardPayoutProfileShare.createMany({
      data: partners.map(({ recipient, percentage }, index) => ({
        tenant_id: base.tenantId, profile_id: profileRow.id, recipient_id: recipient.id,
        percentage, entry_seq: BigInt(index + 1), entered_profile_at: effectiveFrom,
      })),
    });
    return profileRow;
  });
  const rule = await admin.payoutRule.create({
    data: {
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", profile_id: profile.id,
      status: "ACTIVE", version: 1, effective_from: effectiveFrom, reason: "Perfil de teste",
      confirmed_by: base.actorId, confirmed_at: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
    },
  });
  await admin.payoutRecipient.updateMany({
    where: { tenant_id: base.tenantId, id: { in: partners.slice(1).map(({ recipient }) => recipient.id) } },
    data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
  });

  const chargeId = await inTenant(base.tenantId, reserve(base, {
    rule: { kind: "PROFILE", id: rule.id, version: rule.version, profileId: profile.id, profileVersion: profile.version },
    profileShares: partners.map(({ recipient, percentage }, index) => ({
      recipientId: recipient.id, percentage, entrySeq: BigInt(index + 1), enteredProfileAt: effectiveFrom,
      recipient: index === 0
        ? { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "acct-YARD" }
        : { status: "PENDING_ACCOUNT", accountConfirmed: false },
    })),
  }));
  const book = await readBook(base);
  assert.deepEqual(book.charges.map(({ id, profile_id }) => [id, profile_id]), [[chargeId, profile.id]]);
  assert.deepEqual(book.allocations.filter(({ kind }) => kind === "RULE").map((part) => [
    part.recipient_id, part.profile_id, part.profile_version, part.amount.toFixed(2),
  ]), [[partners[0]?.recipient.id, profile.id, 3, "46.50"]]);
  assert.deepEqual(book.holds.map((hold) => [hold.due_recipient_id, hold.amount.toFixed(2), hold.reason]), [
    [partners[1]?.recipient.id, "27.90", "PENDING_ACCOUNT"],
    [partners[2]?.recipient.id, "18.60", "PENDING_ACCOUNT"],
  ]);
});

test("T-30 · ORGANIZATION é obrigatória e margem positiva exige PLATFORM", async () => {
  const base = await seed();
  const attempt = reserve(base);
  await assert.rejects(inTenant(base.tenantId, attempt), { message: "organization_recipient_required" });
  assert.deepEqual(await readBook(base), { charges: [], allocations: [], holds: [], outbox: 0 });

  const org = await createRecipient(base, "ORGANIZATION", false);
  await assert.rejects(inTenant(base.tenantId, attempt), { message: "organization_recipient_required" });
  assert.deepEqual(await readBook(base), { charges: [], allocations: [], holds: [], outbox: 0 });
  await admin.payoutRecipient.update({
    where: { tenant_id_id: { tenant_id: base.tenantId, id: org.id } },
    data: { status: "ACTIVE", payment_account_ref: "acct-ORGANIZATION", account_confirmed_at: effectiveFrom },
  });

  await assert.rejects(inTenant(base.tenantId, reserve(base, { platformMarginRate: "1" })), {
    message: "platform_recipient_required",
  });
  assert.deepEqual(await readBook(base), { charges: [], allocations: [], holds: [], outbox: 0 });
  const chargeId = await inTenant(base.tenantId, attempt);
  const book = await readBook(base);
  assert.deepEqual(book.charges.map(({ id }) => id), [chargeId]);
  assert.deepEqual(book.allocations.map(({ kind }) => kind), ["RESIDUAL"]);
});

function createMarginRule(base: Fixture, percentage: number) {
  return admin.payoutPlatformMarginRule.create({
    data: {
      tenant_id: base.tenantId, version: 1, percentage, status: "ACTIVE",
      effective_from: effectiveFrom, reason: "Margem de teste", contract_approved_at: effectiveFrom,
      contract_approved_by: base.actorId, created_by: base.actorId, updated_by: base.actorId,
    },
  });
}

test("T-03-db/T-08/T-17 · tributos separados na cabeça e contas congeladas no replay", async () => {
  const base = await seed();
  const organization = await createRecipient(base, "ORGANIZATION");
  const platform = await createRecipient(base, "PLATFORM");
  const rule = await createDirectRule(base);
  await createMarginRule(base, 1);
  const attempt = reserve(base, { rule, platformMarginRate: "1" });
  const chargeId = await inTenant(base.tenantId, attempt);

  const book = await readBook(base);
  assert.deepEqual(book.charges.map((row) => [
    row.id, row.tax_invoice_amount.toFixed(2), row.tax_municipal_amount.toFixed(2), row.status,
  ]), [[chargeId, "5.00", "2.00", "CALCULATED"]]);
  assert.deepEqual(book.allocations.map((part) => [
    part.kind, part.payment_account_ref, part.amount.toFixed(2), part.status,
  ]), [
    ["PLATFORM_MARGIN", null, "1.00", "CALCULATED"],
    ["RESIDUAL", "acct-ORGANIZATION", "25.60", "CALCULATED"],
    ["RULE", "acct-YARD", "74.40", "CALCULATED"],
  ]);
  assert.deepEqual(book.holds, []);

  await admin.payoutRecipient.updateMany({
    where: { tenant_id: base.tenantId, id: { in: [organization.id, platform.id, rule.recipientId] } },
    data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
  });
  assert.equal(await inTenant(base.tenantId, attempt), chargeId);
  assert.deepEqual(await readBook(base), book);
});

test("T-PLAT-03-db · duas reservas concorrentes gravam uma cabeça e uma margem interna", async () => {
  const base = await seed();
  const organization = await createRecipient(base, "ORGANIZATION");
  const platform = await createRecipient(base, "PLATFORM");
  await createMarginRule(base, 2.345);
  const attempt = reserve(base, { platformMarginRate: "2.345" });

  const [first, second] = await Promise.all([inTenant(base.tenantId, attempt), inTenant(base.tenantId, attempt)]);
  assert.equal(first, second);
  const { charges, allocations, holds, outbox } = await readBook(base);
  assert.deepEqual(charges.map(({ id }) => id), [first]);
  assert.equal(charges[0]?.gross_amount.toFixed(2), "102.35");
  assert.deepEqual(allocations.map(({ charge_id, kind, recipient_id, payment_account_ref, amount }) =>
    [charge_id, kind, recipient_id, payment_account_ref, amount.toFixed(2)]), [
    [first, "PLATFORM_MARGIN", platform.id, null, "2.35"],
    [first, "RESIDUAL", organization.id, "acct-ORGANIZATION", "7.00"],
  ]);
  assert.deepEqual(holds.map(({ charge_id, reason, amount }) =>
    [charge_id, reason, amount.toFixed(2)]), [[first, "NO_RULE", "93.00"]]);
  assert.equal(outbox, 0);
});

test("erro posterior na transação do chamador desfaz a cabeça, a parte e a reserva", async () => {
  const base = await seed();
  await createRecipient(base, "ORGANIZATION");
  await assert.rejects(inTenant(base.tenantId, async (tx) => {
    await reserve(base)(tx);
    throw new Error("rollback do chamador");
  }), { message: "rollback do chamador" });
  assert.deepEqual(await readBook(base), { charges: [], allocations: [], holds: [], outbox: 0 });
});
