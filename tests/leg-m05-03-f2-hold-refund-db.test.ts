import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { recordPayoutCounterEntryInUnit } from "../src/modules/financial-entries/financial-entry.service.js";
import { createFinancialUowContextForTx } from "../src/modules/financial-uow/financial-uow-prisma.js";
import { createPrismaPayoutOutboxDispatcher, PrismaPayoutDispatchStore } from "../src/modules/payouts/payout-outbox-dispatch-prisma.repository.js";
import { PAYOUT_DISPATCH_NEEDS_REVIEW, PAYOUT_REFUND_RECOVERY_SEEN, PAYOUT_SEND_NOT_STARTED, PAYOUT_SEND_OUTCOME_UNKNOWN } from "../src/modules/payouts/payout-outbox.types.js";
import { RlsPrismaPayoutReconciliationReader } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import { appendPayoutOutboxEventTx } from "../src/modules/payouts/payout-outbox-prisma.repository.js";
import { releasePayoutHoldTx } from "../src/modules/payouts/payout-hold.service.js";
import { PrismaPayoutHoldRepository } from "../src/modules/payouts/payout-hold-prisma.repository.js";
import { createPayoutRefundTx, requestPayoutRefundTx, splitPayoutRefundProportional } from "../src/modules/payouts/payout-refund.service.js";
import type { RecoveryPart } from "../src/modules/subscription-billing/providers/payment/split-payment-provider.port.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M05-03 F2 — hold/release/estorno/caixa de saída no PostgreSQL, sob papel NOSUPERUSER
// NOBYPASSRLS. G1: estorno antes do despacho reduz o hold na MESMA transação. G3: release exige
// regra ATIVA e conta confirmada LIDAS NO BANCO (nunca do corpo). G2/G4: soltar duas vezes não
// paga duas vezes. G6: dois releases concorrentes serializados pelo FOR UPDATE.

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
    status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start, created_by: actorId, updated_by: actorId,
  } });
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = async (name: string) => (await admin.yard.create({ data: {
    tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo",
  } })).id;
  return { tenantId, actorId, jurisdictionId, organizationId, organizationAccountRef, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

async function seedCharge(org: Organization, yardId: string, plate: string, ruled?: Awaited<ReturnType<typeof seedReleaseRule>>) {
  const seeded = await seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt, ruled);
  const charge = await admin.payoutCharge.findUniqueOrThrow({ where: { id: seeded.chargeId } });
  const hold = await admin.payoutHold.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.id } });
  return { charge, hold, intentId: charge.intent_id };
}

/** Regra ACTIVE (perfil 50/30/20) com retenção para cada conta pendente no momento da cobrança. */
async function seedReleaseRule(org: Organization, yardId: string, eligiblePartnerIndices: readonly number[] = [0]) {
  return admin.$transaction(async (tx) => {
    const partners: string[] = [];
    for (const index of [0, 1, 2]) {
      partners.push((await tx.payoutRecipient.create({ data: {
        tenant_id: org.tenantId, yard_id: yardId, kind: "YARD", display_name: `Sócio ${index + 1}`, effective_from: start,
        created_by: org.actorId, updated_by: org.actorId,
        status: "ACTIVE", payment_account_ref: `fixture-${index}`, account_confirmed_at: start,
      } })).id);
    }
    const profile = await tx.yardPayoutProfile.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, receipt_mode: "PLATFORM_ACCOUNT", status: "ACTIVE", version: 1, created_by: org.actorId, updated_by: org.actorId,
    } });
    await tx.yardPayoutProfileShare.createMany({ data: partners.map((recipient_id, index) => ({
      tenant_id: org.tenantId, profile_id: profile.id, recipient_id, percentage: [50, 30, 20][index]!, entry_seq: BigInt(index + 1), entered_profile_at: start,
    })) });
    const rule = await tx.payoutRule.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, scope: "YARD", profile_id: profile.id, yard_percentage: "100", status: "ACTIVE", version: 1,
      reason: "Fixture de release", confirmed_at: start, confirmed_by: org.actorId, effective_from: start, created_by: org.actorId, updated_by: org.actorId,
    } });
    // A regra só ativa com todas as contas confirmadas; a retenção nasce de quem perdeu a conta DEPOIS da ativação.
    await tx.payoutRecipient.updateMany({
      where: { tenant_id: org.tenantId, id: { in: partners.filter((_, index) => !eligiblePartnerIndices.includes(index)) } },
      data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
    });
    return { rule, profile, partners, eligiblePartnerIndices };
  });
}

/** Devolve um hold liberável (sócio 2, due 27,90) do cenário com regra ACTIVE. */
async function releasableHold(org: Organization, yardId: string, plate: string) {
  const ruled = await seedReleaseRule(org, yardId);
  await seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt, ruled);
  const hold = await admin.payoutHold.findFirstOrThrow({
    where: { tenant_id: org.tenantId, due_recipient_id: ruled.partners[1]!, reason: "PENDING_ACCOUNT" },
  });
  await admin.payoutRecipient.update({
    where: { id: ruled.partners[1]!, tenant_id: org.tenantId },
    data: { status: "ACTIVE", payment_account_ref: "fixture-1", account_confirmed_at: start },
  });
  return { hold, ruled };
}

test("G2/G4 · release grava 1 pedido + 1 outbox PENDING, mantém o valor retido e replay não paga de novo (regra no banco)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold, ruled } = await releasableHold(org, yardId, "ABC1D23");

  const first = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Conta confirmada", occurredAt: start,
  }));
  assert.equal(first.status, "REQUESTED");
  assert.equal(first.releasedCents, 2_790n);
  assert.equal(first.remainingCents, 2_790n);

  const second = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Reenvio", occurredAt: start,
  }));
  assert.equal(second.status, "REPLAY");
  assert.equal((second as Extract<typeof second, { status: "REPLAY" }>).releasedCents, 2_790n);

  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_id: hold.id } }), 1);
    const released = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([released.status, released.remaining_amount.toNumber()], ["DUE", 27.9]);
  });
  // O snapshot gravado veio do banco (regra ACTIVE + conta do sócio), nunca de corpo de pedido.
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const release = await tx.payoutHoldRelease.findFirstOrThrow({ where: { tenant_id: org.tenantId, hold_id: hold.id } });
    const snapshot = release.rule_snapshot as { rule?: { id?: string; status?: string }; account?: { recipientId?: string } };
    assert.equal(snapshot.rule?.id, ruled.rule.id);
    assert.equal(snapshot.rule?.status, "ACTIVE");
    assert.equal(snapshot.account?.recipientId, ruled.partners[1]);
  });
});

