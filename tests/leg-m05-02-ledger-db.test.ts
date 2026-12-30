import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { Prisma } from "@prisma/client";
import { Client } from "pg";
import { createPrismaClient, withUtcSessionTimezone } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-store.prisma.js";
import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { resolveEffectivePayoutRule } from "../src/modules/payouts/payout-allocation.service.js";
import type { PayoutRule } from "../src/modules/payouts/payout.types.js";
import type { PayoutCalculationInput, PayoutPlan } from "../src/modules/payouts/payout-allocation.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const organizationAccount = "fixture-organization";
const effectiveFrom = new Date("2025-01-01T00:00:00Z");
const ruleBusinessAt = new Date("2026-06-01T00:00:00Z");
let role: EphemeralRole | undefined;
let roleConnectionString: string;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, (url) => {
    roleConnectionString = url;
    return createPrismaClient(url);
  });
  const privileges = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(privileges, [{ rolsuper: false, rolbypassrls: false }]);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

function asTenant<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  assert.ok(role);
  return withTenantRls(role.client, tenantId, work);
}

async function seedOrganization() {
  const slug = `payout-ledger-${randomUUID()}`;
  return admin.tenant.create({ data: { name: slug, slug } });
}

type SeedOptions = {
  amount?: string;
  invoice?: string;
  municipal?: string;
  yardActive?: boolean;
  intentStatus?: string;
  paidAmount?: string;
};

