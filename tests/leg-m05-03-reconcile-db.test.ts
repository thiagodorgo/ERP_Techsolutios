import "dotenv/config";

import type { Prisma } from "@prisma/client";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { env } from "../src/config/env.js";
import { createHttpLogger } from "../src/infra/logging/logger.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import test, { after, before, type TestContext } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaPayoutReconciliationReader, RlsPrismaPayoutReconciliationWriter } from "../src/modules/payouts/payout-reconciliation-prisma.repository.js";
import { PayoutReconciliationService, toPayoutReconciliation, type PayoutReconciliationWriteBody } from "../src/modules/payouts/payout-reconciliation.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-LEG-M05-03 (F3) — a conferência do pagamento lida no PostgreSQL, sob papel sem bypass de RLS.

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const admin = createPrismaClient(connectionString);
const start = new Date("2025-01-01T00:00:00Z");
const businessAt = new Date("2026-06-01T00:00:00Z");
const paidAt = "2026-07-10T15:00:00Z";
let role: EphemeralRole;

before(async () => {
  role = await createEphemeralRole(admin, connectionString, createPrismaClient);
});

after(async () => {
  try { await role?.drop(); } finally { await admin.$disconnect(); }
});

async function seedOrganization() {
  const slug = `payout-reconcile-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug } });
  const { id: actorId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${tenantId}@example.invalid` } });
  const { id: jurisdictionId } = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  await admin.tenantPayoutSetting.create({ data: { tenant_id: tenantId, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start } });
  const organizationAccountRef = "fixture-organization";
  const { id: organizationId } = await admin.payoutRecipient.create({ data: {
    tenant_id: tenantId, yard_id: null, kind: "ORGANIZATION", display_name: "Organização", effective_from: start, created_by: actorId, updated_by: actorId,
    status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start,
  } });
  const branchId = await insertFilialSql(admin, tenantId);
  const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name, address: "Rua 1", timezone: "America/Sao_Paulo" } })).id;
  return { tenantId, jurisdictionId, organizationId, organizationAccountRef, yard };
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>;

/** Cobrança de R$ 100,00 sem regra: R$ 7,00 da organização e R$ 93,00 retidos. */
async function seedPayment(org: Organization, yardId: string, plate: string) {
  const seeded = await seedLedgerCharge(admin, role.client, org, yardId, plate, start, businessAt);
  const charge = await admin.payoutCharge.findUniqueOrThrow({ where: { id: seeded.chargeId } });
  return { ...seeded, yardId, intentId: charge.intent_id, processId: charge.process_id };
}
type Payment = Awaited<ReturnType<typeof seedPayment>>;

async function saveReceipt(org: Organization, payment: Payment, input: {
  channel: "NEW" | "LEGACY"; duplicate?: boolean; paymentRef: string; obligationKey: string; accumulatedCents?: number; expectedCents?: number; provider?: string;
}) {
  const { channel, duplicate = false, paymentRef, obligationKey, accumulatedCents = 10_000, expectedCents = 10_000, provider = "stripe" } = input;
  return withTenantRls(role.client, org.tenantId, async (tx) => {
    if (channel === "NEW") {
      await tx.impoundPaymentReceipt.create({ data: {
        tenant_id: org.tenantId, intent_id: payment.intentId, provider, external_charge_id: paymentRef, provider_payment_intent_id: `pi_${paymentRef}`,
        gross_cents: BigInt(accumulatedCents), service_cents: 10_000n, applied_service_cents: 10_000n, provider_paid_at: new Date(paidAt),
      } });
    }
    const receipt = await tx.payoutObligationReceipt.create({ data: {
      tenant_id: org.tenantId, yard_id: payment.yardId, process_id: payment.processId, obligation_key: obligationKey, channel, payment_ref: paymentRef,
      kind: duplicate ? "DUPLICATE_HELD" : "PRIMARY", payout: duplicate ? "NO_NEW_PAYOUT" : "RELEASABLE", expected_cents: BigInt(expectedCents),
      accumulated_cents: BigInt(accumulatedCents), currency: "BRL", confirmed_at: paidAt, evidence_ref: "evidencia-fixture", recipient_credits: [],
    } });
    if (duplicate) await tx.duplicatePaymentRefundCase.create({ data: { tenant_id: org.tenantId, receipt_id: receipt.id, status: "OPEN" } });
    return receipt.id;
  });
}