test("G3 · release recusa sem regra ATIVA no banco (mesmo o snapshot de antes do conserto vindo do corpo)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold } = await seedCharge(org, yardId, "NUL9R00"); // NO_RULE: charge.rule_id nulo e hold sem due_recipient
  await assert.rejects(
    withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, target: "asaas",
      idempotencyKey: `release:${hold.id}`, reason: "sem regra", occurredAt: start,
    })),
    { reason: "hold_rule_unconfirmed" },
  );
});

test("G3 · release recusa conta não confirmada, mesmo com a regra ATIVE", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold, ruled } = await releasableHold(org, yardId, "PND0A11");
  // Desconfirma a conta do sócio 2 depois da cobrança: a leitura no banco continua vendo a conta pendente.
  await admin.payoutRecipient.update({
    where: { id: ruled.partners[1]!, tenant_id: org.tenantId },
    data: { status: "PENDING_ACCOUNT", payment_account_ref: null, account_confirmed_at: null },
  });
  await assert.rejects(
    withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, target: "asaas",
      idempotencyKey: `release:${hold.id}`, reason: "conta pendente", occurredAt: start,
    })),
    { reason: "hold_rule_unconfirmed" },
  );
});

test("G6 · dois releases concorrentes serializados pelo FOR UPDATE gravam um único release", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const { hold } = await releasableHold(org, yardId, "XYZ9K99");
  const attempt = () => withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: `release:${hold.id}`, reason: "Corrida", occurredAt: start,
  }));
  const results = await Promise.allSettled([attempt(), attempt()]);
  assert.equal(results.every((result) => result.status === "fulfilled"), true);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_id: hold.id } }), 1);
  });
});

test("G1 · estorno antes do despacho reduz o hold e bloqueia o release (soma nunca passa do retido)", async () => {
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
    assert.equal(after.status, "CANCELLED");
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_type: "refund" } }), 1);
  });
  await assert.rejects(
    withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, target: "asaas",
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
  }, /payout_refund_incomplete/);
});

test("G1 db · estorno parcial confirma a parte e o saldo reduzido após o COMMIT", async () => {
  const org = await seedOrganization();
  const { charge, hold } = await seedCharge(org, await org.yard("Pátio Norte"), "ZYX8W77");
  const refund = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: charge.id, intentId: charge.intent_id, processId: charge.process_id,
    refundRef: "estorno-parcial", reason: "Estorno parcial", target: "asaas", occurredAt: start,
    parts: [{ kind: "hold", holdId: hold.id, cents: 4_000n }],
  }));
  assert.equal(refund.status, "CREATED");
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const updated = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    const part = await tx.payoutHoldRefundPart.findFirstOrThrow({
      where: { tenant_id: org.tenantId, refund_id: refund.refundId, hold_id: hold.id },
    });
    assert.deepEqual([updated.status, updated.remaining_amount.toFixed(2), part.amount.toFixed(2)], ["DUE", "53.00", "40.00"]);
  });
});

test("G1 db · redução sem parte de estorno é revertida no COMMIT", async () => {
  const org = await seedOrganization();
  const { hold } = await seedCharge(org, await org.yard("Pátio Norte"), "ZYX8W78");
  await assert.rejects(withTenantRls(role.client, org.tenantId, async (tx) => {
    const repo = new PrismaPayoutHoldRepository(tx);
    assert.equal(await repo.reduceHoldForRefund(org.tenantId, hold.id, 4_000n), 5_300n);
  }), /payout_charge_unbalanced/);
  const unchanged = await withTenantRls(role.client, org.tenantId, (tx) =>
    tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } }));
  assert.deepEqual([unchanged.status, unchanged.remaining_amount.toFixed(2)], ["DUE", "93.00"]);
});

test("T-16 db · estorno integral cancela acerto pendente e conserva o histórico do pedido", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL1A16");
  const release = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: "release-pendente", reason: "Pedido de acerto", occurredAt: start,
  }));
  assert.equal(release.status, "REQUESTED");
  if (release.status !== "REQUESTED") throw new Error("Esperava evento pendente.");

  const refund = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
    refundRef: "reembolso-integral", reason: "Estorno integral", target: "asaas", occurredAt: start,
    parts: [{ kind: "hold", holdId: hold.id, cents: 2790n }],
  }));
  assert.equal(refund.status, "CREATED");
  if (refund.status !== "CREATED") throw new Error("Esperava uma nova solicitação de estorno.");
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const cancelled = await tx.payoutHold.findFirstOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([cancelled.status, cancelled.remaining_amount.toFixed(2)], ["CANCELLED", "0.00"]);
    const events = await tx.payoutOutboxEvent.findMany({
      where: { tenant_id: org.tenantId, id: { in: [release.outboxEventId, refund.outboxEventId] } },
      select: { id: true, status: true },
    });
    assert.deepEqual(new Map(events.map((event) => [event.id, event.status])), new Map([
      [release.outboxEventId, "CANCELLED"], [refund.outboxEventId, "PENDING"],
    ]));
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 1);
  });
  await assert.rejects(withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: "release-pendente", reason: "Reenvio do acerto cancelado", occurredAt: start,
  })), { reason: "hold_not_releasable" });
});

test("T-16 db · tentativa de despacho preserva o pedido e o saldo quando o estorno é recusado", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL1A17");
  const release = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: "release-tentativa", reason: "Pedido de acerto", occurredAt: start,
  }));
  assert.equal(release.status, "REQUESTED");
  if (release.status !== "REQUESTED") throw new Error("Esperava evento pendente.");

  await withTenantRls(role.client, org.tenantId, (tx) => tx.payoutOutboxEvent.updateMany({
    where: { id: release.outboxEventId, tenant_id: org.tenantId },
    data: { attempts: 1 },
  }));
  await assert.rejects(withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
    refundRef: "reembolso-com-tentativa", reason: "Estorno integral", target: "asaas", occurredAt: start,
    parts: [{ kind: "hold", holdId: hold.id, cents: 2790n }],
  })), { reason: "refund_requires_recovery" });
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const unchanged = await tx.payoutHold.findFirstOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([unchanged.status, unchanged.remaining_amount.toFixed(2)], ["DUE", "27.90"]);
    assert.equal(await tx.payoutRefund.count({ where: { tenant_id: org.tenantId, charge_id: hold.charge_id } }), 0);
    const event = await tx.payoutOutboxEvent.findFirstOrThrow({ where: { id: release.outboxEventId, tenant_id: org.tenantId } });
    assert.deepEqual([event.status, event.attempts], ["PENDING", 1]);
  });
});