async function seedBase(options: SeedOptions = {}) {
  const { id: tenantId } = await seedOrganization();
  const { id: actorId } = await admin.user.create({
    data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` },
  });
  const { id: yardId } = await admin.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio do teste", address: "Rua 1", active: options.yardActive ?? true },
  });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" },
  });
  const createProcess = (plate = "ABC1D23") => admin.impoundProcess.create({
    data: {
      tenant_id: tenantId, profile_id: jurisdictionId, yard_id: yardId, origin_authority: "Autoridade",
      vehicle_plate: plate, status: "ACTIVE_CUSTODY", entered_at: effectiveFrom,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    },
  });
  const process = await createProcess();
  const connection = await admin.providerConnection.create({ data: {
    tenant_id: tenantId, provider: "asaas", kind: "payment", environment: "sandbox",
    label: "Asaas teste", status: "active", created_by: actorId,
  } });
  const createIntent = (processId: string) => admin.impoundPaymentIntent.create({
    data: {
      tenant_id: tenantId, process_id: processId, amount: options.amount ?? "100.00", methods: ["pix"],
      status: options.intentStatus ?? "pending", paid_amount: options.paidAmount ?? "0.00",
      refunded_amount: options.paidAmount ?? "0.00", created_at: ruleBusinessAt,
      payer_name: "Pagador sintético", payer_document: "00000000000", provider: "asaas",
      payment_connection_id: connection.id, expires_at: new Date("2030-01-01T00:00:00Z"), settled_charge_ids: [],
    },
  });
  const intent = await createIntent(process.id);
  const tax = await admin.tenantPayoutSetting.create({ data: {
    tenant_id: tenantId, invoice_tax_rate: options.invoice ?? "5", municipal_tax_rate: options.municipal ?? "2",
    valid_from: effectiveFrom,
  } });
  return {
    tenantId, yardId, actorId, chargeId: randomUUID(), intentId: intent.id, processId: process.id,
    createProcess, createIntent, tax,
  };
}

type Base = Awaited<ReturnType<typeof seedBase>>;

function recipientData(base: Base, kind: string, yardId: string | null, displayName = kind) {
  return {
    tenant_id: base.tenantId, yard_id: yardId, kind, display_name: displayName,
    effective_from: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
    ...(kind === "ORGANIZATION" && {
      status: "ACTIVE", payment_account_ref: organizationAccount, account_confirmed_at: effectiveFrom,
    }),
    ...(kind === "PLATFORM" && { status: "ACTIVE" }),
  };
}

type ChargeSnapshot = Partial<Pick<Prisma.PayoutChargeUncheckedCreateInput,
  "profile_id" | "rule_id" | "yard_id" | "process_id" | "yard_active" | "rule_business_at" |
  "gateway_fee_amount" | "distributable_base_amount" | "service_due_amount" | "gross_amount" |
  "tax_invoice_amount" | "tax_municipal_amount" | "platform_margin_amount"
>>;

function chargeData(base: Base, snapshot: ChargeSnapshot): Prisma.PayoutChargeUncheckedCreateInput {
  return {
    id: base.chargeId, tenant_id: base.tenantId, intent_id: base.intentId, process_id: base.processId,
    yard_id: base.yardId, service_due_amount: 100, platform_margin_amount: 0, gross_amount: 100,
    gateway_fee_amount: 0, tax_invoice_amount: 5, tax_municipal_amount: 2,
    distributable_base_amount: 93, yard_active: true, rule_business_at: ruleBusinessAt,
    ...snapshot,
  };
}

function createCharge(tx: Prisma.TransactionClient, base: Base, snapshot: ChargeSnapshot = {}) {
  return tx.payoutCharge.create({ data: chargeData(base, snapshot) });
}

function holdData(base: Base, recipientId: string | null, reason: string, amount: number) {
  return { ...partKey(base), due_recipient_id: recipientId, reason, amount, remaining_amount: amount };
}

async function asTenantPg<T>(tenantId: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: withUtcSessionTimezone(roleConnectionString) });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } finally {
    // Closing the session also rolls back a transaction if a query failed.
    await client.end();
  }
}

function insertChargePg(client: Client, base: Base, snapshot: ChargeSnapshot, status = "CALCULATED") {
  const data = chargeData(base, snapshot);
  return client.query(
    `INSERT INTO payout_charges
       (id, tenant_id, intent_id, process_id, yard_id, service_due_amount, platform_margin_amount,
        gross_amount, gateway_fee_amount, tax_invoice_amount, tax_municipal_amount,
         distributable_base_amount, yard_active, rule_business_at, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [data.id, data.tenant_id, data.intent_id, data.process_id, data.yard_id, data.service_due_amount,
      data.platform_margin_amount, data.gross_amount, data.gateway_fee_amount, data.tax_invoice_amount,
      data.tax_municipal_amount, data.distributable_base_amount, data.yard_active, data.rule_business_at, status],
  );
}

function partKey(base: Base) {
  return { tenant_id: base.tenantId, charge_id: base.chargeId, intent_id: base.intentId, process_id: base.processId };
}

function residual(base: Base, recipientId: string, amount = 100) {
  return { ...partKey(base), kind: "RESIDUAL", recipient_id: recipientId, payment_account_ref: organizationAccount, amount };
}

async function seedProfile(base: Base, eligiblePartners = 1) {
  return admin.$transaction(async (tx) => {
    const shares = [];
    for (const [index, percentage] of [50, 30, 20].entries()) {
      const recipient = await tx.payoutRecipient.create({
        data: {
          ...recipientData(base, "YARD", base.yardId, `Sócio ${index + 1}`),
          status: "ACTIVE", payment_account_ref: `fixture-${index}`, account_confirmed_at: effectiveFrom,
        },
      });
      shares.push({ recipient_id: recipient.id, percentage, entry_seq: BigInt(index + 1) });
    }
    const profile = await tx.yardPayoutProfile.create({
      data: {
        tenant_id: base.tenantId, yard_id: base.yardId, receipt_mode: "PLATFORM_ACCOUNT",
        status: "ACTIVE", version: 1, created_by: base.actorId, updated_by: base.actorId,
      },
    });
    await tx.yardPayoutProfileShare.createMany({
      data: shares.map((share) => ({
        ...share, tenant_id: base.tenantId, profile_id: profile.id, entered_profile_at: effectiveFrom,
      })),
    });
    const rule = await tx.payoutRule.create({
      data: {
        tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", profile_id: profile.id, yard_percentage: "100",
        status: "ACTIVE", version: 1, reason: "Fixture do livro", confirmed_at: effectiveFrom,
        confirmed_by: base.actorId, effective_from: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
      },
    });
    await tx.payoutRecipient.updateMany({
      where: { id: { in: shares.slice(eligiblePartners).map((share) => share.recipient_id) } },
      data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
    });
    return { rule, profile, shares };
  });
}

test("T-07 · cabeça que não fecha é aceita no INSERT e recusada no COMMIT", async () => {
  const base = await seedBase();
  const organization = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  let reachedCommit = false;
  await assert.rejects(asTenant(base.tenantId, async (tx) => {
    await createCharge(tx, base);
    await tx.payoutAllocation.create({ data: residual(base, organization.id, 6) });
    await tx.payoutHold.create({ data: holdData(base, null, "NO_RULE", 93) });
    reachedCommit = true;
  }), /payout_charge_unbalanced/);
  assert.equal(reachedCommit, true);
  assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
  assert.equal(await admin.payoutAllocation.count({ where: partKey(base) }), 0);
});

test("T-07 · catálogo guarda a definição integral dos índices de unicidade", async () => {
  const indexes = await admin.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND indexname IN (
      'payout_allocations_tenant_charge_margin_key', 'payout_allocations_tenant_charge_residual_key',
      'payout_allocations_tenant_charge_rule_recipient_key', 'payout_holds_tenant_charge_due_recipient_key'
    ) ORDER BY indexname
  `;
  assert.deepEqual(indexes.map(({ indexdef }) => indexdef.replace(/\s+/g, " ").trim()), [
    "CREATE UNIQUE INDEX payout_allocations_tenant_charge_margin_key ON public.payout_allocations USING btree (tenant_id, charge_id) WHERE (kind = 'PLATFORM_MARGIN'::text)",
    "CREATE UNIQUE INDEX payout_allocations_tenant_charge_residual_key ON public.payout_allocations USING btree (tenant_id, charge_id) WHERE (kind = 'RESIDUAL'::text)",
    "CREATE UNIQUE INDEX payout_allocations_tenant_charge_rule_recipient_key ON public.payout_allocations USING btree (tenant_id, charge_id, recipient_id) WHERE (kind = 'RULE'::text)",
    "CREATE UNIQUE INDEX payout_holds_tenant_charge_due_recipient_key ON public.payout_holds USING btree (tenant_id, charge_id, due_recipient_id)",
  ]);
});

test("T-07 · vigências aceitam fronteira comum e preservam o histórico fiscal", async () => {
  const { id: tenantId } = await seedOrganization();
  const january = new Date("2026-01-01T00:00:00Z");
  const february = new Date("2026-02-01T00:00:00Z");
  const first = await asTenant(tenantId, (tx) => tx.tenantPayoutSetting.create({
    data: { tenant_id: tenantId, invoice_tax_rate: 5, municipal_tax_rate: 2, valid_from: january },
  }));
  await assert.rejects(asTenant(tenantId, (tx) => tx.$executeRaw`
    INSERT INTO tenant_payout_settings (tenant_id, invoice_tax_rate, municipal_tax_rate, valid_from)
    VALUES (${tenantId}::uuid, 5, 2, ${february}::timestamptz)
  `), /tenant_payout_settings_no_overlap/);
  await asTenant(tenantId, async (tx) => {
    await tx.tenantPayoutSetting.update({ where: { id: first.id }, data: { valid_to: february } });
    await tx.tenantPayoutSetting.create({
      data: { tenant_id: tenantId, invoice_tax_rate: 6, municipal_tax_rate: 2, valid_from: february },
    });
  });
  await assert.rejects(asTenant(tenantId, (tx) =>
    tx.tenantPayoutSetting.update({ where: { id: first.id }, data: { invoice_tax_rate: 4 } }),
  ), /payout_tax_setting_history_immutable/);
  assert.equal(await admin.tenantPayoutSetting.count({ where: { tenant_id: tenantId } }), 2);
});

test("T-08 · parte exige dados de regra e recebedor compatíveis com o tipo", async () => {
  const base = await seedBase();
  const yard = await admin.payoutRecipient.create({ data: recipientData(base, "YARD", base.yardId) });
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const platform = await admin.payoutRecipient.create({ data: recipientData(base, "PLATFORM", null) });
  for (const [data, expected] of [
    [{ ...residual(base, yard.id) }, /payout_allocations_tenant_recipient_fkey/],
    [{ ...residual(base, org.id), kind: "PLATFORM_MARGIN" }, /payout_allocations_tenant_recipient_fkey/],
    [{ ...residual(base, platform.id), kind: "RULE" }, /payout_allocations_kind_coherence_check/],
    [{ ...residual(base, org.id), rule_version: 1 }, /payout_allocations_kind_coherence_check/],
    [{ ...residual(base, org.id), profile_version: 1 }, /payout_allocations_profile_coherence_check/],
  ] as const) {
    await assert.rejects(asTenant(base.tenantId, async (tx) => {
      await createCharge(tx, base);
      await tx.payoutAllocation.create({ data });
    }), expected);
  }
});

test("T-09 · papel de aplicação lê zero linhas de outra organização e tem escrita recusada", async () => {
  const base = await seedBase();
  const other = await seedOrganization();
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const platform = await admin.payoutRecipient.create({ data: recipientData(base, "PLATFORM", null) });
  await asTenant(base.tenantId, async (tx) => {
    await createCharge(tx, base);
    await tx.payoutAllocation.create({ data: residual(base, org.id, 7) });
    await tx.payoutHold.create({
      data: { ...partKey(base), due_recipient_id: null, reason: "NO_RULE", amount: 93, remaining_amount: 93 },
    });
  });
  const counts = (tenantId: string) => asTenant(tenantId, async (tx) => [
    await tx.payoutCharge.count({ where: { id: base.chargeId } }),
    await tx.payoutAllocation.count({ where: partKey(base) }),
    await tx.payoutHold.count({ where: partKey(base) }),
  ]);
  assert.deepEqual(await counts(base.tenantId), [1, 1, 1]);
  assert.deepEqual(await counts(other.id), [0, 0, 0]);

  await assert.rejects(asTenant(other.id, (tx) => tx.$executeRaw`
    INSERT INTO payout_allocations (tenant_id, charge_id, intent_id, process_id, kind, recipient_id, amount)
    VALUES (${base.tenantId}::uuid, ${base.chargeId}::uuid, ${base.intentId}::uuid, ${base.processId}::uuid,
      'PLATFORM_MARGIN', ${platform.id}::uuid, 0)
  `), /row-level security policy.*payout_allocations/);
  assert.deepEqual(await counts(base.tenantId), [1, 1, 1]);
});

test("T-18 · pátio obrigatório só em YARD e os leitores do pátio só retornam YARD", async () => {
  const base = await seedBase();
  const yard = await admin.payoutRecipient.create({ data: {
    ...recipientData(base, "YARD", base.yardId), effective_from: null,
  } });
  const org = await admin.payoutRecipient.create({ data: {
    ...recipientData(base, "ORGANIZATION", null, "Destino externo"), effective_from: null,
  } });
  const platform = await admin.payoutRecipient.create({ data: {
    ...recipientData(base, "PLATFORM", null, "Destino externo"), effective_from: null,
  } });
  assert.deepEqual([yard.yard_id, org.yard_id, platform.yard_id], [base.yardId, null, null]);
  const repository = new RlsPrismaPayoutRepository(admin);
  assert.deepEqual((await repository.listRecipientsMissingVigency(base.tenantId)).map((row) => row.id), [yard.id]);
  assert.deepEqual((await repository.listRecipientsForYard(base.tenantId, base.yardId)).map((row) => row.id), [yard.id]);
  assert.deepEqual(await repository.listDuplicateRecipients(base.tenantId), []);
  assert.equal(await repository.findRecipient(base.tenantId, org.id), undefined);

  for (const [id, yardId] of [[yard.id, null], [org.id, base.yardId], [platform.id, base.yardId]] as const) {
    await assert.rejects(asTenant(base.tenantId, (tx) => tx.payoutRecipient.update({
      where: { id }, data: { yard_id: yardId },
    })), /payout_recipients_kind_yard_check/);
  }
});

test("T-23-db · FK composta rejeita intenção de outro processo da mesma organização", async () => {
  const base = await seedBase();
  const anotherProcess = await base.createProcess("ABC1D24");
  await base.createIntent(anotherProcess.id);

  const constraints = await admin.$queryRaw<Array<{ name: string; definition: string }>>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE (conrelid = 'public.impound_payment_intents'::regclass AND conname = 'impound_payment_intents_tenant_id_process_key')
       OR (conrelid = 'public.payout_charges'::regclass AND conname = 'payout_charges_intent_process_fkey')
    ORDER BY conname
  `;
  assert.deepEqual(constraints.map(({ name, definition }) => ({ name, definition: definition.replace(/\s+/g, " ").trim() })), [
    {
      name: "impound_payment_intents_tenant_id_process_key",
      definition: "UNIQUE (tenant_id, id, process_id)",
    },
    {
      name: "payout_charges_intent_process_fkey",
      definition: "FOREIGN KEY (tenant_id, intent_id, process_id) REFERENCES impound_payment_intents(tenant_id, id, process_id) ON DELETE RESTRICT",
    },
  ]);
  await assert.rejects(asTenantPg(base.tenantId, (client) =>
    insertChargePg(client, base, { process_id: anotherProcess.id }),
  ), { code: "23514", message: "payout_charge_fact_incoherent", detail: "process_id" });
  assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
});

test("T-33-db · uma RULE e duas reservas distintas fecham no COMMIT, sem duplicata nem destino em comum", async () => {
  const base = await seedBase();
  const { rule, profile, shares: [partnerA, partnerB, partnerC] } = await seedProfile(base);
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const rulePart = (recipientId: string, amount: number, rate: number, paymentAccountRef = "fixture-0") => ({
    ...partKey(base), kind: "RULE", recipient_id: recipientId, amount, rate, rule_id: rule.id,
    rule_version: rule.version, profile_id: profile.id, profile_version: profile.version,
    payment_account_ref: paymentAccountRef,
  });
  const hold = (recipientId: string, amount: string) => ({
    ...partKey(base), due_recipient_id: recipientId, reason: "PENDING_ACCOUNT", amount, remaining_amount: amount,
  });
  await asTenant(base.tenantId, async (tx) => {
    await createCharge(tx, base, { profile_id: profile.id, rule_id: rule.id });
    await tx.payoutAllocation.createMany({ data: [rulePart(partnerA.recipient_id, 46.5, 50), residual(base, org.id, 7)] });
    await tx.payoutHold.createMany({ data: [hold(partnerB.recipient_id, "27.90"), hold(partnerC.recipient_id, "18.60")] });
  });
  const counts = () => asTenant(base.tenantId, async (tx) => [
    await tx.payoutAllocation.count({ where: { ...partKey(base), kind: "RULE" } }),
    await tx.payoutHold.count({ where: partKey(base) }),
  ]);
  assert.deepEqual(await counts(), [1, 2]);
  await assert.rejects(asTenant(base.tenantId, (tx) =>
    tx.payoutAllocation.create({ data: { ...rulePart(partnerC.recipient_id, 0, 20), profile_version: null } }),
  ), /payout_allocations_profile_coherence_check/);
  await assert.rejects(asTenant(base.tenantId, (tx) => tx.payoutHold.updateMany({
    where: { ...partKey(base), due_recipient_id: partnerB.recipient_id }, data: { remaining_amount: 1 },
  })), /payout_charge_unbalanced/, "reduzir a retenção sem a parte do estorno não fecha a cobrança");
  await assert.rejects(asTenant(base.tenantId, (tx) => tx.$executeRaw`
    INSERT INTO payout_holds (tenant_id, charge_id, intent_id, process_id, due_recipient_id, reason, amount, remaining_amount)
    VALUES (${base.tenantId}::uuid, ${base.chargeId}::uuid, ${base.intentId}::uuid, ${base.processId}::uuid,
      ${partnerB.recipient_id}::uuid, 'PENDING_ACCOUNT', 1, 1)
  `), /payout_holds_tenant_charge_due_recipient_key/);

  // A zero part leaves the sum intact, exercising only the destination invariant.
  await assert.rejects(asTenant(base.tenantId, (tx) =>
    tx.payoutAllocation.create({ data: rulePart(partnerB.recipient_id, 0, 30, "fixture-1") }),
  ), /payout_rule_hold_incoherent/);
  assert.deepEqual(await counts(), [1, 2]);
});

test("G1 · COMMIT recusa R$ 10 desviados dos sócios com o total global intacto", async () => {
  const base = await seedBase();
  const { rule, profile, shares: [partnerA, partnerB, partnerC] } = await seedProfile(base);
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });

  for (const split of [
    { ruleAmount: 36.5, managerAmount: 17, holds: [27.9, 18.6] },
    { ruleAmount: 36.5, managerAmount: 7, holds: [37.9, 18.6] },
    { ruleAmount: 46.5, managerAmount: 7, holds: [17.9, 28.6] },
  ]) {
    let reachedCommit = false;
    await assert.rejects(asTenant(base.tenantId, async (tx) => {
      await createCharge(tx, base, { profile_id: profile.id, rule_id: rule.id });
      await tx.payoutAllocation.createMany({ data: [
        residual(base, org.id, split.managerAmount),
        { ...partKey(base), kind: "RULE", recipient_id: partnerA.recipient_id, amount: split.ruleAmount,
          rate: 50, rule_id: rule.id, rule_version: rule.version, profile_id: profile.id, profile_version: profile.version,
          payment_account_ref: "fixture-0" },
      ] });
      await tx.payoutHold.createMany({ data: [partnerB, partnerC].map(({ recipient_id }, index) => ({
        ...partKey(base), due_recipient_id: recipient_id, reason: "PENDING_ACCOUNT",
        amount: split.holds[index]!, remaining_amount: split.holds[index]!,
      })) });
      reachedCommit = true;
    }), /payout_charge_(base|beneficiary)_unbalanced/);
    assert.equal(reachedCommit, true);
    assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
  }
});