test("F3 · conferência acompanha os fatos gravados e respeita pátio, processo e organização", async () => {
  const org = await seedOrganization(), other = await seedOrganization();
  const north = await org.yard("Pátio Norte"), south = await org.yard("Pátio Sul");
  const payment = await seedPayment(org, north, "ABC1D23");
  const sibling = await seedPayment(org, north, "XYZ9K88");
  const foreign = await seedPayment(other, await other.yard("Pátio alheio"), "QWE4R56");
  const reader = new RlsPrismaPayoutReconciliationReader(role.client);
  const whole = { tenantId: org.tenantId };
  const read = async () => {
    const facts = await reader.find(whole, payment.intentId);
    assert.ok(facts);
    return toPayoutReconciliation(facts);
  };
  const credits = { parts: 1, settledParts: 0, amount: "7.00", creditedAmount: "0.00", retainedAmount: "93.00" };

  const pending = await read();
  assert.deepEqual([pending.state, pending.paidAt, pending.payoutId, pending.expectedAmount], ["not_settled", null, payment.chargeId, "100.00"]);
  assert.deepEqual(pending.credits, credits);

  await payment.settle(paidAt);
  const ref = `ch_${randomUUID()}`, obligationKey = `${org.tenantId}:titulo:1`;
  // Mesma referência e mesma obrigação noutra organização, e outro pagamento no mesmo pátio: nada disso é deste pagamento.
  await saveReceipt(other, foreign, { channel: "NEW", paymentRef: ref, obligationKey, provider: "asaas" });
  await saveReceipt(org, sibling, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:2`, accumulatedCents: 20_000 });
  const settled = await read();
  assert.deepEqual([settled.state, settled.receipts, settled.divergences], ["awaiting_confirmation", [], []], "quitação sem recibo não vira repasse");

  const receiptId = await saveReceipt(org, payment, { channel: "NEW", paymentRef: ref, obligationKey });
  const own = { ownPayment: true, channel: "NEW", kind: "PRIMARY", expectedAmount: "100.00", receivedAmount: "100.00", confirmedAt: paidAt, refundCase: null };
  const confirmed = await read();
  assert.deepEqual([confirmed.state, confirmed.receipts, confirmed.credits], ["awaiting_credits", [own], credits]);

  await withTenantRls(role.client, org.tenantId, async (tx) => {
    const part = await tx.payoutAllocation.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: payment.chargeId } });
    await tx.payoutAllocation.update({ where: { id: part.id, tenant_id: org.tenantId }, data: { status: "SENT" } });
    await tx.$executeRaw`INSERT INTO payout_settlements (tenant_id, allocation_id, receipt_id, credit_ref, credited_amount, credited_at)
      VALUES (${org.tenantId}::uuid, ${part.id}::uuid, ${receiptId}::uuid, 'credito-fixture', 7, ${new Date(paidAt)})`;
  });
  const credited = await read();
  assert.deepEqual([credited.state, credited.credits], ["awaiting_credits", { ...credits, settledParts: 1, creditedAmount: "7.00" }], "o retido ainda impede fechar");

  await saveReceipt(org, payment, { channel: "LEGACY", duplicate: true, paymentRef: `antigo-${ref}`, obligationKey });
  const duplicated = await read();
  assert.deepEqual([duplicated.state, duplicated.divergences], ["needs_review", ["duplicate_payment"]]);
  assert.deepEqual(duplicated.receipts, [own, { ...own, ownPayment: false, channel: "LEGACY", kind: "DUPLICATE_HELD", refundCase: "OPEN" }]);

  assert.equal((await reader.find({ ...whole, yardIds: [north] }, payment.intentId))?.payoutId, payment.chargeId);
  assert.equal(await reader.find({ ...whole, yardIds: [south] }, payment.intentId), null);
  assert.equal(await reader.find({ ...whole, yardIds: [] }, payment.intentId), null);
  assert.equal(await reader.find({ tenantId: other.tenantId }, payment.intentId), null);
  assert.equal(await reader.find(whole, foreign.intentId), null);
});

test("F3 · N1: findCharge de reconciliação lê dentro de withTenantRls (papel NOBYPASSRLS enxerga a cobrança)", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Norte");
  const payment = await seedPayment(org, yardId, "N1C4R77");
  const writer = new RlsPrismaPayoutReconciliationWriter(role.client);
  const target = await writer.findCharge({ tenantId: org.tenantId }, payment.intentId);
  assert.ok(target, "a cobrança existe para o papel sem bypass de RLS");
  assert.deepEqual([target!.processId, target!.yardId], [payment.processId, yardId]);
  assert.equal(await writer.findCharge({ tenantId: org.tenantId }, randomUUID()), null);
});

test("F3 · GRAVE-3: o esperado é o total do livro (com tarifa) e um centavo a mais vira divergência", async () => {
  const org = await seedOrganization();
  const yardId = await org.yard("Pátio Com Tarifa");
  // O livro da cobrança grava serviço 100,00 + tarifa Pix = total do livro; o bruto do repasse segue sem tarifa.
  // GR-02: cada pagamento usa uma vigência própria — duas tarifas da mesma dimensão na mesma vigência violariam a unique.
  const withBook = async (payment: Payment, effectiveFrom: Date, feeCents = 250,
    binding?: { method: "pix" | "boleto"; paymentRef: string }) => {
    const amountCents = 10_000 + feeCents;
    const method = binding?.method ?? "pix";
    await withTenantRls(admin, org.tenantId, async (tx) => {
      await tx.billingProviderConfig.upsert({
        where: { provider: "stripe" },
        create: { provider: "stripe", kind: "payment", environment: "sandbox" },
        update: {},
      });
      const tariffId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO billing_provider_tariffs
          (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
        VALUES (${tariffId}::uuid, 'stripe', 'BRL', ${method}, 'not_applicable', 0, ${feeCents}, 0, 'gross_up_minimum_net_v1', ${effectiveFrom})`;
      await tx.$executeRaw`
        INSERT INTO impound_payment_ledgers (
          id, tenant_id, yard_id, intent_id, operation, provider, external_reference, provider_charge_id, status, currency,
          service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
          tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
          tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at, request_fingerprint, created_by
        ) VALUES (
          ${randomUUID()}::uuid, ${org.tenantId}::uuid, ${yardId}::uuid, ${payment.intentId}::uuid, ${`charge:${method}`}, 'stripe',
          ${`ledger-fixture:${payment.intentId}:${method}`}, ${binding?.paymentRef ?? null}, 'PENDING', 'BRL',
          10000, 0, 0, ${feeCents}, ${amountCents},
          ${tariffId}::uuid, ${effectiveFrom}, ${method}, 'not_applicable', 0,
          ${feeCents}, 0, 'gross_up_minimum_net_v1', ${businessAt}, ${"ab".repeat(32)}, NULL
        )`;
    });
  };

  const exact = await seedPayment(org, yardId, "ABC1D23");
  const overpaid = await seedPayment(org, yardId, "XYZ9K88");
  const bookAboveReceipt = await seedPayment(org, yardId, "PLA7X90");
  const exactFrom = start;
  const overpaidFrom = new Date(Date.UTC(2025, 0, 2));
  const bookAboveFrom = new Date(Date.UTC(2025, 0, 3));
  await withBook(exact, exactFrom);
  await withBook(overpaid, overpaidFrom);
  await withBook(bookAboveReceipt, bookAboveFrom, 500);

  const reader = new RlsPrismaPayoutReconciliationReader(role.client);
  const read = async (payment: Payment) => {
    const facts = await reader.find({ tenantId: org.tenantId }, payment.intentId);
    assert.ok(facts);
    return toPayoutReconciliation(facts);
  };

  assert.equal((await read(exact)).expectedAmount, "102.50", "o esperado é o total cobrado, tarifa inclusa");
  await exact.settle(paidAt);
  await overpaid.settle(paidAt);
  await bookAboveReceipt.settle(paidAt);
  await saveReceipt(org, exact, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:1`, expectedCents: 10_250, accumulatedCents: 10_250 });
  await saveReceipt(org, overpaid, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:2`, expectedCents: 10_250, accumulatedCents: 10_251 });
  // GR-03: o esperado é o total do livro (105,00), não o recibo histórico (102,50); receber exatamente 105,00 fecha sem divergência.
  await saveReceipt(org, bookAboveReceipt, { channel: "NEW", paymentRef: `ch_${randomUUID()}`, obligationKey: `${org.tenantId}:titulo:3`, expectedCents: 10_250, accumulatedCents: 10_500 });

  const exactView = await read(exact);
  assert.deepEqual([exactView.state, exactView.divergences], ["awaiting_credits", []], "pagamento exato com tarifa fecha sem divergência");
  assert.deepEqual(exactView.receipts.map((receipt) => [receipt.expectedAmount, receipt.receivedAmount]), [["102.50", "102.50"]]);
  const overpaidView = await read(overpaid);
  assert.deepEqual([overpaidView.state, overpaidView.divergences], ["needs_review", ["paid_above_expected"]], "um centavo a mais continua acusado");
  const bookAboveView = await read(bookAboveReceipt);
  assert.equal(bookAboveView.expectedAmount, "105.00", "o cabeçalho projeta o total do livro, tarifa inclusa");
  assert.deepEqual(bookAboveView.receipts.map((receipt) => [receipt.expectedAmount, receipt.receivedAmount]), [["102.50", "105.00"]]);
  assert.deepEqual([bookAboveView.state, bookAboveView.divergences], ["awaiting_credits", []], "receber o total do livro sobre recibo histórico menor não é pagamento a maior");

  // CA-13: a ordem alfabética escolhia boleto mesmo quando o vínculo recebido era Pix.
  const mixed = await seedPayment(org, yardId, "LIV1R01");
  const noBinding = await seedPayment(org, yardId, "LIV1R02");
  const paymentRef = `cs_pix_${randomUUID()}`;
  await withBook(mixed, new Date("2024-01-17T10:11:12.013Z"), 100, { method: "boleto", paymentRef: `cs_boleto_${randomUUID()}` });
  await withBook(mixed, new Date("2024-01-17T10:11:12.014Z"), 300, { method: "pix", paymentRef });
  await withTenantRls(admin, org.tenantId, (tx) => tx.impoundPaymentIntent.updateMany({
    where: { tenant_id: org.tenantId, id: mixed.intentId }, data: { external_charge_id: paymentRef },
  }));
  assert.equal((await read(mixed)).expectedAmount, "103.00", "o total é do Pix vinculado, não do boleto de 101,00");

  await withBook(noBinding, new Date("2024-01-17T10:11:12.015Z"), 100, { method: "boleto", paymentRef: `cs_boleto_${randomUUID()}` });
  await withBook(noBinding, new Date("2024-01-17T10:11:12.016Z"), 300, { method: "pix", paymentRef: `cs_pix_${randomUUID()}` });
  const snapshot = () => withTenantRls(admin, org.tenantId, (tx) => tx.impoundPaymentLedger.findMany({
    where: { tenant_id: org.tenantId, intent_id: noBinding.intentId }, orderBy: { operation: "asc" },
  }));
  const before = await snapshot();
  await assert.rejects(read(noBinding), (error: unknown) =>
    (error as { statusCode?: number; code?: string }).statusCode === 409 &&
    (error as { code?: string }).code === "CONFLICT" &&
    (error as { reason?: string }).reason === "payout_book_unresolved");
  assert.deepEqual(await snapshot(), before, "conferência sem vínculo não altera livros");
});

