import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { releasePayoutHoldTx } from "../src/modules/payouts/payout-hold.service.js";
import { PrismaPayoutHoldRepository } from "../src/modules/payouts/payout-hold-prisma.repository.js";
import { createPayoutRefundTx, splitPayoutRefundProportional } from "../src/modules/payouts/payout-refund.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M05-03 F2 — hold/release/estorno/caixa de saída no PostgreSQL, sob papel NOSUPERUSER
// NOBYPASSRLS. G2: soltar duas vezes não paga duas vezes; soma de solto+estornado ≤ retido.
// G3: estorno por parte idempotente com soma exata. G4: release e linha de outbox na MESMA tx.
// G6: dois releases concorrentes serializados pelo FOR UPDATE.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const start = new Date("2025-01-01T00:00:00Z");
const businessAt = new Date("2026-06-01T00:00:00Z");
let role: EphemeralRole;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, createPrismaClient);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

async function seedOrganization() {
  const slug = `payout-f2-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` } });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start } });
  const organizationAccountRef = "org-account-fixture";
  const { id: organizationId } = await admin.payoutRecipient.create({ data: {
    tenant_id: tenantId, yard_id: null, kind: "ORGANIZATION", display_name: "Organização", effective_from: start,
    payment_account_ref: organizationAccountRef, created_by: actorId, updated_by: actorId,
  } });
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = async (name: string) => (await admin.yard.create({ data: {
    tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo",
  } })).id;
  return { tenantId, jurisdictionId, organizationId, organizationAccountRef, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

async function seedCharge(org: Organization, yardId: string, plate: string) {
  const seeded = await seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt);
  const charge = await admin.payoutCharge.findUniqueOrThrow({ where: { id: seeded.chargeId } });
  const hold = await admin.payoutHold.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.id } });
  return { charge, hold, intentId: charge.intent_id };
}

test("G2/G4 · release grava 1 release + 1 outbox PENDING, zera o hold e replay não paga de novo", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold, intentId } = await seedCharge(org, yardId, "ABC1D23");
  const ruleSnapshot = { version: 1, accounts: { "recipient-fixture": { paymentAccountRef: "fixture", percentage: "100" } } };

  const first = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, ruleSnapshot, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Conta confirmada", occurredAt: start,
  }));
  assert.equal(first.status, "RELEASED");
  assert.equal(first.releasedCents, 9_300n);
  assert.equal(first.remainingCents, 0n);

  const second = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, ruleSnapshot, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Reenvio", occurredAt: start,
  }));
  assert.equal(second.status, "REPLAY");
  assert.equal((second as Extract<typeof second, { status: "REPLAY" }>).releasedCents, 9_300n);

  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_id: hold.id } }), 1);
    const released = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([released.status, released.remaining_amount.toNumber()], ["RELEASED", 0]);
  });
});

test("G6 · dois releases concorrentes serializados pelo FOR UPDATE gravam um único release", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold } = await seedCharge(org, yardId, "XYZ9K99");
  const ruleSnapshot = { version: 1, accounts: { "recipient-fixture": { paymentAccountRef: "fixture", percentage: "100" } } };
  const attempt = () => withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, ruleSnapshot, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Corrida", occurredAt: start,
  }));
  const results = await Promise.allSettled([attempt(), attempt()]);
  assert.equal(results.every((result) => result.status === "fulfilled"), true);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_id: hold.id } }), 1);
  });
});

test("G2/G4 · estorno antes do despacho reduz o hold e bloqueia o release (soma nunca passa do retido)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { charge, hold } = await seedCharge(org, yardId, "PLA7X88");
  const refund = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: charge.id, intentId: charge.intent_id, processId: charge.process_id,
    refundRef: `re-${randomUUID()}`, reason: "Estorno antes do despacho", target: "asaas",
    idempotencyKey: `refund:${hold.id}`, occurredAt: start, parts: [{ kind: "hold", holdId: hold.id, cents: 9_300n }],
  }));
  assert.equal(refund.status, "CREATED");
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const after = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.equal(after.remaining_amount.toNumber(), 0, "estorno antes do despacho zera o retido");
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_type: "refund" } }), 1);
  });
  await assert.rejects(
    withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, ruleSnapshot: { version: 1 }, target: "asaas",
      idempotencyKey: `release:${hold.id}`, reason: "depois do estorno", occurredAt: start,
    })),
    { reason: "hold_not_releasable" },
  );
});

test("G3 · reenvio do estorno com a mesma chave não repete; cabeça idempotente por cobrança", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { charge, hold } = await seedCharge(org, yardId, "QWE4R56");
  const refundRef = `re-${randomUUID()}`;
  const input = {
    tenantId: org.tenantId, chargeId: charge.id, intentId: charge.intent_id, processId: charge.process_id,
    refundRef, reason: "Estorno idempotente", target: "asaas", idempotencyKey: `refund:${hold.id}`, occurredAt: start,
    parts: [{ kind: "hold", holdId: hold.id, cents: 9_300n }] as const,
  };
  const first = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, input));
  const second = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, input));
  assert.deepEqual([first.status, second.status], ["CREATED", "REPLAY"]);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutRefund.count({ where: { tenant_id: org.tenantId, charge_id: charge.id, refund_ref: refundRef } }), 1);
    assert.equal(await tx.payoutHoldRefundPart.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
  });
});

test("G3/T-17 · rateio proporcional reusa o vetor monetário 46,46/3,54", () => {
  assert.deepEqual(splitPayoutRefundProportional(9_200n, 700n, 5_000n), { refundHold: 4_646n, refundGestora: 354n });
});

test("G3 · trigger de completude recusa cabeça de estorno sem partes (soma exata no banco)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { charge } = await seedCharge(org, yardId, "BFG2T33");
  await assert.rejects(async () => {
    await withTenantRls(admin, org.tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO payout_refunds (tenant_id, charge_id, intent_id, process_id, refund_ref, amount, reason)
        VALUES (${org.tenantId}::uuid, ${charge.id}::uuid, ${charge.intent_id}::uuid, ${charge.process_id}::uuid, ${`re-${randomUUID()}`}, 50, 'sem partes')
      `;
    });
  }, { code: "23514", constraint: "payout_refund_incomplete" });
});

test("G3 · repositório mantém o retido consistente (lock + reduce) sob leitura única", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold } = await seedCharge(org, yardId, "ZYX8W77");
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const repo = new PrismaPayoutHoldRepository(tx);
    const locked = await repo.lockHold(org.tenantId, hold.id);
    assert.equal(locked?.remainingCents, 9_300n);
    const remaining = await repo.reduceHoldForRefund(org.tenantId, hold.id, 4_000n);
    assert.equal(remaining, 5_300n);
  });
});