test("G1 · perfil com todos os valores em reserva confere cada sócio até o centavo", async () => {
  const base = await seedBase({ yardActive: false });
  const { profile, rule, shares } = await seedProfile(base, 0);
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const other = await admin.payoutRecipient.create({ data: recipientData(base, "YARD", base.yardId, "Outro") });
  const reserveAll = (amounts: readonly [string, string, string], firstRecipientId = shares[0]!.recipient_id) => asTenant(base.tenantId, async (tx) => {
    await createCharge(tx, base, { profile_id: profile.id, rule_id: rule.id, yard_active: false });
    await tx.payoutAllocation.create({ data: residual(base, org.id, 7) });
    await tx.payoutHold.createMany({ data: shares.map(({ recipient_id }, index) => ({
      ...partKey(base), due_recipient_id: index === 0 ? firstRecipientId : recipient_id, reason: "YARD_INACTIVE",
      amount: amounts[index]!, remaining_amount: amounts[index]!,
    })) });
  });

  await assert.rejects(reserveAll(["46.49", "27.91", "18.60"]), /payout_charge_beneficiary_unbalanced/);
  await assert.rejects(reserveAll(["46.50", "27.90", "18.60"], other.id), /payout_charge_beneficiary_unbalanced/);
  await reserveAll(["46.50", "27.90", "18.60"]);
  assert.equal(await admin.payoutHold.count({ where: partKey(base) }), 3);
});

async function expectCommitRejection(
  base: Base,
  write: (tx: Prisma.TransactionClient) => Promise<void>,
  expectedError = /payout_charge_beneficiary_unbalanced/,
) {
  let reachedCommit = false;
  await assert.rejects(asTenant(base.tenantId, async (tx) => {
    await write(tx);
    reachedCommit = true;
  }), expectedError);
  assert.equal(reachedCommit, true);
  assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
}

async function seedEligibleRecipient(base: Base, name: string) {
  return admin.payoutRecipient.create({ data: {
    ...recipientData(base, "YARD", base.yardId, name),
    status: "ACTIVE", payment_account_ref: accountRef, account_confirmed_at: effectiveFrom,
  } });
}

for (const yardActive of [true, false]) {
  test(`T-E5 · sem regra, reserva integral sem destinatário com pátio ${yardActive ? "ativo" : "inativo"}`, async () => {
    const base = await seedBase({ yardActive });
    const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
    const first = await seedEligibleRecipient(base, "Primeiro recebedor");
    const second = await seedEligibleRecipient(base, "Segundo recebedor");
    const reason = yardActive ? "NO_RULE" : "YARD_INACTIVE";
    const reserve = (recipientId: string | null, amount = 93) => async (tx: Prisma.TransactionClient) => {
      await createCharge(tx, base, { yard_active: yardActive });
      await tx.payoutAllocation.create({ data: residual(base, org.id, 7) });
      await tx.payoutHold.create({ data: holdData(base, recipientId, reason, amount) });
    };
    for (const recipient of [first, second]) {
      await expectCommitRejection(base, reserve(recipient.id));
    }
    // The designation check must run first, even when the total also differs (ME7).
    await expectCommitRejection(base, reserve(first.id, 92));

    await assert.rejects(asTenant(base.tenantId, async (tx) => {
      await createCharge(tx, base, { yard_active: yardActive });
      await tx.payoutAllocation.create({ data: residual(base, org.id, 7) });
      await tx.$executeRaw`
        INSERT INTO payout_holds (tenant_id, charge_id, intent_id, process_id, reason, amount, remaining_amount)
        VALUES
          (${base.tenantId}::uuid, ${base.chargeId}::uuid, ${base.intentId}::uuid, ${base.processId}::uuid, ${reason}, 40, 40),
          (${base.tenantId}::uuid, ${base.chargeId}::uuid, ${base.intentId}::uuid, ${base.processId}::uuid, ${reason}, 53, 53)
      `;
    }), /payout_holds_tenant_charge_undesignated_key/);

    await asTenant(base.tenantId, reserve(null));
    const holds = await admin.payoutHold.findMany({ where: partKey(base) });
    assert.deepEqual(holds.map((hold) => [
      hold.due_recipient_id, hold.reason, hold.amount.toNumber(), hold.remaining_amount.toNumber(),
    ]), [[null, reason, 93, 93]]);
  });
}