test("T-29/T-30 · sessão persistida e canário nas quatro portas de conferência e no estorno", async () => {
  const [
    { default: express }, { attachAuthenticatedActor }, { signAccessToken },
    { createPersistentAuthorizationResolver }, { RlsUserAccessScopeRepository },
    { ROLE_PERMISSIONS }, { createPayoutRouter }, { PayoutHoldService },
    { PayoutReconciliationService }, { ensurePermission },
  ] = await Promise.all([
    import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("../src/modules/core-saas/permissions/catalog.js"), import("../src/modules/payouts/payout.routes.js"),
    import("../src/modules/payouts/payout-hold.service.js"), import("../src/modules/payouts/payout-reconciliation.service.js"),
    import("./helpers/db-permissions.js"),
  ]);

  const org = await seedOrganization();
  const neighbor = await seedOrganization();
  const yard = await org.yard("Pátio de conferência");
  const own = await seedPayment(org, yard, "AAA1A01");
  const sibling = await seedPayment(org, await org.yard("Outro pátio"), "AAA1A02");
  const foreign = await seedPayment(neighbor, await neighbor.yard("Outra organização"), "AAA1A03");
  const hold = await withTenantRls(role.client, org.tenantId, (tx) => tx.payoutHold.findFirstOrThrow({
    where: { tenant_id: org.tenantId, charge_id: own.chargeId },
  }));

  const roles = ["tenant_admin", "finance", "manager", "auditor", "operator", "support"] as const;
  type RoleKey = typeof roles[number];
  const tokens = new Map<RoleKey, string>();
  for (const key of roles) {
    const user = await admin.user.create({
      data: { tenant_id: org.tenantId, name: key, email: `${key}-${org.tenantId}@example.invalid`, status: "active" },
    });
    await withTenantRls(admin, org.tenantId, async (tx) => {
      const assigned = await tx.role.create({
        data: { tenant_id: org.tenantId, scope: "tenant", key, name: `Conferência ${key}` },
      });
      for (const permission of ["payouts:read", "payouts:reconcile", "screen:finance.payouts"] as const) {
        if ((ROLE_PERMISSIONS[key] as readonly string[]).includes(permission)) {
          const entry = await ensurePermission(tx, permission);
          await tx.rolePermission.create({ data: { role_id: assigned.id, permission_id: entry.id } });
        }
      }
      await tx.userRoleAssignment.create({ data: { tenant_id: org.tenantId, role_id: assigned.id, user_id: user.id } });
      await tx.userAccessScope.create({
        data: {
          tenant_id: org.tenantId, user_id: user.id, scope_type: "YARD", yard_id: yard,
          created_by: user.id, updated_by: user.id,
        },
      });
    });
    tokens.set(key, await signAccessToken({ user_id: user.id, tenant_id: org.tenantId, email: user.email, roles: [key] }));
  }

  const scopes = new RlsUserAccessScopeRepository(role.client);
  const reach = ({ tenantId, actorUserId }: { tenantId: string; actorUserId: string }) =>
    scopes.readEffectiveReachForTenant(actorUserId, tenantId);
  const reader = new RlsPrismaPayoutReconciliationReader(role.client);
  const writer = new RlsPrismaPayoutReconciliationWriter(role.client);
  let observed: PayoutReconciliationWriteBody | null = null;
  let interruptRefund = false;
  let reducedInTransaction = false;
  let injectedFailure = false;
  const refundClient = {
    $transaction(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
      return role.client.$transaction((tx) => {
        if (!interruptRefund) return work(tx);
        return work(new Proxy(tx, {
          get(target, property, receiver) {
            if (property === "$queryRaw") return async (sql: TemplateStringsArray, ...values: unknown[]) => {
              const rows = await target.$queryRaw(sql, ...values);
              if (sql.join("").includes("UPDATE payout_holds")) reducedInTransaction = true;
              return rows;
            };
            if (property === "$executeRaw") return (sql: TemplateStringsArray, ...values: unknown[]) => {
              if (reducedInTransaction && sql.join("").includes("INSERT INTO payout_refund_parts")) {
                injectedFailure = true;
                throw new Error("fixture: segunda parte indisponível");
              }
              return target.$executeRaw(sql, ...values);
            };
            return Reflect.get(target, property, receiver);
          },
        }));
      });
    },
  } as unknown as typeof role.client;

  const service = new PayoutReconciliationService(reader, reach, {
    findCharge: writer.findCharge.bind(writer),
    record: writer.record.bind(writer),
    readOfficial: (...args) => observed ? Promise.resolve(observed) : writer.readOfficial(...args),
  }, refundClient);
  const canary = `payout-private-${randomUUID()}`;
  const logLines: string[] = [];
  const responses: unknown[] = [];
  const app = express();
  app.use(createHttpLogger({}, { level: "info", destination: new Writable({
    write(chunk, _encoding, callback) { logLines.push(String(chunk)); callback(); },
  }) }));
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(
    undefined, undefined, createPersistentAuthorizationResolver(role.client), async () => service,
    async () => new PayoutHoldService(role.client, reach),
  ));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const { port } = address;
    async function call(key: RoleKey, path: string, data?: object) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/payouts${path}`, {
        method: data ? "POST" : "GET",
        headers: { Authorization: `Bearer ${tokens.get(key)}`, "content-type": "application/json", "stripe-signature": canary },
        body: data ? JSON.stringify(data) : undefined,
      });
      const result = { status: response.status, body: await response.json() };
      responses.push(result);
      return result;
    }

    const assertion = {
      paymentRef: "provider-payment", currency: "BRL", accumulatedCents: 10000, confirmedAt: paidAt,
      evidenceRef: "provider-event", obligationKey: "org:titulo:1", expectedCents: 10000, recipientCredits: [], state: "PAID",
    };
    const holdBody = { reason: "Solicitação de acerto", target: "asaas", idempotencyKey: "hold-fixture" };
    const duplicateBody = { reason: "Pagamento em duplicidade", evidenceRef: canary };
    const refundPath = `/charges/${own.chargeId}/refunds`;
    const refundBody = { reason: "Solicitação de estorno", refundRef: "refund-fixture", amountCents: 5000 };
    const ref = `ch_${randomUUID()}`;
    const obligationKey = `${org.tenantId}:titulo:1`;
    const ownReceipt = await saveReceipt(org, own, { channel: "NEW", paymentRef: ref, obligationKey, provider: "asaas" });
    const duplicateReceipt = await saveReceipt(org, own, {
      channel: "LEGACY", duplicate: true, paymentRef: `old-${ref}`, obligationKey,
    });
    const duplicate = await withTenantRls(role.client, org.tenantId, (tx) => tx.duplicatePaymentRefundCase.findFirstOrThrow({
      where: { tenant_id: org.tenantId, receipt_id: duplicateReceipt },
    }));
    const reconcile = (intentId: string) => `/reconciliation/${intentId}`;
    const release = `/holds/${hold.id}/releases`;
    const confirm = `/duplicate-refund-cases/${duplicate.id}/confirm`;
    const writes = [[reconcile(own.intentId), assertion], [release, holdBody], [confirm, duplicateBody], [refundPath, refundBody]] as const;
    const privateRows = () => withTenantRls(role.client, org.tenantId, async (tx) => ({
      outbox: await tx.payoutOutboxEvent.findMany({ where: { tenant_id: org.tenantId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: org.tenantId }, orderBy: { id: "asc" } }),
    }));
    const beforeInvalid = await privateRows();
    for (const [path, data] of writes) {
      assert.equal((await call("finance", path, { ...data, rawBody: canary, signature: canary })).status, 422);
    }
    assert.deepEqual(await privateRows(), beforeInvalid, "T-30: corpo fora da allowlist não escreve fila nem auditoria");
    for (const key of ["manager", "auditor", "operator", "support"] as const) {
      for (const [path, data] of writes) assert.equal((await call(key, path, data)).status, 403, `${key} ${path}`);
    }

    for (const key of ["tenant_admin", "finance"] as const) {
      assert.equal((await call(key, reconcile(own.intentId))).status, 200);
      assert.equal((await call(key, reconcile(sibling.intentId))).status, 404);
      assert.equal((await call(key, reconcile(foreign.intentId))).status, 404);
      assert.deepEqual(await call(key, reconcile(own.intentId), assertion), {
        status: 202, body: { intentId: own.intentId, recorded: false, state: "needs_review", reason: "UNVERIFIED_PAYMENT" },
      });
      assert.equal((await call(key, reconcile(foreign.intentId), assertion)).status, 404);
      const held = await call(key, release, holdBody);
      assert.equal(held.status, 409);
      assert.equal(held.body.error.reason, "hold_legacy_unconfirmed");
      assert.equal((await call(key, confirm, duplicateBody)).status, 200);
      assert.equal((await call(key, `/charges/${foreign.chargeId}/refunds`, refundBody)).status, 404);
      assert.equal((await call(key, refundPath, refundBody)).status, 409);
    }

    await own.settle(paidAt);
    const providerFixture: PayoutReconciliationWriteBody = {
      ...assertion, provider: "asaas", state: "PAID", paymentRef: ref, obligationKey, evidenceRef: "evidencia-fixture",
    };
    observed = providerFixture;
    for (const key of ["tenant_admin", "finance"] as const) {
      assert.deepEqual(await call(key, reconcile(own.intentId), providerFixture), {
        status: 200, body: { intentId: own.intentId, recorded: true, state: "replayed", receipt: { kind: "PRIMARY" } },
      });
    }
    const inconsistent = await call("finance", reconcile(own.intentId), { ...providerFixture, expectedCents: 9900 });
    assert.equal(inconsistent.status, 422);
    await withTenantRls(role.client, org.tenantId, async (tx) => {
      const allocation = await tx.payoutAllocation.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: own.chargeId } });
      await tx.payoutAllocation.update({ where: { id: allocation.id, tenant_id: org.tenantId }, data: { status: "SENT" } });
      await tx.$executeRaw`
        INSERT INTO payout_settlements (tenant_id, allocation_id, receipt_id, credit_ref, credited_amount, credited_at)
        VALUES (${org.tenantId}::uuid, ${allocation.id}::uuid, ${ownReceipt}::uuid, 'fixture-credit', 7, ${new Date(paidAt)})
      `;
    });

    const refundSnapshot = () => withTenantRls(role.client, org.tenantId, async (tx) => ({
      heads: await tx.payoutRefund.count({ where: { tenant_id: org.tenantId } }),
      holds: await tx.payoutHold.findMany({ where: { tenant_id: org.tenantId, charge_id: own.chargeId } }),
      allocations: await tx.payoutAllocation.findMany({ where: { tenant_id: org.tenantId, charge_id: own.chargeId } }),
      holdParts: await tx.payoutHoldRefundPart.count({ where: { tenant_id: org.tenantId } }),
      refundParts: await tx.payoutRefundPart.count({ where: { tenant_id: org.tenantId } }),
      outbox: await tx.payoutOutboxEvent.count({ where: { tenant_id: org.tenantId } }),
    }));
    const beforeFailure = await refundSnapshot();
    interruptRefund = true;
    try {
      assert.equal((await call("finance", refundPath, refundBody)).status, 400, "T-10: a falha inesperada sai opaca (400), sem detalhe do banco");
      assert.equal(injectedFailure, true, "T-10: a redução da retenção executou antes da falha");
      assert.deepEqual(await refundSnapshot(), beforeFailure, "T-10: a transação não deixa nenhuma escrita");
    } finally {
      interruptRefund = false;
    }
    const created = await call("finance", refundPath, refundBody);
    assert.equal(created.status, 202);
    assert.deepEqual(await call("finance", refundPath, refundBody), {
      status: 200, body: { refundId: created.body.refundId, amountCents: "5000", replay: true },
    });
    assert.equal((await call("finance", refundPath, { ...refundBody, amountCents: 5001 })).status, 409);

    await withTenantRls(role.client, org.tenantId, async (tx) => {
      const head = await tx.payoutRefund.findFirstOrThrow({ where: { tenant_id: org.tenantId, charge_id: own.chargeId } });
      assert.deepEqual([head.id, head.amount.toFixed(2), head.status], [created.body.refundId, "50.00", "PENDING"]);
      const part = await tx.payoutRefundPart.findFirstOrThrow({ where: { tenant_id: org.tenantId, refund_id: head.id } });
      const heldPart = await tx.payoutHoldRefundPart.findFirstOrThrow({ where: { tenant_id: org.tenantId, refund_id: head.id } });
      assert.deepEqual([heldPart.amount.toFixed(2), part.amount.toFixed(2)], ["46.50", "3.50"]);
      const outbox = await tx.payoutOutboxEvent.findMany({
        where: { tenant_id: org.tenantId, aggregate_id: head.id }, select: { status: true },
      });
      assert.deepEqual(outbox, [{ status: "PENDING" }]);
    });
    const persisted = await privateRows();
    const confirmation = persisted.outbox.find(row => row.event_type === "duplicate_refund_case_confirmed");
    assert.ok(confirmation, "T-30: a confirmação válida deve persistir a prova derivada");
    assert.equal((confirmation.payload as { verification_hash: string }).verification_hash,
      createHash("sha256").update(canary).digest("hex"));
    assert.notEqual((confirmation.payload as { verification_hash: string }).verification_hash,
      createHash("sha256").update(canary + "-outro").digest("hex"));
    assert.ok(logLines.length >= responses.length, "T-30: o logger HTTP real recebeu todas as chamadas");
    for (const value of [responses, persisted, logLines]) {
      assert.equal(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item).includes(canary), false,
        "T-30: a referência privada, o corpo e a assinatura não saem em resposta, fila, auditoria ou log");
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

/** Cobrança on-line (Stripe) de R$ 10,00 + R$ 1,00 de tarifa: R$ 0,70 da organização já enviados e R$ 9,30 retidos. */
async function seedOnlinePayment(org: Organization) {
  const mark = randomUUID(), tenantId = org.tenantId, resourceId = `pi_${mark}`, ledgerReference = `pcl_${mark}`;
  const chargedAt = new Date("2027-02-13T15:00:00Z"), registeredAt = new Date("2027-02-14T15:00:00Z");
  const yardId = await org.yard("Pátio T-22");
  const seeded = await withTenantRls(admin, tenantId, async (tx) => {
    const { id: actorId } = await tx.user.create({ data: { tenant_id: tenantId, name: "Caixa", email: `${mark}@example.invalid` } });
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id`;
    await tx.yard.update({ where: { id: yardId }, data: { financial_account_id: account!.id } });
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, 'Perfil on-line', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile!.id}::uuid, ${yardId}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id`;
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id`;
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection!.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', ${actorId}::uuid)`;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, external_charge_id, expires_at, settled_charge_ids, created_by, created_at)
      VALUES (${tenantId}::uuid, ${process!.id}::uuid, 10, ARRAY['pix'], 'Pagador sintético', '00000000000',
        'stripe', ${connection!.id}::uuid, ${resourceId}, ${registeredAt}, ARRAY[]::uuid[], ${actorId}::uuid, ${chargedAt}) RETURNING id`;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id, external_charge_id)
      VALUES (${intent!.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection!.id}::uuid, ${resourceId})`;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process!.id}::uuid, 'ADDITIONAL', 1, 10, 10, 'BRL')`;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind) VALUES ('stripe', 'payment') ON CONFLICT (provider) DO NOTHING`;
    const [tariff] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id`;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference, provider_charge_id,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenantId}::uuid, ${yardId}::uuid, ${intent!.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference}, ${resourceId},
        1000, 0, 0, 100, 1100, ${tariff!.id}::uuid, ${chargedAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${chargedAt}, repeat('a', 64), ${actorId}::uuid)`;
    // O livro nunca existe sem as partes: `writeLedgerInTx` grava os dois na mesma transação, e a conferência lê a divisão congelada.
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledger_parts (tenant_id, ledger_id, kind, amount_cents, recipient_ref)
      SELECT l.tenant_id, l.id, 'YARD', 1000, 'yard' FROM impound_payment_ledgers l
      WHERE l.tenant_id = ${tenantId}::uuid AND l.intent_id = ${intent!.id}::uuid`;
    const charge = await tx.payoutCharge.create({ data: {
      tenant_id: tenantId, yard_id: yardId, process_id: process!.id, intent_id: intent!.id, rule_business_at: chargedAt,
      service_due_amount: 10, platform_margin_amount: 0, gross_amount: 10, gateway_fee_amount: 0,
      tax_invoice_amount: "0.50", tax_municipal_amount: "0.20", distributable_base_amount: "9.30", yard_active: true,
    } });
    const part = { tenant_id: tenantId, charge_id: charge.id, process_id: process!.id, intent_id: intent!.id };
    const allocation = await tx.payoutAllocation.create({ data: {
      ...part, kind: "RESIDUAL", recipient_id: org.organizationId, amount: "0.70", payment_account_ref: org.organizationAccountRef,
    } });
    await tx.payoutHold.create({ data: { ...part, reason: "NO_RULE", amount: "9.30", remaining_amount: "9.30" } });
    // O repasse já saiu para o recebedor e ainda não tem crédito confirmado.
    await tx.payoutAllocation.update({ where: { id: allocation.id, tenant_id: tenantId }, data: { status: "SENT" } });
    return { actorId, connectionId: connection!.id, processId: process!.id, intentId: intent!.id, chargeId: charge.id, allocationId: allocation.id };
  });
  return { ...seeded, yardId, resourceId, ledgerReference, providerChargeId: `ch_${mark}`, chargedAt, registeredAt };
}

// T-22 · A baixa externa usa a montagem dos jobs. A conferência exige o recibo da obrigação
// e a observação do evento na conexão gravada. A captura nunca prova o crédito da parte.
test("T-22 · sem recibo de obrigação o aviso baixa só a cobrança e a conferência fica pendente", t => runT22(t, false));
test("T-22 · aviso do provedor e rota de conferência convergem em replay com recibo prévio", t => runT22(t, true));

async function runT22(t: TestContext, priorObligation: boolean) {
  const [
    { default: express }, { attachAuthenticatedActor }, { signAccessToken }, { createPayoutRouter },
    { createChannelRuntime, recordedPatioPayout, recordedPatioSettlementDeps, composePatioSettlement }, { withSignedF1Webhook },
    { createPersistentAuthorizationResolver }, { RlsUserAccessScopeRepository }, { ensurePermission },
  ] = await Promise.all([
    import("express"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/payouts/payout.routes.js"),
    import("../src/modules/subscription-billing/outbox/channel.runtime.js"),
    import("./helpers/m05-03-signed-webhook.js"),
    import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("./helpers/db-permissions.js"),
  ]);
  const org = await seedOrganization();
  const payment = await seedOnlinePayment(org);
  const obligationKey = `${org.tenantId}:origem:fixture`;
  const tenantId = org.tenantId;
  const { actorId, connectionId, intentId, resourceId, providerChargeId, ledgerReference, chargedAt } = payment;
  const financeEmail = `financeiro-${tenantId}@example.invalid`;
  const key = { key: randomBytes(32), version: 1 };
  const rowId = randomUUID();
  const kind = "api_token";
  const tokenFixture = "token-sintetico-t22-" + randomUUID();
  const sealed = sealProviderCredential(tokenFixture, key, { tenantId, connectionId, rowId, kind });
  const user = await withTenantRls(admin, tenantId, async tx => {
    await tx.providerConnectionCredential.create({ data: {
      id: rowId, tenant_id: tenantId, connection_id: connectionId, kind, created_by: actorId,
      ciphertext: new Uint8Array(sealed.ciphertext), iv: new Uint8Array(sealed.iv),
      auth_tag: new Uint8Array(sealed.authTag), key_version: key.version,
    } });
    const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Financeiro", email: financeEmail, status: "active" } });
    const finance = await tx.role.create({ data: { tenant_id: tenantId, scope: "tenant", key: "finance", name: "Financeiro" } });
    for (const permission of ["payouts:read", "payouts:reconcile", "screen:finance.payouts"]) {
      const entry = await ensurePermission(tx, permission);
      await tx.rolePermission.create({ data: { role_id: finance.id, permission_id: entry.id } });
    }
    await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, role_id: finance.id, user_id: user.id } });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
    } });
    return user;
  });

  const eventId = "evt_f1_" + providerChargeId.slice(3);
  const metadata = { external_reference: "patio:" + intentId, ledger_reference: ledgerReference };
  const charge = {
    id: providerChargeId, payment_intent: resourceId, currency: "brl", captured: true, paid: true,
    amount_captured: 1100, amount_refunded: 0, disputed: false, payment_method_details: { type: "pix" },
  };
  const intent = { id: resourceId, currency: "brl", status: "succeeded", amount: 1100, amount_received: 1100, metadata, latest_charge: charge };
  const event = { id: eventId, type: "payment_intent.succeeded", created: chargedAt.getTime() / 1000, livemode: false, data: { object: intent } };
  const calls: string[] = [];
  let timeout = false;
  const localFetch = globalThis.fetch;
  const previous = {
    CORE_SAAS_PERSISTENCE: env.CORE_SAAS_PERSISTENCE,
    BILLING_PROVIDERS_ENABLED: env.BILLING_PROVIDERS_ENABLED,
    BILLING_VAULT_KEY: env.BILLING_VAULT_KEY,
    BILLING_VAULT_KEY_VERSION: env.BILLING_VAULT_KEY_VERSION,
  };
  t.after(() => {
    Object.assign(env, previous);
    globalThis.fetch = localFetch;
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return localFetch(input, init);
    assert.equal(url.origin, "https://api.stripe.com");
    assert.equal(init?.method, "GET");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + tokenFixture);
    calls.push(url.pathname);
    if (timeout) throw new DOMException("Tempo esgotado", "TimeoutError");
    if (url.pathname === "/v1/payment_intents/" + resourceId) return Response.json(intent);
    if (url.pathname === "/v1/checkout/sessions") return Response.json({ data: [], has_more: false });
    if (url.pathname === "/v1/events/" + eventId) return Response.json(event);
    throw new Error("Consulta inesperada no transporte Stripe");
  };
  Object.assign(env, {
    CORE_SAAS_PERSISTENCE: "prisma", BILLING_PROVIDERS_ENABLED: true,
    BILLING_VAULT_KEY: key.key.toString("base64"), BILLING_VAULT_KEY_VERSION: key.version,
  });
  const channel = await createChannelRuntime();
  assert.ok(channel.impoundPayments && channel.resolvePatioPort && channel.resolveImpoundPaymentReference);
  const writer = new RlsPrismaPayoutReconciliationWriter(role.client);
  const scopes = new RlsUserAccessScopeRepository(role.client);
  const service = new PayoutReconciliationService(
    new RlsPrismaPayoutReconciliationReader(role.client),
    ({ tenantId, actorUserId }) => scopes.readEffectiveReachForTenant(actorUserId, tenantId),
    writer,
    role.client,
  );
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(
    undefined, undefined, createPersistentAuthorizationResolver(role.client), async () => service,
  ));
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: financeEmail, roles: ["finance"] });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v1/payouts/reconciliation/${payment.intentId}`;
    const call = async (data?: object) => {
      const response = await fetch(url, {
        method: data ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      });
      const text = await response.text();
      return { status: response.status, text, body: JSON.parse(text) };
    };
    const snapshot = () => withTenantRls(role.client, org.tenantId, async (tx) => ({
      intent: await tx.impoundPaymentIntent.findMany({ where: { tenant_id: org.tenantId } }),
      payments: await tx.impoundPaymentReceipt.findMany({ where: { tenant_id: tenantId } }),
      receipts: await tx.payoutObligationReceipt.findMany({ where: { tenant_id: org.tenantId } }),
      allocations: await tx.payoutAllocation.findMany({ where: { tenant_id: org.tenantId } }),
      holds: await tx.payoutHold.findMany({ where: { tenant_id: org.tenantId } }),
      settlements: await tx.$queryRaw<Array<{ allocation_id: string }>>`SELECT allocation_id FROM payout_settlements WHERE tenant_id = ${org.tenantId}::uuid`,
      outbox: await tx.payoutOutboxEvent.findMany({ where: { tenant_id: org.tenantId } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: org.tenantId }, orderBy: { id: "asc" } }),
    }));
    const manual: PayoutReconciliationWriteBody = {
      paymentRef: payment.providerChargeId, currency: "BRL", accumulatedCents: 1100, confirmedAt: payment.chargedAt.toISOString(),
      evidenceRef: "evt_f1_" + payment.providerChargeId.slice(3), obligationKey, expectedCents: 1100, recipientCredits: [], state: "PAID",
    };
    const pending = async (body: PayoutReconciliationWriteBody) => {
      const before = await snapshot();
      const result = await call(body);
      assert.deepEqual([result.status, result.body.recorded, result.body.reason], [202, false, "UNVERIFIED_PAYMENT"], result.text);
      assert.deepEqual(await snapshot(), before);
    };

    assert.equal((await call()).body.state, "not_settled");
    await pending(manual);
    await pending({ ...manual, state: "PENDING" });
    assert.deepEqual(calls, [], "sem recibo da cobrança, a rota não consulta o provedor");

    // A origem canônica é uma pré-condição independente do aviso e do POST.
    // A outra execução prova que a sua ausência não produz um recibo nem uma consulta.
    if (priorObligation) {
      const recorded = await writer.record(tenantId, payment.processId, {
        ...manual, tenantId, yardId: payment.yardId, channel: "NEW",
      });
      assert.equal(recorded.status, "NEW_RECEIPT");
      await pending(manual);
      assert.deepEqual(calls, [], "o recibo de obrigação sozinho não prova a cobrança");
    }
    const beforeNotice = await snapshot();

    const privacyCanary = `stripe-body-private-${randomUUID()}`;
    await withSignedF1Webhook(channel, {
      reference: "patio:" + intentId, resourceId, chargeId: providerChargeId,
      ledgerReference, paidAt: chargedAt, receivedAt: payment.registeredAt, privacyCanary,
    }, async ({ eventId, post, drain, bodyDigest, signature, logs, responses }) => {
      assert.equal(eventId, manual.evidenceRef);
      assert.equal(await post(false), 401);
      assert.equal(await channel.events.find("stripe", eventId), undefined, "T-30: aviso sem assinatura não cria recibo");
      assert.equal(await post(true), 200);
      assert.deepEqual(calls, [], "o ingresso só autentica e enfileira");
      assert.equal(await drain(), "settled");
      const event = await channel.events.find("stripe", eventId);
      assert.equal(event?.bodyDigest, bodyDigest, "T-30: persiste o digest do corpo Stripe, nunca o corpo");
      assert.ok(logs.length >= responses.length, "T-30: captura o logger HTTP do ingresso");
      const observed = JSON.stringify({ event, state: await snapshot(), logs, responses },
        (_key, item) => typeof item === "bigint" ? item.toString() : item);
      for (const privateValue of [privacyCanary, signature]) assert.equal(observed.includes(privateValue), false);
    });

    const afterNotice = await snapshot();
    assert.deepEqual(afterNotice.payments.map(row => [row.external_charge_id, row.provider_payment_intent_id, row.gross_cents]),
      [[providerChargeId, resourceId, 1100n]]);
    assert.deepEqual(afterNotice.receipts, beforeNotice.receipts, "a baixa por fora preserva o recibo da obrigação");
    assert.deepEqual(afterNotice.settlements, [], "M46: a quitação da entrada não é crédito do recebedor");
    assert.deepEqual(afterNotice.allocations.map(({ id, status }) => [id, status]), [[payment.allocationId, "SENT"]]);
    calls.length = 0;
    if (!priorObligation) {
      assert.equal((await call()).body.state, "awaiting_confirmation");
      await pending(manual);
      assert.deepEqual(calls, [], "sem vínculo com o recibo da obrigação a rota não consulta o provedor");
      return;
    }
    const beforeReplay = afterNotice;
    assert.deepEqual(beforeReplay.receipts.map(({ channel, kind, payout }) => [channel, kind, payout]), [["NEW", "PRIMARY", "HELD"]]);
    const confirmed = await call();
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.state, "awaiting_credits");
    assert.deepEqual(confirmed.body.credits, { parts: 1, settledParts: 0, amount: "0.70", creditedAmount: "0.00", retainedAmount: "9.30" });

    const officialPaths = ["/v1/payment_intents/" + resourceId, "/v1/events/" + eventId];
    timeout = true;
    await pending(manual);
    assert.deepEqual(calls.splice(0), [officialPaths[0]], "o timeout precisa vir da consulta real");
    timeout = false;
    event.data.object = { ...intent, latest_charge: { ...charge, id: "ch_alheia" } };
    await pending(manual);
    assert.deepEqual(calls.splice(0), officialPaths, "a cobrança do evento precisa ser a do recibo");
    event.data.object = intent;

    const wrongEvent = await call({ ...manual, evidenceRef: "evt_outro" });
    assert.equal(wrongEvent.status, 422);
    assert.deepEqual(calls.splice(0), officialPaths, "a referência vem do recibo, não do corpo");
    assert.deepEqual(await snapshot(), beforeReplay);

    const replay = await call(manual);
    assert.deepEqual(calls.splice(0), officialPaths, "o replay depende de nova observação oficial");
    assert.deepEqual([replay.status, replay.body], [200, { intentId, recorded: true, state: "replayed", receipt: { kind: "PRIMARY" } }]);
    assert.deepEqual(await snapshot(), beforeReplay);
    assert.deepEqual((await call()).body, confirmed.body);

    // Exercita a composição futura sem ativá-la no canal. A captura não dá crédito à parte.
    const provider = recordedPatioPayout(role.client, "provider_split");
    assert.equal(provider.payoutAllocation, "provider_split");
    const notice = {
      tenantId, intentId, provider: "stripe", externalEventId: eventId, externalResourceId: resourceId,
      receivedAt: payment.registeredAt, providerPaidAt: chargedAt, chargeStatus: "paid" as const, paidCents: 1100,
      stripeCharge: { intentId: resourceId, chargeId: providerChargeId, adjustmentPending: false, method: "pix", ledgerReference },
    };
    const settlement = composePatioSettlement(recordedPatioSettlementDeps(role.client, provider));
    assert.equal(await settlement.reconcileTrustedImpoundPayment(notice), "applied");
    assert.deepEqual(calls.splice(0), officialPaths);
    assert.equal(await settlement.reconcileTrustedImpoundPayment({ ...notice, externalEventId: "evt_outro" }), "pending_reconciliation");
    assert.equal(await settlement.reconcileTrustedImpoundPayment({
      ...notice, stripeCharge: { ...notice.stripeCharge, intentId: "pi_outra" },
    }), "pending_reconciliation");
    assert.deepEqual(calls, [], "um aviso sem vínculo com o recibo é recusado antes da consulta");
    assert.deepEqual(await snapshot(), beforeReplay);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}