test("T-14/T-16 db · estorno parcial cancela um acerto e só um pedido novo consome o saldo", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL2A16");
  const release = (key: string) => withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: key, reason: "Pedido de acerto", occurredAt: start,
  }));
  const first = await release("acerto-antigo");
  assert.equal(first.status, "REQUESTED");
  if (first.status !== "REQUESTED") throw new Error("Esperava o primeiro acerto.");
  await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
    refundRef: "parcial-antes-do-acerto", reason: "Estorno parcial", target: "asaas", occurredAt: start,
    parts: [{ kind: "hold", holdId: hold.id, cents: 900n }],
  }));
  const replay = await release("acerto-antigo");
  assert.deepEqual([replay.status, replay.releaseId], ["REPLAY", first.releaseId]);
  const next = await Promise.all([release("acerto-novo-a"), release("acerto-novo-b")]);
  assert.deepEqual(next.map((item) => item.status).sort(), ["REPLAY", "REQUESTED"]);
  assert.equal(next[0].releaseId, next[1].releaseId);
  assert.notEqual(next[0].releaseId, first.releaseId);
  assert.equal(next[0].releasedCents, 1_890n);

  await assert.rejects(withTenantRls(role.client, org.tenantId, async (tx) => {
    const eventId = await appendPayoutOutboxEventTx(tx, {
      tenantId: org.tenantId, aggregateType: "hold_release", aggregateId: hold.id, eventType: "hold_release",
      payload: {}, target: "asaas", idempotencyKey: "acerto-duplicado-fisico", occurredAt: start,
    });
    await tx.$executeRaw`
      INSERT INTO payout_hold_releases (
        tenant_id, hold_id, outbox_event_id, released_amount, yard_amount, manager_residual_amount
      ) VALUES (${org.tenantId}::uuid, ${hold.id}::uuid, ${eventId}::uuid, 18.90, 18.90, 0)
    `;
  }), /payout_hold_release_unique/);


  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const requests = await tx.payoutHoldRelease.findMany({
      where: { tenant_id: org.tenantId, hold_id: hold.id },
      include: { outbox_event: true },
    });
    assert.deepEqual(new Map(requests.map((request) =>
      [request.id, [request.released_amount.toFixed(2), request.outbox_event.status]])), new Map([
      [first.releaseId, ["27.90", "CANCELLED"]],
      [next[0].releaseId, ["18.90", "PENDING"]],
    ]));
  });
});

test("T-15 db · a falta da parte da gestora reverte pedido e evento no COMMIT", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL3A16");
  let insertReached = false;
  await assert.rejects(withTenantRls(role.client, org.tenantId, async (tx) => {
    const eventId = await appendPayoutOutboxEventTx(tx, {
      tenantId: org.tenantId, aggregateType: "hold_release", aggregateId: hold.id, eventType: "hold_release",
      payload: {}, target: "asaas", idempotencyKey: "acerto-incompleto", occurredAt: start,
    });
    await tx.$executeRaw`
      INSERT INTO payout_hold_releases (tenant_id, hold_id, outbox_event_id, released_amount, yard_amount)
      VALUES (${org.tenantId}::uuid, ${hold.id}::uuid, ${eventId}::uuid, 27.90, 22.32)
    `;
    insertReached = true;
  }), /payout_release_incomplete/);
  assert.equal(insertReached, true);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    assert.equal(await tx.payoutHoldRelease.count({ where: { tenant_id: org.tenantId, hold_id: hold.id } }), 0);
    assert.equal(await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId, aggregate_id: hold.id } }), 0);
    const unchanged = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([unchanged.status, unchanged.remaining_amount.toFixed(2)], ["DUE", "27.90"]);
  });
});

test("T-11 db · somente a concessão ativa pode finalizar evento, e falta de evidência mantém o hold", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL4A16");
  const request = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: "lease-test", reason: "Acerto", occurredAt: start,
  }));
  assert.equal(request.status, "REQUESTED");
  if (request.status !== "REQUESTED") throw new Error("Esperava o evento pendente.");

  const dispatcherStore = new PrismaPayoutDispatchStore(role.client);
  const leases = await Promise.all([
    dispatcherStore.claim(org.tenantId, ["asaas"], start),
    dispatcherStore.claim(org.tenantId, ["asaas"], start),
  ]);
  const claimed = leases.filter((lease) => lease !== undefined);
  assert.equal(claimed.length, 1);
  const lease = claimed[0]!;
  assert.equal(lease.id, request.outboxEventId);
  assert.equal(lease.attempt, 1);
  assert.equal(lease.operationFingerprint, PAYOUT_SEND_NOT_STARTED);
  assert.equal(await dispatcherStore.readCommand(lease), undefined);
  assert.equal(await dispatcherStore.beginSend(lease, start), true);
  assert.equal(await dispatcherStore.beginSend(lease, start), false);

  const end = new Date(start.getTime() + 10 * 60_000);
  assert.equal(await dispatcherStore.beginSend(lease, end), false);
  assert.equal(await dispatcherStore.finish(lease, undefined, { status: "FAILED", reason: "recipient_credit_refused" }, end), false);
  const reclaimed = await dispatcherStore.claim(org.tenantId, ["asaas"], end);
  assert.ok(reclaimed);
  assert.notEqual(reclaimed.token, lease.token);
  assert.equal(reclaimed.attempt, 2);
  assert.equal(reclaimed.operationFingerprint, PAYOUT_SEND_OUTCOME_UNKNOWN);
  assert.equal(await dispatcherStore.beginSend(reclaimed, end), false);
  assert.equal(await dispatcherStore.finish(reclaimed, undefined, { status: "FAILED", reason: "recipient_credit_refused" }, end), true);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const event = await tx.payoutOutboxEvent.findUniqueOrThrow({ where: { id: request.outboxEventId, tenant_id: org.tenantId } });
    const after = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([event.status, event.attempts, after.status, after.remaining_amount.toFixed(2)], ["FAILED", 2, "DUE", "27.90"]);
  });
});