test("T-E5 · perfil com regra exige recebedor em toda reserva", async () => {
  const base = await seedBase();
  const { profile, rule, shares } = await seedProfile(base, 0);
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const reserve = (firstRecipientId: string | null, firstAmount = 46.5) => async (tx: Prisma.TransactionClient) => {
    await createCharge(tx, base, { profile_id: profile.id, rule_id: rule.id });
    await tx.payoutAllocation.create({ data: residual(base, org.id, 7) });
    const amounts = [firstAmount, 27.9, 18.6];
    await tx.payoutHold.createMany({ data: shares.map((share, index) => holdData(
      base, index === 0 ? firstRecipientId : share.recipient_id, "PENDING_ACCOUNT", amounts[index]!,
    )) });
  };
  await expectCommitRejection(base, reserve(null));
  // A second invalid total distinguishes the explicit guard from the later per-share balance check (ME6).
  await expectCommitRejection(base, reserve(null, 46.49));
  await asTenant(base.tenantId, reserve(shares[0]!.recipient_id));
  const holds = await admin.payoutHold.findMany({ where: partKey(base) });
  assert.deepEqual(holds.map(({ due_recipient_id }) => due_recipient_id).sort(),
    shares.map(({ recipient_id }) => recipient_id).sort());
});

for (const path of ["RULE", "PENDING_ACCOUNT", "YARD_INACTIVE"] as const) {
  test(`G1 · regra direta mantém o recebedor da regra em ${path}`, async () => {
    const base = await seedBase({ yardActive: path !== "YARD_INACTIVE" });
    const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
    const due = await admin.payoutRecipient.create({ data: {
      ...recipientData(base, "YARD", base.yardId, "Beneficiário"),
      status: "ACTIVE", payment_account_ref: "fixture-direto", account_confirmed_at: effectiveFrom,
    } });
    const other = await admin.payoutRecipient.create({ data: recipientData(base, "YARD", base.yardId, "Outro") });
    const rule = await admin.payoutRule.create({ data: {
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", recipient_id: due.id, percentage: 80,
      status: "ACTIVE", version: 1, reason: "Fixture da regra direta", confirmed_at: effectiveFrom,
      confirmed_by: base.actorId, effective_from: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
    } });
    if (path === "PENDING_ACCOUNT") {
      await admin.payoutRecipient.update({ where: { id: due.id }, data: {
        status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null,
      } });
    }
    const write = (recipientId: string) => async (tx: Prisma.TransactionClient) => {
      await createCharge(tx, base, { rule_id: rule.id, yard_active: path !== "YARD_INACTIVE" });
      await tx.payoutAllocation.create({ data: residual(base, org.id, path === "RULE" ? 25.60 : 7) });
      if (path === "RULE") {
        await tx.payoutAllocation.create({ data: {
          ...partKey(base), kind: "RULE", recipient_id: recipientId, amount: 74.40, rate: 80,
          rule_id: rule.id, rule_version: rule.version, payment_account_ref: "fixture-direto",
        } });
      } else {
        await tx.payoutHold.create({ data: {
          ...partKey(base), due_recipient_id: recipientId, reason: path, amount: 93, remaining_amount: 93,
        } });
      }
    };
    await expectCommitRejection(base, write(other.id));
    await asTenant(base.tenantId, write(due.id));
  });
}

test("G1 · perfil misto valida os destinos no COMMIT e o saldo de cada sócio", async () => {
  const base = await seedBase();
  const { profile, rule, shares: [partnerA, partnerB, partnerC] } = await seedProfile(base);
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const other = await admin.payoutRecipient.create({ data: recipientData(base, "YARD", base.yardId, "Outro") });
  const write = (
    ruleRecipientId: string,
    heldRecipientId: string,
    holdAmounts: readonly [number, number] = [27.90, 18.60],
  ) => async (tx: Prisma.TransactionClient) => {
    await createCharge(tx, base, { profile_id: profile.id, rule_id: rule.id });
    await tx.payoutAllocation.createMany({ data: [
      residual(base, org.id, 7),
      { ...partKey(base), kind: "RULE", recipient_id: ruleRecipientId, amount: 46.50, rate: 50,
        rule_id: rule.id, rule_version: rule.version, profile_id: profile.id, profile_version: profile.version,
        payment_account_ref: "fixture-0" },
    ] });
    const heldRecipients = [heldRecipientId, partnerC.recipient_id] as const;
    await tx.payoutHold.createMany({ data: heldRecipients.map((recipientId, index) => ({
      ...partKey(base), due_recipient_id: recipientId, reason: "PENDING_ACCOUNT",
      amount: holdAmounts[index]!, remaining_amount: holdAmounts[index]!,
    })) });
  };
  await expectCommitRejection(base, write(other.id, partnerB.recipient_id));
  await expectCommitRejection(base, write(partnerA.recipient_id, other.id), /payout_rule_hold_incoherent/);
  await expectCommitRejection(base, write(partnerA.recipient_id, partnerB.recipient_id, [27.89, 18.61]));
  await asTenant(base.tenantId, write(partnerA.recipient_id, partnerB.recipient_id));
});

test("T-E8 · base zero por imposto de 100% fecha sem gravar reserva de zero", async () => {
  const base = await seedBase({ invoice: "100", municipal: "0" });
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const plan = calculatePayoutPlan({
    rule: null, yardActive: true, profileShares: [],
    serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "100", municipalRate: "0", platformMarginRate: "0",
  });
  assert.deepEqual(plan.holds.map(({ reason, amountCents }) => [reason, amountCents]), [["NO_RULE", 0n]]);
  await asTenant(base.tenantId, (tx) => writeMotorPlan(tx, base, org.id, {}, plan));
  assert.equal(await admin.payoutHold.count({ where: partKey(base) }), 0);
  await assert.rejects(asTenant(base.tenantId, (tx) => tx.payoutHold.create({
    data: holdData(base, null, "NO_RULE", 0),
  })), /payout_holds_amount_check/);
});

const accountRef = "fixture-motor-direta";
const centavos = (amount: bigint) => Number(amount) / 100;

function createMotorCharge(tx: Prisma.TransactionClient, base: Base, snapshot: ChargeSnapshot, plan: PayoutPlan) {
  return createCharge(tx, base, {
    ...snapshot,
    service_due_amount: centavos(plan.serviceDueCents),
    platform_margin_amount: centavos(plan.platformMarginCents),
    gross_amount: centavos(plan.grossCents),
    gateway_fee_amount: centavos(plan.gatewayFeeCents),
    tax_invoice_amount: centavos(plan.invoiceTaxCents),
    tax_municipal_amount: centavos(plan.municipalTaxCents),
    distributable_base_amount: centavos(plan.distributableBaseCents),
  });
}

async function writeMotorPlan(
  tx: Prisma.TransactionClient,
  base: Base,
  organizationId: string,
  snapshot: ChargeSnapshot,
  plan: PayoutPlan,
  platformId?: string,
) {
  await createMotorCharge(tx, base, snapshot, plan);
  await tx.payoutAllocation.createMany({ data: plan.allocations.map((part) => {
    const recipientId = part.kind === "PLATFORM_MARGIN" ? platformId : part.recipientId ?? organizationId;
    assert.ok(recipientId, `Recebedor da parte ${part.kind}`);
    return {
      ...partKey(base), kind: part.kind, recipient_id: recipientId,
      payment_account_ref: part.paymentAccountRef ?? (part.kind === "RESIDUAL" ? organizationAccount : null),
      amount: centavos(part.amountCents),
      rate: part.rate, rule_id: part.ruleId, rule_version: part.ruleVersion,
      profile_id: part.profileId, profile_version: part.profileVersion,
    };
  }) });
  const positiveHolds = plan.holds.filter((hold) => hold.amountCents > 0n);
  if (positiveHolds.length > 0) {
    await tx.payoutHold.createMany({ data: positiveHolds.map((hold) => ({
      ...partKey(base), due_recipient_id: hold.dueRecipientId, reason: hold.reason,
      amount: centavos(hold.amountCents), remaining_amount: centavos(hold.remainingCents),
    })) });
  }
}

