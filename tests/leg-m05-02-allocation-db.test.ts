import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { PrismaPayoutAllocationRepository } from "../src/modules/payouts/payout-allocation-prisma.repository.js";
import { RlsPrismaPayoutReconciliationReader } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import { toPayoutReconciliation } from "../src/modules/payouts/payout-reconciliation.service.js";
import type { PayoutCalculationInput } from "../src/modules/payouts/payout-allocation.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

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
  const { id: branchId } = await admin.branch.create({
    data: { tenant_id: tenantId, name: "Filial", code: "FILIAL-1" },
  });
  const { id: yardId } = await admin.yard.create({
    data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua de teste", active: yardActive },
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
  const connectionId = await seedPaymentProviderConnection(admin, tenantId, "stripe");
  const { id: intentId } = await admin.impoundPaymentIntent.create({
    data: {
      tenant_id: tenantId, process_id: processId, amount: "100.00", methods: ["pix"], status: "pending",
      payer_name: "Pagador", payer_document: "00000000000", provider: "stripe",
      payment_connection_id: connectionId,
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

async function createDirectRule(base: Fixture, percentage = "80") {
  const partner = await createRecipient(base, "YARD");
  const rule = await admin.payoutRule.create({
    data: {
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", recipient_id: partner.id,
      percentage: Number(percentage), status: "ACTIVE", version: 1, effective_from: effectiveFrom,
      reason: "Regra de teste", confirmed_by: base.actorId, confirmed_at: effectiveFrom,
      created_by: base.actorId, updated_by: base.actorId,
    },
  });
  return {
    kind: "DIRECT" as const, id: rule.id, recipientId: partner.id, version: rule.version, percentage,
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

  const normalize = (definition: string) => definition.replace(/\s+/g, " ").trim();
  const indexes = await admin.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'tenant_payout_settings'
  `;
  assert.deepEqual(Object.fromEntries(indexes.map(({ indexname, indexdef }) => [indexname, normalize(indexdef)])), {
    tenant_payout_settings_pkey: "CREATE UNIQUE INDEX tenant_payout_settings_pkey ON public.tenant_payout_settings USING btree (id)",
    tenant_payout_settings_tenant_id_id_key: "CREATE UNIQUE INDEX tenant_payout_settings_tenant_id_id_key ON public.tenant_payout_settings USING btree (tenant_id, id)",
    tenant_payout_settings_tenant_valid_from_idx: "CREATE INDEX tenant_payout_settings_tenant_valid_from_idx ON public.tenant_payout_settings USING btree (tenant_id, valid_from)",
    tenant_payout_settings_no_overlap: "CREATE INDEX tenant_payout_settings_no_overlap ON public.tenant_payout_settings USING gist (tenant_id, tstzrange(valid_from, valid_to, '[)'::text))",
  });
  const constraints = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'public.tenant_payout_settings'::regclass
      AND contype IN ('c', 'f', 'p', 'u', 'x')
  `;
  assert.deepEqual(Object.fromEntries(constraints.map(({ name, definition }) => [name, normalize(definition)])), {
    tenant_payout_settings_pkey: "PRIMARY KEY (id)",
    tenant_payout_settings_rates_check: "CHECK ((((invoice_tax_rate >= (0)::numeric) AND (invoice_tax_rate <= (100)::numeric)) AND ((municipal_tax_rate >= (0)::numeric) AND (municipal_tax_rate <= (100)::numeric))))",
    tenant_payout_settings_period_check: "CHECK (((valid_to IS NULL) OR (valid_to > valid_from)))",
    tenant_payout_settings_tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
    tenant_payout_settings_tenant_id_id_key: "UNIQUE (tenant_id, id)",
    tenant_payout_settings_no_overlap: "EXCLUDE USING gist (tenant_id WITH =, tstzrange(valid_from, valid_to, '[)'::text) WITH &&)",
  });

  const a = await seed();
  const b = await seed();
  const c = await seed();
  const activePeriod = { valid_from: { lte: businessAt }, OR: [{ valid_to: null }, { valid_to: { gt: businessAt } }] };
  const readTax = (tenant: Fixture) => inTenant(tenant.tenantId, (tx) => tx.tenantPayoutSetting.findMany({
    where: { tenant_id: tenant.tenantId }, orderBy: { valid_from: "asc" },
  }));
  const before = await Promise.all([readTax(a), readTax(b), readTax(c)]);
  assert.deepEqual(before.map(rows => rows.map(({ id }) => id)), [[a.taxId], [b.taxId], [c.taxId]]);
  const successor = await inTenant(a.tenantId, async (tx) => {
    const bScope = { tenant_id: b.tenantId, id: b.taxId, ...activePeriod };
    assert.equal(await tx.tenantPayoutSetting.findFirst({ where: bScope }), null);
    assert.deepEqual(await tx.tenantPayoutSetting.updateMany({
      where: bScope, data: { valid_to: businessAt },
    }), { count: 0 });
    assert.deepEqual(await tx.tenantPayoutSetting.updateMany({
      where: { tenant_id: a.tenantId, id: a.taxId, valid_to: null },
      data: { valid_to: businessAt },
    }), { count: 1 });
    const next = await tx.tenantPayoutSetting.create({
      data: { tenant_id: a.tenantId, invoice_tax_rate: 6, municipal_tax_rate: 3, valid_from: businessAt },
    });
    assert.deepEqual(await tx.tenantPayoutSetting.findMany({
      where: { tenant_id: a.tenantId, ...activePeriod },
    }), [next]);
    return next;
  });
  assert.deepEqual(await readTax(a), [{ ...before[0]![0], valid_to: businessAt }, successor]);
  assert.deepEqual(await Promise.all([readTax(b), readTax(c)]), before.slice(1));
});

test("T-26-db · regra e conta aptas em pátio inativo gravam reserva integral sem RULE", async () => {
  const base = await seed(false);
  const controls = [await seed(), await seed()];
  for (const control of controls) {
    await createRecipient(control, "ORGANIZATION");
    await inTenant(control.tenantId, reserve(control, { rule: await createDirectRule(control) }));
  }
  const before = await Promise.all(controls.map(readBook));
  assert.deepEqual(before.map(book => book.charges.length), [1, 1]);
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
  assert.deepEqual(await readBook(base), { charges, allocations, holds, outbox });
  assert.deepEqual(await Promise.all(controls.map(readBook)), before);
});

test("T-26c-db GRAVE-2 · regra direta a 0% grava parte zerada que a conferência não conta como parte a creditar", async () => {
  const base = await seed();
  await createRecipient(base, "ORGANIZATION");
  const rule = await createDirectRule(base, "0");
  const chargeId = await inTenant(base.tenantId, reserve(base, { rule }));
  const book = await readBook(base);
  assert.equal(book.charges.length, 1);
  assert.deepEqual(book.allocations.map((part) => [part.kind, part.amount.toFixed(2)]), [
    ["RESIDUAL", "100.00"],
    ["RULE", "0.00"],
  ]);
  assert.deepEqual(book.holds, []);

  const reader = new RlsPrismaPayoutReconciliationReader(role!.client);
  const facts = await reader.find({ tenantId: base.tenantId }, base.intentId);
  assert.ok(facts);
  const view = toPayoutReconciliation(facts);
  assert.equal(view.payoutId, chargeId);
  // A linha de R$ 0,00 existe no plano, mas não vira parte a creditar nem retido que impeça fechar.
  assert.deepEqual(view.credits, { parts: 1, settledParts: 0, amount: "100.00", creditedAmount: "0.00", retainedAmount: "0.00" });
});

test("T-D15SOC-SALDO-db: percentual congelado valida repasse, residual e retencoes no commit", async () => {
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
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", profile_id: profile.id, yard_percentage: "80",
      status: "ACTIVE", version: 1, effective_from: effectiveFrom, reason: "Perfil de teste",
      confirmed_by: base.actorId, confirmed_at: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
    },
  });
  await admin.payoutRecipient.updateMany({
    where: { tenant_id: base.tenantId, id: { in: partners.slice(1).map(({ recipient }) => recipient.id) } },
    data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
  });

  const snapshot = {
    rule: { kind: "PROFILE" as const, id: rule.id, version: rule.version, profileId: profile.id, profileVersion: profile.version, yardPercentage: "80" },
    profileShares: partners.map(({ recipient, percentage }, index) => ({
      recipientId: recipient.id, percentage, entrySeq: BigInt(index + 1), enteredProfileAt: effectiveFrom,
      recipient: index === 0
        ? { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "acct-YARD" }
        : { status: "PENDING_ACCOUNT", accountConfirmed: false },
    })),
  } satisfies Partial<PayoutCalculationInput>;
  await assert.rejects(inTenant(base.tenantId, reserve(base, { ...snapshot, rule: { ...snapshot.rule, yardPercentage: "100" } })),
    /payout_charge_base_unbalanced/);
  assert.deepEqual(await readBook(base), { charges: [], allocations: [], holds: [], outbox: 0 });
  const chargeId = await inTenant(base.tenantId, reserve(base, snapshot));
  const book = await readBook(base);
  assert.deepEqual(book.charges.map(({ id, profile_id, rule_snapshot }) => [id, profile_id, (rule_snapshot as Prisma.JsonObject).yardPercentage]),
    [[chargeId, profile.id, 80]]);
  assert.equal(book.allocations.find(({ kind }) => kind === "RESIDUAL")?.amount.toFixed(2), "25.60");
  assert.deepEqual(book.allocations.filter(({ kind }) => kind === "RULE").map((part) => [
    part.recipient_id, part.profile_id, part.profile_version, part.amount.toFixed(2),
  ]), [[partners[0]?.recipient.id, profile.id, 3, "37.20"]]);
  assert.deepEqual(book.holds.map((hold) => [hold.due_recipient_id, hold.amount.toFixed(2), hold.reason]), [
    [partners[1]?.recipient.id, "22.32", "PENDING_ACCOUNT"],
    [partners[2]?.recipient.id, "14.88", "PENDING_ACCOUNT"],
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
  return admin.platformPayoutShareRate.create({
    data: {
      tenant_id: base.tenantId, version: 1, rate_percent: percentage, status: "ACTIVE",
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