test("T-09/T-11/T-12 db · rateio multiparte e teto de estornos simultâneos no COMMIT", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const ruled = await seedReleaseRule(org, yardId, [0, 1]);
  const payment = await seedLedgerCharge(admin, role.client, org, yardId, "CNL5A16", start, businessAt, ruled);
  await payment.settle(businessAt.toISOString());
  const expectedParts = await withTenantRls(role.client, org.tenantId, async (tx) => {
    const charge = await tx.payoutCharge.findUniqueOrThrow({ where: { id: payment.chargeId, tenant_id: org.tenantId } });
    const parts = await tx.payoutAllocation.findMany({ where: { tenant_id: org.tenantId, charge_id: charge.id } });
    const receipt = await tx.payoutObligationReceipt.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, process_id: charge.process_id, obligation_key: "acervo:titulo-test-multiparte",
      channel: "NEW", payment_ref: "payment-fixture", kind: "PRIMARY", payout: "RELEASABLE",
      expected_cents: 10_000n, accumulated_cents: 10_000n, currency: "BRL", confirmed_at: businessAt.toISOString(),
      evidence_ref: "fixture-oficial", recipient_credits: [],
    } });
    for (const part of parts) {
      await tx.payoutAllocation.update({ where: { id: part.id, tenant_id: org.tenantId }, data: { status: "SENT" } });
      await tx.payoutSettlement.create({ data: {
        tenant_id: org.tenantId, allocation_id: part.id, receipt_id: receipt.id, credit_ref: `credit-${part.id}`,
        credited_amount: part.amount, credited_at: businessAt,
      } });
    }
    const byRecipient = new Map(parts.map((part) => [part.recipient_id, part.id]));
    return new Map([
      [byRecipient.get(org.organizationId), "3.50"],
      [byRecipient.get(ruled.partners[0]!), "23.25"],
      [byRecipient.get(ruled.partners[1]!), "13.95"],
    ]);
  });
  const request = (refundRef: string, amountCents: bigint) => withTenantRls(role.client, org.tenantId, (tx) => requestPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: payment.chargeId, yardIds: [yardId],
    refundRef, reason: "Estorno solicitado", amountCents, occurredAt: businessAt,
  }));
  const repeated = await Promise.all([request("estorno-multiparte", 5_000n), request("estorno-multiparte", 5_000n)]);
  assert.deepEqual(repeated.map((result) => result.status).sort(), ["CREATED", "REPLAY"]);
  assert.equal(repeated[0].refundId, repeated[1].refundId);
  const refund = repeated[0];

  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const saved = await tx.payoutRefund.findUniqueOrThrow({
      where: { id: refund.refundId, tenant_id: org.tenantId },
      include: { parts: true, hold_parts: { include: { hold: true } } },
    });
    assert.equal(saved.amount.toFixed(2), "50.00");
    assert.deepEqual(new Map(saved.parts.map((part) => [part.allocation_id, part.amount.toFixed(2)])), expectedParts);
    assert.deepEqual(saved.hold_parts.map((part) => [part.amount.toFixed(2), part.hold.remaining_amount.toFixed(2)]), [["9.30", "9.30"]]);
  });

  const concurrent = await Promise.allSettled([request("estorno-saldo-a", 3_500n), request("estorno-saldo-b", 3_500n)]);
  const accepted = concurrent.filter((item) => item.status === "fulfilled");
  const rejected = concurrent.filter((item) => item.status === "rejected");
  assert.equal(accepted.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]!.reason.reason, "invalid_refund_balance");
  const heads = await withTenantRls(role.client, org.tenantId, (tx) => tx.payoutRefund.findMany({
    where: { tenant_id: org.tenantId, charge_id: payment.chargeId }, select: { amount: true },
  }));
  assert.deepEqual(heads.map((row) => row.amount.toFixed(2)).sort(), ["35.00", "50.00"]);
});

test("T-18 db · REFUNDED sem prova de cada parte é rejeitado no COMMIT", async () => {
  const org = await seedOrganization();
  const { charge, hold } = await seedCharge(org, await org.yard("Pátio Norte"), "CNL6A16");
  const refund = await withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
    tenantId: org.tenantId, chargeId: charge.id, intentId: charge.intent_id, processId: charge.process_id,
    refundRef: "estorno-sem-prova", reason: "Estorno parcial", target: "asaas", occurredAt: businessAt,
    parts: [{ kind: "hold", holdId: hold.id, cents: 4_000n }],
  }));
  let didUpdate = false;
  await assert.rejects(withTenantRls(role.client, org.tenantId, async (tx) => {
    const updated = await tx.payoutRefund.update({
      where: { id: refund.refundId, tenant_id: org.tenantId }, data: { status: "REFUNDED" },
    });
    didUpdate = updated.status === "REFUNDED";
  }), /payout_refund_recovery_incomplete/);
  assert.equal(didUpdate, true);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const head = await tx.payoutRefund.findUniqueOrThrow({ where: { id: refund.refundId, tenant_id: org.tenantId } });
    const retained = await tx.payoutHold.findUniqueOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    assert.deepEqual([head.status, retained.status, retained.remaining_amount.toFixed(2)], ["PENDING", "DUE", "53.00"]);
  });
});