async function assertStoredMotorPlan(
  base: Base, organizationId: string, plan: PayoutPlan, basis?: string, platformId?: string,
) {
  const [parts, holds] = await asTenant(base.tenantId, async (tx) => [
    await tx.payoutAllocation.findMany({ where: partKey(base) }),
    await tx.payoutHold.findMany({ where: partKey(base) }),
  ] as const);
  assert.deepEqual(
    parts.map((row) => [row.kind, row.recipient_id, row.amount.toNumber(), row.payment_account_ref]).sort(),
    plan.allocations.map((part) => [
      part.kind, part.kind === "PLATFORM_MARGIN" ? platformId : part.recipientId ?? organizationId,
      centavos(part.amountCents), part.paymentAccountRef ?? (part.kind === "RESIDUAL" ? organizationAccount : null),
    ]).sort(),
  );
  assert.deepEqual(
    holds.map((row) => [row.due_recipient_id, row.reason, row.amount.toNumber(), row.remaining_amount.toNumber()]).sort(),
    plan.holds.filter(({ amountCents }) => amountCents > 0n).map((hold) => [
      hold.dueRecipientId, hold.reason, centavos(hold.amountCents), centavos(hold.remainingCents),
    ]).sort(),
  );
  if (basis) {
    assert.deepEqual(parts.map(({ basis_reason }) => basis_reason), plan.allocations.map(() => basis));
    assert.deepEqual(holds.map(({ basis_reason }) => basis_reason), plan.holds.map(() => basis));
  }
}

function seedMargin(base: Base, percentage: string, approved = true) {
  return admin.platformPayoutShareRate.create({ data: {
    tenant_id: base.tenantId, version: approved ? 1 : 2, rate_percent: percentage,
    status: approved ? "ACTIVE" : "DRAFT",
    effective_from: approved ? effectiveFrom : null, reason: "Margem do teste",
    contract_approved_at: approved ? effectiveFrom : null, contract_approved_by: approved ? base.actorId : null,
    created_by: base.actorId, updated_by: base.actorId,
  } });
}

type SourceFactCase = {
  field: keyof ChargeSnapshot;
  yardActive?: boolean;
  prepare: (base: Base) => Promise<ChargeSnapshot>;
};

const sourceFactCases: SourceFactCase[] = [
  { field: "process_id", prepare: async (base) => ({ process_id: (await base.createProcess("ABC1D24")).id }) },
  { field: "yard_id", prepare: async (base) => ({
    yard_id: (await admin.yard.create({ data: { tenant_id: base.tenantId, branch_id: await insertFilialSql(admin, base.tenantId), name: "Outro pátio", address: "Rua 2" } })).id,
  }) },
  { field: "service_due_amount", prepare: async () => ({ service_due_amount: 101 }) },
  { field: "rule_business_at", prepare: async () => ({ rule_business_at: new Date(ruleBusinessAt.getTime() + 1) }) },
  { field: "yard_active", yardActive: false, prepare: async () => ({ yard_active: true }) },
  { field: "yard_active", yardActive: true, prepare: async () => ({ yard_active: false }) },
  { field: "tax_invoice_amount", prepare: async () => ({ tax_invoice_amount: 6 }) },
  { field: "tax_municipal_amount", prepare: async (base) => {
    await admin.yardPayoutTaxSetting.create({ data: {
      tenant_id: base.tenantId, yard_id: base.yardId, municipal_tax_rate: 3, valid_from: ruleBusinessAt,
    } });
    return { tax_municipal_amount: 2 }; // Tenant rate is 2%, but the yard's inclusive start selects 3%.
  } },
  { field: "platform_margin_amount", prepare: async (base) => {
    await seedMargin(base, "3");
    return { platform_margin_amount: 0 };
  } },
];

for (const { field, yardActive, prepare } of sourceFactCases) {
  const direction = yardActive === undefined ? "" : ` (fonte ${yardActive})`;
  test(`T-E4 · INSERT recusa divergência em ${field}${direction} com DETAIL da coluna`, async () => {
    const base = await seedBase({ yardActive });
    const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
    const changed = await prepare(base);
    const serviceDue = Number(changed.service_due_amount ?? 100);
    const margin = Number(changed.platform_margin_amount ?? 0);
    const invoiceTax = Number(changed.tax_invoice_amount ?? 5);
    const municipalTax = Number(changed.tax_municipal_amount ?? 2);
    const baseAmount = serviceDue - invoiceTax - municipalTax;
    await assert.rejects(asTenantPg(base.tenantId, async (client) => {
      await insertChargePg(client, base, {
        yard_active: yardActive ?? true, ...changed,
        gross_amount: serviceDue + margin, distributable_base_amount: baseAmount,
      });
      // Keep post-INSERT totals valid if the fact comparison is removed.
      await client.query(
        `INSERT INTO payout_allocations (tenant_id, charge_id, intent_id, process_id, kind, recipient_id, amount, payment_account_ref)
         VALUES ($1, $2, $3, $4, 'RESIDUAL', $5, $6, $7)`,
        [base.tenantId, base.chargeId, base.intentId, base.processId, org.id, invoiceTax + municipalTax, organizationAccount],
      );
      await client.query(
        `INSERT INTO payout_holds (tenant_id, charge_id, intent_id, process_id, reason, amount, remaining_amount)
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [base.tenantId, base.chargeId, base.intentId, base.processId,
          (changed.yard_active ?? yardActive ?? true) ? "NO_RULE" : "YARD_INACTIVE", baseAmount],
      );
    }), { code: "23514", message: "payout_charge_fact_incoherent", detail: field });
    assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
  });
}

test("T-E7 · livro conserva os fatos após alteração de pátio, tributos, margem e conta", async () => {
  const base = await seedBase();
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const platform = await admin.payoutRecipient.create({ data: recipientData(base, "PLATFORM", null) });
  const partner = await seedEligibleRecipient(base, "Parceiro");
  const margin = await seedMargin(base, "3");
  const yardTax = await admin.yardPayoutTaxSetting.create({ data: {
    tenant_id: base.tenantId, yard_id: base.yardId, municipal_tax_rate: 4, valid_from: effectiveFrom,
  } });
  const rule = await admin.payoutRule.create({ data: {
    tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", recipient_id: partner.id, percentage: 80,
    status: "ACTIVE", version: 1, reason: "Fixture de histórico", confirmed_at: effectiveFrom,
    confirmed_by: base.actorId, effective_from: effectiveFrom, created_by: base.actorId, updated_by: base.actorId,
  } });
  const plan = calculatePayoutPlan({
    serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "4", platformMarginRate: "3",
    yardActive: true, profileShares: [],
    rule: { kind: "DIRECT", id: rule.id, version: rule.version, recipientId: partner.id, percentage: "80",
      recipient: { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: accountRef } },
  });
  await asTenant(base.tenantId, (tx) => writeMotorPlan(tx, base, org.id, { rule_id: rule.id }, plan, platform.id));
  const readCharge = () => asTenant(base.tenantId, (tx) => tx.payoutCharge.findUniqueOrThrow({
    where: { id: base.chargeId },
    select: {
      yard_active: true, rule_business_at: true, tax_invoice_amount: true, tax_municipal_amount: true,
      platform_margin_amount: true, rule_snapshot: true, rule_accounts: true, status: true,
    },
  }));
  const before = await readCharge();
  await admin.$transaction(async (tx) => {
    await tx.yard.update({ where: { id: base.yardId }, data: { active: false } });
    await tx.tenantPayoutSetting.update({ where: { id: base.tax.id }, data: { valid_to: ruleBusinessAt } });
    await tx.yardPayoutTaxSetting.update({ where: { id: yardTax.id }, data: { valid_to: ruleBusinessAt } });
    await tx.platformPayoutShareRate.update({
      where: { tenant_id_id: { tenant_id: base.tenantId, id: margin.id } },
      data: { status: "ARCHIVED", effective_to: ruleBusinessAt },
    });
    await tx.payoutRecipient.update({ where: { id: partner.id }, data: {
      status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null,
    } });
  });
  await asTenant(base.tenantId, (tx) => tx.payoutCharge.update({
    where: { id: base.chargeId }, data: { status: "SENT" },
  }));
  assert.equal(before.status, "CALCULATED");
  assert.deepEqual(await readCharge(), { ...before, status: "SENT" });
  await assertStoredMotorPlan(base, org.id, plan, undefined, platform.id);
});

test("T-E8 · margem positiva aprovada é arredondada e ignora margem zero sem aprovação", async () => {
  const base = await seedBase();
  const accountRef = "organization-test-account";
  const org = await admin.payoutRecipient.create({
    data: {
      ...recipientData(base, "ORGANIZATION", null), status: "ACTIVE",
      payment_account_ref: accountRef, account_confirmed_at: effectiveFrom,
    },
  });
  const platform = await admin.payoutRecipient.create({
    data: { ...recipientData(base, "PLATFORM", null), status: "ACTIVE" },
  });
  await seedMargin(base, "2.345");
  await seedMargin(base, "0", false);
  const plan = calculatePayoutPlan({
    serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2", platformMarginRate: "2.345",
    yardActive: true, profileShares: [], rule: null,
  });
  assert.equal(plan.platformMarginCents, 235n);
  const snapshot = {
    ...plan,
    allocations: plan.allocations.map((part) => part.kind === "RESIDUAL"
      ? { ...part, paymentAccountRef: accountRef }
      : part),
  };
  await asTenant(base.tenantId, (tx) => writeMotorPlan(tx, base, org.id, {}, snapshot, platform.id));
  await assertStoredMotorPlan(base, org.id, snapshot, undefined, platform.id);
});

for (const [name, options] of [
  ["cancelada", { intentStatus: "cancelled" }],
  ["pendente com valor pago", { paidAmount: "1.00" }],
] as const) {
  test(`T-E9 · INSERT recusa intenção ${name}`, async () => {
    const base = await seedBase(options);
    await assert.rejects(asTenantPg(base.tenantId, (client) => insertChargePg(client, base, {})), {
      code: "23514", message: "payout_intent_not_reservable",
    });
    assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
  });
}

for (const scenario of [
  { kind: "RESIDUAL", status: "PENDING_ACCOUNT", ref: organizationAccount, reason: "payout_residual_destination_ineligible" },
  { kind: "RESIDUAL", status: "ACTIVE", ref: "  ", reason: "payout_residual_destination_ineligible" },
  { kind: "RESIDUAL", status: "ACTIVE", ref: "outra-conta", reason: "payout_residual_destination_ineligible" },
  { kind: "PLATFORM_MARGIN", status: "PENDING_ACCOUNT", ref: null, reason: "payout_platform_destination_ineligible" },
  { kind: "PLATFORM_MARGIN", status: "ACTIVE", ref: "conta-externa", reason: "payout_platform_destination_ineligible" },
] as const) {
  test(`T-G1-DESTINOS-db · recusa ${scenario.kind} ${scenario.status} com referência ${scenario.ref}`, async () => {
    const base = await seedBase();
    const org = await admin.payoutRecipient.create({ data: {
      ...recipientData(base, "ORGANIZATION", null),
      ...(scenario.kind === "RESIDUAL" && {
        status: scenario.status,
        payment_account_ref: scenario.ref === "  " ? scenario.ref : organizationAccount,
      }),
    } });
    const platform = await admin.payoutRecipient.create({ data: {
      ...recipientData(base, "PLATFORM", null),
      status: scenario.kind === "PLATFORM_MARGIN" ? scenario.status : "ACTIVE",
    } });
    await seedMargin(base, "2.345");
    await assert.rejects(asTenantPg(base.tenantId, async (client) => {
      await insertChargePg(client, base, { platform_margin_amount: "2.35", gross_amount: "102.35" });
      await client.query(
        `INSERT INTO payout_allocations (tenant_id, charge_id, intent_id, process_id, kind, recipient_id, amount, payment_account_ref)
         VALUES ($1, $2, $3, $4, 'RESIDUAL', $5, 7, $6), ($1, $2, $3, $4, 'PLATFORM_MARGIN', $7, 2.35, $8)`,
        [base.tenantId, base.chargeId, base.intentId, base.processId, org.id,
          scenario.kind === "RESIDUAL" ? scenario.ref : organizationAccount, platform.id,
          scenario.kind === "PLATFORM_MARGIN" ? scenario.ref : null],
      );
      await client.query(
        `INSERT INTO payout_holds (tenant_id, charge_id, intent_id, process_id, reason, amount, remaining_amount)
         VALUES ($1, $2, $3, $4, 'NO_RULE', 93, 93)`,
        [base.tenantId, base.chargeId, base.intentId, base.processId],
      );
    }), { code: "23514", message: scenario.reason });
    assert.equal(await admin.payoutCharge.count({ where: { tenant_id: base.tenantId, id: base.chargeId } }), 0);
  });
}

async function insertNoRulePartsPg(client: Client, base: Base, managerId: string, status = "CALCULATED") {
  await client.query(
    `INSERT INTO payout_allocations (tenant_id, charge_id, intent_id, process_id, kind, recipient_id, amount, status, payment_account_ref)
     VALUES ($1, $2, $3, $4, 'RESIDUAL', $5, 7, $6, $7)`,
    [base.tenantId, base.chargeId, base.intentId, base.processId, managerId, status, organizationAccount],
  );
  await client.query(
    `INSERT INTO payout_holds (tenant_id, charge_id, intent_id, process_id, reason, amount, remaining_amount)
     VALUES ($1, $2, $3, $4, 'NO_RULE', 93, 93)`,
    [base.tenantId, base.chargeId, base.intentId, base.processId],
  );
}

for (const status of ["SENT", "SETTLED", "CANCELLED", "REVERSED"] as const) {
  for (const table of ["payout_charges", "payout_allocations"] as const) {
    test(`T-08 · INSERT de ${table} recusa estado inicial ${status}`, async () => {
      const base = await seedBase();
      const manager = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
      await assert.rejects(asTenantPg(base.tenantId, async (client) => {
        await insertChargePg(client, base, {}, table === "payout_charges" ? status : "CALCULATED");
        await insertNoRulePartsPg(client, base, manager.id, table === "payout_allocations" ? status : "CALCULATED");
      }), { code: "23514", message: "payout_ledger_initial_state_incoherent", detail: table });
      assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
    });
  }
}

test("T-08 · UPDATE da cabeça e da parte exige a transição CALCULATED para SENT", async () => {
  const base = await seedBase();
  const manager = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  await asTenantPg(base.tenantId, async (client) => {
    await insertChargePg(client, base, {});
    await insertNoRulePartsPg(client, base, manager.id);
  });

  for (const [table, key] of [["payout_charges", "id"], ["payout_allocations", "charge_id"]] as const) {
    const updateStatus = (status: string) => asTenantPg(base.tenantId, (client) => client.query(
      `UPDATE ${table} SET status = $1 WHERE ${key} = $2 RETURNING status`, [status, base.chargeId],
    ));
    const error = { code: "23514", message: "payout_ledger_status_transition_invalid", detail: table };
    await assert.rejects(updateStatus("SETTLED"), error);
    assert.deepEqual((await updateStatus("SENT")).rows, [{ status: "SENT" }]);
    await assert.rejects(updateStatus("SETTLED"), error);
    await assert.rejects(updateStatus("CALCULATED"), error);
    assert.deepEqual((await updateStatus("SENT")).rows, [{ status: "SENT" }]);
  }
});

test("T-E9 · INSERT de parte recusa intenção pendente que já recebeu valor", async () => {
  const base = await seedBase();
  const manager = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  await assert.rejects(asTenantPg(base.tenantId, async (client) => {
    await insertChargePg(client, base, {});
    const payment = await client.query(
      "UPDATE impound_payment_intents SET paid_amount = 1, refunded_amount = 1 WHERE tenant_id = $1 AND id = $2",
      [base.tenantId, base.intentId],
    );
    assert.equal(payment.rowCount, 1);
    await insertNoRulePartsPg(client, base, manager.id);
  }), { code: "23514", message: "payout_intent_not_reservable" });
  assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
});

for (const scenario of [
  { name: "apta", status: "ACTIVE", ref: accountRef, ruleRate: "100", invoice: "5", municipal: "2", due: 10000n, basis: "ELIGIBLE" },
  { name: "inapta", status: "INACTIVE", ref: accountRef, ruleRate: "80", invoice: "5", municipal: "2", due: 10000n, basis: "ACCOUNT_INACTIVE" },
  { name: "sem conta", status: "PENDING_ACCOUNT", ref: null, ruleRate: "80", invoice: "5", municipal: "2", due: 10000n, basis: "MISSING_ACCOUNT" },
  { name: "sem regra", status: "ACTIVE", ref: accountRef, ruleRate: null, invoice: "5", municipal: "2", due: 10000n, basis: "NO_RULE" },
  { name: "regra parcial", status: "ACTIVE", ref: accountRef, ruleRate: "80", invoice: "5", municipal: "2", due: 10000n, basis: "ELIGIBLE" },
  { name: "tributo zero", status: "ACTIVE", ref: accountRef, ruleRate: "0", invoice: "0", municipal: "0", due: 10000n, basis: "ELIGIBLE" },
  { name: "pátio inativo", status: "ACTIVE", ref: accountRef, ruleRate: "80", invoice: "5", municipal: "2", due: 10000n,
    basis: "YARD_INACTIVE", yardActive: false },
  { name: "serviço líquido após ADJUSTMENT", status: "ACTIVE", ref: accountRef, ruleRate: "80", invoice: "5", municipal: "2", due: 9000n, basis: "ELIGIBLE" },
] as const) {
  test(`T-E8 · o livro reproduz o motor com ${scenario.name} e recusa a alternativa`, async () => {
    const yardActive = !("yardActive" in scenario);
    const base = await seedBase({
      amount: centavos(scenario.due).toFixed(2), invoice: scenario.invoice, municipal: scenario.municipal, yardActive,
    });
    const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
    const due = await admin.payoutRecipient.create({ data: {
      ...recipientData(base, "YARD", base.yardId, "Beneficiário"),
      status: "ACTIVE", payment_account_ref: accountRef, account_confirmed_at: effectiveFrom,
    } });
    const rule = scenario.ruleRate === null ? null : await admin.payoutRule.create({ data: {
      tenant_id: base.tenantId, yard_id: base.yardId, scope: "YARD", recipient_id: due.id,
      percentage: scenario.ruleRate, status: "ACTIVE", version: 1, reason: "Fixture do motor",
      confirmed_at: effectiveFrom, confirmed_by: base.actorId, effective_from: effectiveFrom,
      created_by: base.actorId, updated_by: base.actorId,
    } });
    if (scenario.status !== "ACTIVE") {
      await admin.payoutRecipient.update({ where: { id: due.id }, data: {
        status: scenario.status, payment_account_ref: scenario.ref,
        account_confirmed_at: scenario.ref === null ? null : effectiveFrom,
      } });
    }
    const input: PayoutCalculationInput = {
      serviceDueCents: scenario.due, gatewayFeeCents: 0n, platformMarginRate: "0",
      invoiceRate: scenario.invoice, municipalRate: scenario.municipal, yardActive,
      profileShares: [],
      rule: rule && { kind: "DIRECT", id: rule.id, version: rule.version, recipientId: due.id,
        percentage: scenario.ruleRate!, recipient: { status: scenario.status,
          accountConfirmed: scenario.ref !== null, paymentAccountRef: scenario.ref ?? undefined } },
    };
    const plan = calculatePayoutPlan(input);
    const snapshot = { rule_id: rule?.id, yard_active: yardActive };
    const write = (candidate: PayoutPlan) => (tx: Prisma.TransactionClient) => writeMotorPlan(tx, base, org.id, snapshot, candidate);
    const paid = plan.allocations.find(({ kind }) => kind === "RULE");
    if (paid) {
      const withAccount = (paymentAccountRef: string | undefined): PayoutPlan => ({
        ...plan, allocations: plan.allocations.map((part) =>
          part.kind === "RULE" ? { ...part, paymentAccountRef } : part),
      });
      await assert.rejects(asTenant(base.tenantId, write(withAccount(undefined))), /payout_allocations_kind_coherence_check/);
      await expectCommitRejection(base, write(withAccount("outra-conta")), /payout_rule_account_incoherent/);
      const missingRule: PayoutPlan = {
        ...plan, allocations: [{ kind: "RESIDUAL", status: "CALCULATED", amountCents: scenario.due }],
        holds: [],
      };
      await expectCommitRejection(base, write(missingRule), /payout_charge_base_unbalanced|payout_rule_account_incoherent/);
      const heldInstead: PayoutPlan = {
        ...plan,
        allocations: [{ kind: "RESIDUAL", status: "CALCULATED", amountCents: plan.invoiceTaxCents + plan.municipalTaxCents }],
        holds: [{ dueRecipientId: due.id, reason: "PENDING_ACCOUNT", status: "DUE",
          amountCents: plan.distributableBaseCents, remainingCents: plan.distributableBaseCents }],
      };
      await expectCommitRejection(base, write(heldInstead), /payout_charge_base_unbalanced|payout_rule_account_incoherent/);
    } else if (input.rule?.kind === "DIRECT") {
      // Use the motor's payable shape while the authoritative account remains ineligible.
      const fabricated = calculatePayoutPlan({ ...input, yardActive: true, rule: { ...input.rule, recipient: {
        status: "ACTIVE", accountConfirmed: true, paymentAccountRef: accountRef,
      } } });
      await expectCommitRejection(base, write(fabricated),
        yardActive ? /payout_charge_base_unbalanced/ : /inactive_yard_has_rule/);
      await expectCommitRejection(base, write({
        ...plan, holds: [], allocations: [{ kind: "RESIDUAL", status: "CALCULATED", amountCents: scenario.due }],
      }), /payout_charge_base_unbalanced/);
    } else {
      await expectCommitRejection(base, write({
        ...plan, holds: [], allocations: [{ kind: "RESIDUAL", status: "CALCULATED", amountCents: scenario.due }],
      }), /payout_charge_base_unbalanced/);
    }
    if (scenario.due === 9000n) {
      const adjustment = { ...paid!, kind: "ADJUSTMENT" };
      await assert.rejects(asTenant(base.tenantId, async (tx) => {
        await createMotorCharge(tx, base, snapshot, plan);
        await tx.payoutAllocation.create({ data: {
          ...partKey(base), kind: adjustment.kind, recipient_id: due.id, amount: centavos(adjustment.amountCents),
        } });
      }), /payout_allocations_kind_coherence_check/);
    }
    await asTenant(base.tenantId, write(plan));
    await assertStoredMotorPlan(base, org.id, plan, scenario.basis);
  });
}

test("T-E8 · o perfil misto paga só o sócio apto e conserva o motivo de cada reserva", async () => {
  const base = await seedBase();
  const org = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
  const { rule, profile, shares } = await seedProfile(base);
  const input: PayoutCalculationInput = {
    serviceDueCents: 10000n, gatewayFeeCents: 0n, platformMarginRate: "0", invoiceRate: "5",
    municipalRate: "2", yardActive: true,
    rule: { kind: "PROFILE", id: rule.id, version: rule.version, profileId: profile.id, profileVersion: profile.version },
    profileShares: shares.map((share, index) => ({
      recipientId: share.recipient_id, percentage: String(share.percentage),
      enteredProfileAt: effectiveFrom, entrySeq: share.entry_seq,
      recipient: index === 0
        ? { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "fixture-0" }
        : { status: "PENDING_ACCOUNT", accountConfirmed: false },
    })),
  };
  const plan = calculatePayoutPlan(input);
  const snapshot = { rule_id: rule.id, profile_id: profile.id };
  const write = (candidate: PayoutPlan) => (tx: Prisma.TransactionClient) => writeMotorPlan(tx, base, org.id, snapshot, candidate);
  const allEligible = calculatePayoutPlan({
    ...input,
    profileShares: input.profileShares.map((share, index) => ({
      ...share, recipient: { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: `fixture-${index}` },
    })),
  });
  await expectCommitRejection(base, write(allEligible), /payout_rule_account_incoherent/);
  const allHeld = calculatePayoutPlan({
    ...input,
    profileShares: input.profileShares.map((share) => ({
      ...share, recipient: { status: "PENDING_ACCOUNT", accountConfirmed: false },
    })),
  });
  await expectCommitRejection(base, write(allHeld), /payout_hold_account_eligible/);
  await asTenant(base.tenantId, write(plan));
  await assertStoredMotorPlan(base, org.id, plan);

  const stored = await asTenant(base.tenantId, async (tx) => [
    await tx.payoutAllocation.findMany({ where: partKey(base), orderBy: { kind: "asc" } }),
    await tx.payoutHold.findMany({ where: partKey(base) }),
  ] as const);
  assert.deepEqual(stored[0].map(({ kind, basis_reason }) => [kind, basis_reason]),
    [["RESIDUAL", "PROFILE"], ["RULE", "ELIGIBLE"]]);
  assert.deepEqual(stored[1].map(({ basis_reason }) => basis_reason), ["MISSING_ACCOUNT", "MISSING_ACCOUNT"]);
});

const beforeBusinessAt = new Date(ruleBusinessAt.getTime() - 1);
const afterBusinessAt = new Date(ruleBusinessAt.getTime() + 1);

const selectionScenarios: readonly {
  name: string; accepted: boolean; archived?: boolean; start?: Date; end?: Date; otherYard?: boolean;
  scope?: "YARD_ITEM"; competingItem?: boolean;
}[] = [
  { name: "ACTIVE no início inclusivo", accepted: true },
  { name: "ACTIVE um milissegundo antes do fim", end: afterBusinessAt, accepted: true },
  { name: "ARCHIVED dentro da vigência", archived: true, accepted: false },
  { name: "início um milissegundo após a cobrança", start: afterBusinessAt, accepted: false },
  { name: "fim igual ao instante da cobrança", start: beforeBusinessAt, end: ruleBusinessAt, accepted: false },
  { name: "pátio diferente", otherYard: true, accepted: false },
  { name: "YARD_ITEM ativa sem regra do pátio", scope: "YARD_ITEM", accepted: false },
  { name: "YARD_ITEM ativa junto da regra do pátio", competingItem: true, accepted: true },
];
for (const scenario of selectionScenarios) {
  const testId = scenario.scope === "YARD_ITEM" || scenario.competingItem ? "T-E6" : "G1 07:38";
  test(`${testId} · SQL e resolvedor concordam em ${scenario.name}`, async () => {
    const base = await seedBase();
    const manager = await admin.payoutRecipient.create({ data: recipientData(base, "ORGANIZATION", null) });
    const ruleYard = scenario.otherYard ? (await admin.yard.create({ data: {
      tenant_id: base.tenantId, branch_id: await insertFilialSql(admin, base.tenantId), name: "Outro pátio", address: "Rua 2",
    } })).id : base.yardId;
    const partner = await admin.payoutRecipient.create({ data: {
      ...recipientData(base, "YARD", ruleYard, "Parceiro"), status: "ACTIVE",
      payment_account_ref: accountRef, account_confirmed_at: effectiveFrom,
    } });
    const sheet = await admin.yardPriceSheet.create({ data: {
      tenant_id: base.tenantId, yard_id: ruleYard, vehicle_category: "CAR",
    } });
    const item = await admin.yardPriceSheetItem.create({ data: {
      tenant_id: base.tenantId, yard_price_sheet_id: sheet.id, name: "Encargo", pricing_mode: "VALUE", value: 100,
    } });
    const createRule = (scope: "YARD" | "YARD_ITEM", percentage: string) => admin.payoutRule.create({ data: {
      tenant_id: base.tenantId, yard_id: ruleYard, recipient_id: partner.id, scope, percentage,
      yard_price_sheet_id: scope === "YARD_ITEM" ? sheet.id : null,
      price_sheet_item_id: scope === "YARD_ITEM" ? item.id : null,
      status: scenario.archived ? "ARCHIVED" : "ACTIVE", version: 1, reason: "Fixture de seleção",
      confirmed_at: effectiveFrom, confirmed_by: base.actorId, effective_from: scenario.start ?? ruleBusinessAt,
      effective_to: scenario.end, created_by: base.actorId, updated_by: base.actorId,
    } });
    const requested = await createRule(scenario.scope ?? "YARD", "80");
    const rules = scenario.competingItem ? [requested, await createRule("YARD_ITEM", "60")] : [requested];
    const candidates: PayoutRule[] = rules.map((rule) => ({
      id: rule.id, tenantId: rule.tenant_id, yardId: rule.yard_id, scope: rule.scope as PayoutRule["scope"],
      status: rule.status as PayoutRule["status"], version: rule.version, reason: rule.reason,
      recipientId: partner.id, percentage: rule.percentage!.toString(), priceSheetItemId: rule.price_sheet_item_id ?? undefined,
      effectiveFrom: rule.effective_from ?? undefined, effectiveTo: rule.effective_to ?? undefined,
      createdBy: base.actorId, updatedBy: base.actorId, createdAt: rule.created_at, updatedAt: rule.updated_at,
    }));
    const winner = resolveEffectivePayoutRule(candidates, base.yardId, null, ruleBusinessAt);
    assert.equal(winner?.id === requested.id, scenario.accepted);
    const direct = (rule: Pick<PayoutRule, "id" | "version" | "recipientId" | "percentage">) => ({
      kind: "DIRECT" as const, id: rule.id, version: rule.version, recipientId: rule.recipientId!,
      percentage: rule.percentage!, recipient: { status: "ACTIVE" as const, accountConfirmed: true, paymentAccountRef: accountRef },
    });
    const input: PayoutCalculationInput = {
      serviceDueCents: 10000n, gatewayFeeCents: 0n, invoiceRate: "5", municipalRate: "2", platformMarginRate: "0",
      yardActive: true, profileShares: [], rule: winner ? direct(winner) : null,
    };
    if (!scenario.accepted || scenario.competingItem) {
      const rejectedRule = candidates.at(-1)!;
      const invalidPlan = calculatePayoutPlan({ ...input, rule: direct(rejectedRule) });
      await assert.rejects(asTenant(base.tenantId, (tx) => writeMotorPlan(
        tx, base, manager.id, { rule_id: rejectedRule.id }, invalidPlan,
      )), /payout_rule_selection_incoherent/);
      assert.equal(await admin.payoutCharge.count({ where: { id: base.chargeId } }), 0);
    }
    const plan = calculatePayoutPlan(input);
    const snapshot = { rule_id: winner?.id };
    if (scenario.name === "ACTIVE no início inclusivo") {
      const variants = [
        [{ ruleVersion: 2 }, /payout_charge_beneficiary_unbalanced/],
        [{ rate: "79" }, /payout_charge_beneficiary_unbalanced/],
        [{ amountCents: 7439n }, /payout_charge_base_unbalanced/],
      ] as const;
      for (const [variant, error] of variants) {
        const allocations = plan.allocations.map((part) => part.kind === "RULE" ? { ...part, ...variant } :
          "amountCents" in variant ? { ...part, amountCents: part.amountCents + 1n } : part);
        await expectCommitRejection(base, (tx) => writeMotorPlan(tx, base, manager.id, snapshot, { ...plan, allocations }), error);
      }
    }
    await asTenant(base.tenantId, (tx) => writeMotorPlan(tx, base, manager.id, snapshot, plan));
    const stored = await asTenant(base.tenantId, async (tx) => ({
      paid: await tx.payoutAllocation.findMany({ where: { ...partKey(base), kind: "RULE" } }),
      holds: await tx.payoutHold.findMany({ where: partKey(base) }),
      residual: await tx.payoutAllocation.findFirstOrThrow({ where: { ...partKey(base), kind: "RESIDUAL" } }),
    }));
    assert.deepEqual(stored.paid.map(({ amount }) => amount.toNumber()), winner ? [74.4] : []);
    assert.deepEqual(stored.holds.map(({ amount, reason, due_recipient_id }) => [amount.toNumber(), reason, due_recipient_id]),
      winner ? [] : [[93, "NO_RULE", null]]);
    assert.equal(stored.residual.amount.toNumber(), winner ? 25.6 : 7);
    if (scenario.name === "ACTIVE no início inclusivo") {
      await admin.payoutRule.update({ where: { id: requested.id }, data: { status: "ARCHIVED", effective_to: afterBusinessAt } });
      await asTenant(base.tenantId, async (tx) => {
        await tx.payoutCharge.update({ where: { id: base.chargeId }, data: { status: "SENT" } });
        await tx.payoutAllocation.update({ where: { id: stored.paid[0]!.id }, data: { status: "SENT" } });
      });
      await assert.rejects(asTenant(base.tenantId, (tx) => tx.payoutAllocation.update({
        where: { id: stored.paid[0]!.id }, data: { rule_version: 2 },
      })), /payout_ledger_history_immutable/);
    }
  });
}