test("T-13 db · crédito por recebedor fecha a retenção no worker e preserva a RESIDUAL direta", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const ruled = await seedReleaseRule(org, yardId);
  const splitRef = "split-manager-fixture";
  const chargeRef = `ch_${randomUUID()}`;
  const obligationKey = "acervo:titulo-lit-13";
  const payment = await seedLedgerCharge(admin, role.client, org, yardId, "CNL7A16", start, businessAt, {
    ...ruled, providerSplitRef: splitRef,
  });
  await payment.settle(businessAt.toISOString());
  const hold = await withTenantRls(role.client, org.tenantId, async (tx) => {
    const charge = await tx.payoutCharge.findUniqueOrThrow({ where: { id: payment.chargeId, tenant_id: org.tenantId } });
    await tx.impoundPaymentReceipt.create({ data: {
      tenant_id: org.tenantId, intent_id: payment.intentId, provider: "asaas", external_charge_id: chargeRef,
      provider_payment_intent_id: `pi_${chargeRef}`, gross_cents: 10_000n, service_cents: 10_000n,
      applied_service_cents: 10_000n, provider_paid_at: businessAt,
    } });
    await tx.payoutObligationReceipt.create({ data: {
      tenant_id: org.tenantId, yard_id: yardId, process_id: charge.process_id, obligation_key: obligationKey,
      channel: "NEW", payment_ref: chargeRef, kind: "PRIMARY", payout: "HELD",
      expected_cents: 10_000n, accumulated_cents: 10_000n, currency: "BRL", confirmed_at: businessAt.toISOString(),
      evidence_ref: "fixture-oficial", recipient_credits: [],
    } });
    return tx.payoutHold.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: charge.id, due_recipient_id: ruled.partners[1]! } });
  });
  await admin.payoutRecipient.update({
    where: { id: ruled.partners[1]!, tenant_id: org.tenantId },
    data: { status: "ACTIVE", payment_account_ref: "fixture-1", account_confirmed_at: start },
  });
  const request = await withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
    tenantId: org.tenantId, holdId: hold.id, target: "asaas",
    idempotencyKey: "acerto-confirmado", reason: "Pedido de acerto", occurredAt: businessAt,
  }));
  assert.equal(request.status, "REQUESTED");
  if (request.status !== "REQUESTED") throw new Error("Esperava a saída pendente.");

  let now = businessAt;
  let observedCredit = false;
  let transfers = 0;
  const unavailable = () => { throw new Error("chamada não esperada"); };
  const dispatcher = createPrismaPayoutOutboxDispatcher(role.client, {
    enabled: true, targets: ["asaas"], clock: () => now,
    async readLegacyPosition(_tx, scope) {
      assert.deepEqual(scope, { tenantId: org.tenantId, yardId, obligationKey });
      return { state: "FINAL_WITHOUT_PARTNER_CREDIT", obligationKey, evidenceRef: "fecho-extrato-fixture" };
    },
    resolvePort: () => ({
      async getSplitStatus(id) {
        assert.equal(id, chargeRef);
        return { chargeId: id, status: "paid", parts: [
          { role: "MANAGER", recipientRef: org.organizationAccountRef, allocationRef: "hold", amountCents: 2_790,
            creditedCents: 2_790, status: "CREDITED", providerRef: splitRef },
          ...(observedCredit ? [{
            role: "YARD", recipientRef: "fixture-1", allocationRef: `payout-release:${request.releaseId}:yard`,
            amountCents: 2_790, creditedCents: 2_790, status: "CREDITED", providerRef: "transfer-fixture",
          } as const] : []),
        ] };
      },
      async transferBetweenRecipients(input) {
        assert.deepEqual(input, {
          tenantId: org.tenantId, fromRecipientRef: org.organizationAccountRef, toRecipientRef: "fixture-1",
          amountCents: 2_790, idempotencyKey: `payout-release:${request.releaseId}:yard`,
        });
        transfers++;
        return { status: "PENDING", transferRef: "transfer-fixture" };
      },
      refundSplit: unavailable, getRefundStatus: unavailable,
    }),
  });
  const snapshot = () => withTenantRls(role.client, org.tenantId, async (tx) => {
    const event = await tx.payoutOutboxEvent.findUniqueOrThrow({ where: { tenant_id: org.tenantId, id: request.outboxEventId } });
    const after = await tx.payoutHold.findUniqueOrThrow({ where: { tenant_id: org.tenantId, id: hold.id } });
    const manager = await tx.payoutAllocation.findFirstOrThrow({
      where: { tenant_id: org.tenantId, charge_id: payment.chargeId, kind: "RESIDUAL" },
    });
    return [event.status, after.status, after.remaining_amount.toFixed(2), manager.amount.toFixed(2)];
  });
  assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  assert.deepEqual(await snapshot(), ["PENDING", "DUE", "27.90", "7.00"]);
  for (const delay of [1, 5, 15, 60, 60, 60, 60]) {
    now = new Date(now.getTime() + delay * 60_000);
    assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  }
  const reconciliation = new RlsPrismaPayoutReconciliationReader(role.client);
  const reach = { tenantId: org.tenantId, yardIds: [yardId] };
  assert.equal((await reconciliation.find(reach, payment.intentId))?.dispatchNeedsReview, true);
  const [review] = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRaw<Array<{ last_error: string }>>`
    SELECT last_error FROM payout_outbox_events
    WHERE tenant_id = ${org.tenantId}::uuid AND id = ${request.outboxEventId}::uuid
  `);
  assert.equal(review?.last_error, PAYOUT_DISPATCH_NEEDS_REVIEW);
  observedCredit = true;
  now = new Date(now.getTime() + 60 * 60_000);
  assert.equal(await dispatcher.dispatchOne(org.tenantId), "SENT");
  assert.deepEqual(await snapshot(), ["SENT", "RELEASED", "0.00", "7.00"]);
  assert.equal(transfers, 1);
  assert.equal((await reconciliation.find(reach, payment.intentId))?.dispatchNeedsReview, false);
  const [proof] = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRaw<Array<{
    operation_fingerprint: string; provider_evidence: unknown;
  }>>`
    SELECT operation_fingerprint, provider_evidence FROM payout_outbox_events
    WHERE tenant_id = ${org.tenantId}::uuid AND id = ${request.outboxEventId}::uuid
  `);
  assert.match(proof!.operation_fingerprint, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(proof), /transfer-fixture|split-manager-fixture|fixture-1/);
});

test("T-16 db · operação de acerto e estorno concorrentes consomem a retenção uma vez", async () => {
  const org = await seedOrganization();
  const { hold } = await releasableHold(org, await org.yard("Pátio Norte"), "CNL8A16");
  const [request, refund] = await Promise.all([
    withTenantRls(role.client, org.tenantId, (tx) => releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, target: "asaas",
      idempotencyKey: "acerto-concorrente", reason: "Pedido de acerto", occurredAt: start,
    })),
    withTenantRls(role.client, org.tenantId, (tx) => createPayoutRefundTx(tx, {
      tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
      refundRef: "estorno-concorrente", reason: "Estorno parcial", target: "asaas", occurredAt: start,
      parts: [{ kind: "hold", holdId: hold.id, cents: 900n }],
    })),
  ]);
  assert.equal(request.status, "REQUESTED");
  assert.equal(refund.status, "CREATED");
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const after = await tx.payoutHold.findUniqueOrThrow({ where: { tenant_id: org.tenantId, id: hold.id } });
    const releases = await tx.payoutHoldRelease.findMany({
      where: { tenant_id: org.tenantId, hold_id: hold.id }, include: { outbox_event: true },
    });
    const refunds = await tx.payoutHoldRefundPart.findMany({ where: { tenant_id: org.tenantId, hold_id: hold.id } });
    assert.equal(after.remaining_amount.toFixed(2), "18.90");
    assert.equal(releases.length, 1);
    assert.deepEqual(refunds.map((part) => part.amount.toFixed(2)), ["9.00"]);
    const release = releases[0]!;
    assert.deepEqual([release.outbox_event.status, release.released_amount.toFixed(2)],
      request.releasedCents === 2_790n ? ["CANCELLED", "27.90"] : ["PENDING", "18.90"]);
  });
});

test("T-20 db · dois contra-lançamentos do mesmo original preservam um só reversal_of", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const account = await admin.financialAccount.create({ data: {
    tenant_id: org.tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL",
    opening_balance: "250.00", created_by: org.actorId, updated_by: org.actorId,
  } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, account_id: account.id, yard_id: yardId } });
  const original = await withTenantRls(role.client, org.tenantId, async (tx) =>
    createFinancialUowContextForTx(tx, org.tenantId).entries.create({
      tenantId: org.tenantId, accountId: account.id, yardId, direction: "out", amount: 73.60, currency: "BRL",
      paymentMethod: "transfer", occurredAt: businessAt, competencia: "2026-06",
      createdBy: org.actorId, updatedBy: org.actorId, description: "Repasse confirmado",
    }));
  const record = () => withTenantRls(role.client, org.tenantId, (tx) =>
    recordPayoutCounterEntryInUnit(createFinancialUowContextForTx(tx, org.tenantId), {
      tenantId: org.tenantId, userId: org.actorId, entryId: original.id, accountId: account.id,
      amountCents: 7_360, currency: "BRL", occurredAt: businessAt,
    }));
  const [first, second] = await Promise.all([record(), record()]);
  assert.equal(first.id, second.id);
  assert.deepEqual([first.reversalOf, first.accountId, first.direction, first.amount], [original.id, account.id, "in", 73.60]);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const ledger = createFinancialUowContextForTx(tx, org.tenantId);
    assert.deepEqual(await ledger.entries.findById(org.tenantId, original.id), original);
    const rows = await tx.financialEntry.count({ where: { tenant_id: org.tenantId, reversal_of: original.id, deleted_at: null } });
    assert.equal(rows, 1);
  });
});

test("G1 db · devolução sem resposta na oitava tentativa mantém a fila recuperável e lança o estorno uma vez", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const ruled = await seedReleaseRule(org, yardId, [0, 1]);
  const splitRef = "retencao-fixture";
  const chargeRef = `ch_${randomUUID()}`;
  const payment = await seedLedgerCharge(admin, role.client, org, yardId, "CNL9A16", start, businessAt, {
    ...ruled, providerSplitRef: splitRef,
  });
  await payment.settle(businessAt.toISOString());
  const account = await admin.financialAccount.create({ data: {
    tenant_id: org.tenantId, name: "Conta de retenção", kind: "bank", currency: "BRL",
    opening_balance: "250.00", created_by: org.actorId, updated_by: org.actorId,
  } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, account_id: account.id, yard_id: yardId } });
  const cents = 900;
  const { refund, original } = await withTenantRls(role.client, org.tenantId, async (tx) => {
    await tx.impoundPaymentReceipt.create({ data: {
      tenant_id: org.tenantId, intent_id: payment.intentId, provider: "asaas", external_charge_id: chargeRef,
      provider_payment_intent_id: `pi_${chargeRef}`, gross_cents: 10_000n, service_cents: 10_000n,
      applied_service_cents: 10_000n, provider_paid_at: businessAt,
    } });
    const hold = await tx.payoutHold.findFirstOrThrow({ where: {
      tenant_id: org.tenantId, charge_id: payment.chargeId, due_recipient_id: ruled.partners[2]!,
    } });
    const original = await createFinancialUowContextForTx(tx, org.tenantId).entries.create({
      tenantId: org.tenantId, accountId: account.id, yardId, direction: "out", amount: 9, currency: "BRL",
      paymentMethod: "transfer", occurredAt: businessAt, competencia: "2026-06",
      createdBy: org.actorId, updatedBy: org.actorId, description: "Saída vinculada à devolução",
    });
    const refund = await createPayoutRefundTx(tx, {
      tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
      refundRef: "g1-resposta-perdida", reason: "Estorno parcial", target: "asaas", occurredAt: businessAt,
      parts: [{ kind: "hold", holdId: hold.id, cents: BigInt(cents) }],
    });
    return { refund, original };
  });
  assert.equal(refund.status, "CREATED");
  if (refund.status !== "CREATED") throw new Error("Esperava a saída pendente.");

  let now = businessAt;
  let lookupsUnavailable = true;
  let visible = false;
  let sends = 0;
  const createDispatcher = () => createPrismaPayoutOutboxDispatcher(role.client, {
    enabled: true, targets: ["asaas"], clock: () => now,
    async resolveRefundCounters(_tx, scope) {
      assert.deepEqual(scope, { tenantId: org.tenantId, refundId: refund.refundId });
      return [{ userId: org.actorId, entryId: original.id, accountId: account.id, amountCents: cents, currency: "BRL" }];
    },
    resolvePort: () => ({
      async getRefundStatus(id, key) {
        assert.deepEqual([id, key], [chargeRef, `payout-refund:${refund.refundId}`]);
        if (lookupsUnavailable) throw new Error("Consulta indisponível");
        return visible ? [{
          role: "MANAGER", recipientRef: org.organizationAccountRef, amountCents: cents, holdReductionCents: cents,
          status: "RECOVERED", recoveredCents: cents, recoveryRef: "recovery-fixture",
        }] : [];
      },
      async getSplitStatus(id) {
        return { chargeId: id, status: "paid", parts: [{
          role: "MANAGER", recipientRef: org.organizationAccountRef, allocationRef: "hold",
          amountCents: 1_860, creditedCents: 1_860, status: "CREDITED", providerRef: splitRef,
        }] };
      },
      async refundSplit(input) {
        assert.deepEqual(input, {
          tenantId: org.tenantId, chargeId: chargeRef, refundCents: cents, idempotencyKey: `payout-refund:${refund.refundId}`,
        });
        sends++;
        throw new Error("Resposta perdida depois da devolução");
      },
      async transferBetweenRecipients() { throw new Error("Transferência inesperada"); },
    }),
  });
  const snapshot = () => withTenantRls(role.client, org.tenantId, async (tx) => {
    const event = await tx.payoutOutboxEvent.findUniqueOrThrow({ where: { id: refund.outboxEventId, tenant_id: org.tenantId } });
    const head = await tx.payoutRefund.findUniqueOrThrow({ where: { id: refund.refundId, tenant_id: org.tenantId } });
    const entries = await tx.financialEntry.findMany({
      where: { tenant_id: org.tenantId, reversal_of: original.id, deleted_at: null }, select: { amount: true },
    });
    return [event.status, event.attempts, head.status, entries.map(({ amount }) => amount.toFixed(2))];
  });
  const dispatcher = createDispatcher();
  for (const delay of [1, 5, 15, 60, 60, 60, 60]) {
    assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
    now = new Date(now.getTime() + delay * 60_000);
  }
  lookupsUnavailable = false;
  assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  assert.deepEqual(await snapshot(), ["PENDING", 8, "PENDING", []]);
  const recovered = createDispatcher();
  now = new Date(now.getTime() + 60 * 60_000);
  assert.equal(await recovered.dispatchOne(org.tenantId), "PENDING");
  assert.equal(sends, 1);
  assert.deepEqual(await snapshot(), ["PENDING", 8, "PENDING", []]);
  visible = true;
  now = new Date(now.getTime() + 60 * 60_000);
  assert.equal(await recovered.dispatchOne(org.tenantId), "SENT");
  assert.equal(await recovered.dispatchOne(org.tenantId), "EMPTY");
  assert.deepEqual(await snapshot(), ["SENT", 8, "REFUNDED", ["9.00"]]);
  assert.equal(sends, 1);
});

const refusalScenarios = [
  ["release", "DIN-01 db · recusa integral permite novo acerto"],
  ["refund", "DIN-01 db · recusa integral permite novo estorno"],
  ["late-recovery", "DIN-02 db · fechamento chega antes da anotação da devolução"],
  ["late-confirmed", "DIN-02 db · retoma a confirmação integral gravada mesmo sem reconsulta"],
  ["abandoned", "DIN-02 db · consulta abandonada exige prova final de ausência de débito"],
] as const;

for (const [action, name] of refusalScenarios) test(name, async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const ruled = await seedReleaseRule(org, yardId, [0, 1]);
  const splitRef = "retencao-fixture";
  const chargeRef = `ch_${randomUUID()}`;
  const payment = await seedLedgerCharge(admin, role.client, org, yardId, "CNL9A16", start, businessAt, {
    ...ruled, providerSplitRef: splitRef,
  });
  await payment.settle(businessAt.toISOString());
  const account = await admin.financialAccount.create({ data: {
    tenant_id: org.tenantId, name: "Conta de retenção", kind: "bank", currency: "BRL",
    opening_balance: "250.00", created_by: org.actorId, updated_by: org.actorId,
  } });
  await admin.financialAccountYard.create({ data: { tenant_id: org.tenantId, account_id: account.id, yard_id: yardId } });
  await admin.payoutRecipient.update({
    where: { id: ruled.partners[2]!, tenant_id: org.tenantId },
    data: { status: "ACTIVE", payment_account_ref: "fixture-2", account_confirmed_at: start },
  });
  const cents = 1_860;
  const { refund, original, hold } = await withTenantRls(role.client, org.tenantId, async (tx) => {
    await tx.impoundPaymentReceipt.create({ data: {
      tenant_id: org.tenantId, intent_id: payment.intentId, provider: "asaas", external_charge_id: chargeRef,
      provider_payment_intent_id: `pi_${chargeRef}`, gross_cents: 10_000n, service_cents: 10_000n,
      applied_service_cents: 10_000n, provider_paid_at: businessAt,
    } });
    const hold = await tx.payoutHold.findFirstOrThrow({ where: {
      tenant_id: org.tenantId, charge_id: payment.chargeId, due_recipient_id: ruled.partners[2]!,
    } });
    const original = await createFinancialUowContextForTx(tx, org.tenantId).entries.create({
      tenantId: org.tenantId, accountId: account.id, yardId, direction: "out", amount: 18.6, currency: "BRL",
      paymentMethod: "transfer", occurredAt: businessAt, competencia: "2026-06",
      createdBy: org.actorId, updatedBy: org.actorId, description: "Saída vinculada à devolução",
    });
    const prior = await releasePayoutHoldTx(tx, {
      tenantId: org.tenantId, holdId: hold.id, target: "asaas",
      idempotencyKey: "din-original", reason: "Conta confirmada", occurredAt: start,
    });
    assert.equal(prior.status, "REQUESTED");
    const refund = await createPayoutRefundTx(tx, {
      tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
      refundRef: "g1-resposta-perdida", reason: "Estorno parcial", target: "asaas", occurredAt: businessAt,
      parts: [{ kind: "hold", holdId: hold.id, cents: BigInt(cents) }],
    });
    return { refund, original, hold };
  });
  assert.equal(refund.status, "CREATED");
  if (refund.status !== "CREATED") throw new Error("Esperava a saída pendente.");

  const binding = { userId: org.actorId, entryId: original.id, accountId: account.id, amountCents: cents, currency: "BRL" };
  let now = businessAt;
  let complete = false;
  let sends = 0;
  let reads = 0;
  let providerUnavailable = false;
  let proofCalls = 0;
  let finalNoDebit = false;
  let emptyNext = false;
  let oldReply: (() => Promise<readonly RecoveryPart[]>) | undefined;
  const createDispatcher = () => createPrismaPayoutOutboxDispatcher(role.client, {
    enabled: true, targets: ["asaas"], clock: () => now,
    async resolveRefundCounters(_tx, scope) {
      assert.deepEqual(scope, { tenantId: org.tenantId, refundId: refund.refundId });
      return [binding];
    },
    resolvePort: () => ({
      async getRefundStatus(id, key) {
        reads++;
        if (providerUnavailable) throw new Error("Reconsulta indisponível");
        assert.deepEqual([id, key], [chargeRef, `payout-refund:${refund.refundId}`]);
        const reply = oldReply;
        oldReply = undefined;
        if (reply) return reply();
        if (emptyNext) {
          emptyNext = false;
          return [];
        }
        return [{
          role: "MANAGER", recipientRef: org.organizationAccountRef, amountCents: cents, holdReductionCents: cents,
          status: complete ? "FAILED" : "PENDING", recoveredCents: 0,
        }];
      },
      async confirmRefundNoDebit(id, key) {
        assert.deepEqual([id, key], [chargeRef, `payout-refund:${refund.refundId}`]);
        proofCalls++;
        return finalNoDebit;
      },
      async getSplitStatus(id) {
        return { chargeId: id, status: "paid", parts: [{
          role: "MANAGER", recipientRef: org.organizationAccountRef, allocationRef: "hold",
          amountCents: 1_860, creditedCents: 1_860, status: "CREDITED", providerRef: splitRef,
        }] };
      },
      async refundSplit(input) {
        assert.deepEqual(input, {
          tenantId: org.tenantId, chargeId: chargeRef, refundCents: cents, idempotencyKey: `payout-refund:${refund.refundId}`,
        });
        sends++;
        throw new Error("Resposta perdida depois da devolução");
      },
      async transferBetweenRecipients() { throw new Error("Transferência inesperada"); },
    }),
  });
  const snapshot = () => withTenantRls(role.client, org.tenantId, async (tx) => {
    const event = await tx.payoutOutboxEvent.findUniqueOrThrow({ where: { id: refund.outboxEventId, tenant_id: org.tenantId } });
    const head = await tx.payoutRefund.findUniqueOrThrow({ where: { id: refund.refundId, tenant_id: org.tenantId } });
    const entries = await tx.financialEntry.findMany({
      where: { tenant_id: org.tenantId, reversal_of: original.id, deleted_at: null }, select: { amount: true },
    });
    return [event.status, event.attempts, head.status, entries.map(({ amount }) => amount.toFixed(2))];
  });

  const dispatcher = createDispatcher();
  const balance = () => withTenantRls(role.client, org.tenantId, async (tx) => {
    const h = await tx.payoutHold.findFirstOrThrow({ where: { id: hold.id, tenant_id: org.tenantId } });
    return [h.status, h.remaining_amount.toFixed(2)];
  });
  const advance = () => { now = new Date(now.getTime() + 60 * 60_000); };
  const receivesLateReply = action === "late-recovery" || action === "late-confirmed";
  if (!receivesLateReply) assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
  await assert.rejects(withTenantRls(role.client, org.tenantId, (tx) => tx.$executeRaw`
    UPDATE payout_holds SET status = 'DUE', remaining_amount = 18.60
    WHERE tenant_id = ${org.tenantId}::uuid AND id = ${hold.id}::uuid
  `), /payout_hold_lifecycle_invalid/);
  complete = true;
  advance();
  const store = new PrismaPayoutDispatchStore(role.client, async () => [binding]);
  if (receivesLateReply) {
    let signalOldStarted!: () => void;
    const oldStarted = new Promise<void>((resolve) => { signalOldStarted = resolve; });
    let releaseOldReply!: () => void;
    const releaseOld = new Promise<void>((resolve) => { releaseOldReply = resolve; });
    oldReply = async () => {
      signalOldStarted();
      await releaseOld;
      return [{
        role: "MANAGER", recipientRef: org.organizationAccountRef, amountCents: cents,
        holdReductionCents: cents, status: "RECOVERED",
        recoveredCents: action === "late-confirmed" ? cents : 1, recoveryRef: "late-recovery-fixture",
      }];
    };
    const old = createDispatcher().dispatchOne(org.tenantId);
    let staleRefusal: Awaited<ReturnType<typeof store.claim>>;
    try {
      await Promise.race([oldStarted, old.then(() => assert.fail("a consulta antiga não chegou ao provedor"))]);
      emptyNext = true;
      advance();
      assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
      assert.equal(sends, 0);
      advance();
      assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
      advance();
      assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
      assert.equal(proofCalls, 1);
      assert.deepEqual(await snapshot(), ["PENDING", 4, "PENDING", []]);
      assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
      advance();
      staleRefusal = await store.claim(org.tenantId, ["asaas"], now);
      assert.equal(staleRefusal?.operationFingerprint, "refund_refused_once");
    } finally {
      releaseOldReply();
      assert.equal(await old, "LEASE_LOST");
    }
    const marker = () => withTenantRls(role.client, org.tenantId, async (tx) =>
      (await tx.payoutOutboxEvent.findUniqueOrThrow({ where: { id: refund.outboxEventId, tenant_id: org.tenantId } })).operation_fingerprint);
    assert.equal(await marker(), PAYOUT_REFUND_RECOVERY_SEEN);
    if (action === "late-confirmed") {
      providerUnavailable = true;
      const previousReads = reads;
      advance();
      assert.equal(await dispatcher.dispatchOne(org.tenantId), "SENT");
      assert.equal(reads, previousReads);
      assert.deepEqual(await snapshot(), ["SENT", 6, "REFUNDED", ["18.60"]]);
      assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
      assert.equal(sends, 0);
      assert.equal(await dispatcher.dispatchOne(org.tenantId), "EMPTY");
      return;
    }
    const [document] = await withTenantRls(role.client, org.tenantId, (tx) => tx.$queryRaw<Array<{ refund_recovery_evidence: unknown }>>`
      SELECT refund_recovery_evidence FROM payout_outbox_events
      WHERE tenant_id = ${org.tenantId}::uuid AND id = ${refund.outboxEventId}::uuid
    `);
    assert.deepEqual(document?.refund_recovery_evidence, [{
      role: "MANAGER", recoveredCents: 1,
      referenceHash: createHash("sha256").update("late-recovery-fixture").digest("hex"),
    }]);
    assert.ok(staleRefusal);
    assert.equal(await store.finish(staleRefusal, undefined, {
      status: "FAILED", reason: "recipient_recovery_refused",
    }, now), false);
    const staleCommand = await store.readCommand(staleRefusal);
    assert.equal(staleCommand?.kind, "refund");
    assert.equal(await store.finish(staleRefusal, staleCommand, {
      status: "FAILED", reason: "recipient_recovery_refused", finalNoDebit: true,
    }, now), false);
    advance();
    assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
    assert.equal(await marker(), PAYOUT_REFUND_RECOVERY_SEEN);
    assert.deepEqual(await snapshot(), ["PENDING", 6, "PENDING", []]);
    assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
    assert.equal(sends, 0);
    return;
  }

  assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
  advance();
  const expired = await store.claim(org.tenantId, ["asaas"], now);
  assert.ok(expired);
  assert.equal(expired.id, refund.outboxEventId);
  if (action === "abandoned") assert.equal(await store.beginRefundObservation(expired, now), true);
  advance();
  assert.equal(await store.finish(expired, undefined, {
    status: "FAILED", reason: "recipient_recovery_refused",
  }, now), false);
  assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
  assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
  assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);

  if (action === "abandoned") {
    advance();
    assert.equal(await dispatcher.dispatchOne(org.tenantId), "PENDING");
    assert.equal(proofCalls, 1);
    assert.deepEqual(await balance(), ["CANCELLED", "0.00"]);
    finalNoDebit = true;
    advance();
    assert.equal(await dispatcher.dispatchOne(org.tenantId), "FAILED");
    assert.equal(proofCalls, 2);
    assert.deepEqual(await snapshot(), ["FAILED", 6, "FAILED", []]);
    assert.deepEqual(await balance(), ["DUE", "18.60"]);
    assert.equal(sends, 0);
    return;
  }

  advance();
  const outcomes = await Promise.all([dispatcher.dispatchOne(org.tenantId), createDispatcher().dispatchOne(org.tenantId)]);
  assert.deepEqual(outcomes.sort(), ["EMPTY", "FAILED"]);
  assert.deepEqual(await snapshot(), ["FAILED", 5, "FAILED", []]);
  assert.deepEqual(await balance(), ["DUE", "18.60"]);
  assert.equal(sends, 0);
  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const old = await tx.payoutHoldRelease.findFirstOrThrow({ where: { tenant_id: org.tenantId, hold_id: hold.id } });
    assert.ok(old.cancelled_at);
    if (action === "release") {
      const next = await releasePayoutHoldTx(tx, {
        tenantId: org.tenantId, holdId: hold.id, target: "asaas",
        idempotencyKey: "din-next", reason: "Conta confirmada", occurredAt: now,
      });
      assert.equal(next.status, "REQUESTED");
    } else {
      const next = await createPayoutRefundTx(tx, {
        tenantId: org.tenantId, chargeId: hold.charge_id, intentId: hold.intent_id, processId: hold.process_id,
        refundRef: "din-next", reason: "Novo estorno", target: "asaas", occurredAt: now,
        parts: [{ kind: "hold", holdId: hold.id, cents: BigInt(cents) }],
      });
      assert.equal(next.status, "CREATED");
    }
  });
});
