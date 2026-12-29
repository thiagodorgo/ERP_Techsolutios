import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// O job backend também executa esta prova com Postgres disponível, mas inicia em memory.
process.env.CORE_SAAS_PERSISTENCE = "prisma";

const { prisma } = await import("../src/database/prisma.js");
const { JobQueue } = await import("../src/infra/jobs/job.queue.js");
const { ImpoundPaymentController } = await import("../src/modules/impound-payments/impound-payment.controller.js");
const { writeLedgerInTx } = await import("../src/modules/impound-payments/impound-payment-ledger.prisma.js");
const { buildLedgerSnapshot } = await import("../src/modules/impound-payments/impound-payment-ledger.service.js");
const { RlsPrismaImpoundPaymentRepository } = await import("../src/modules/impound-payments/impound-payment-prisma.repository.js");
const { ImpoundPaymentService } = await import("../src/modules/impound-payments/impound-payment.service.js");
const { PrismaPatioChargeRepository } = await import("../src/modules/impound-payments/patio-charge.prisma.js");
const { leaseOf } = await import("../src/modules/impound-payments/patio-charge.repository.js");
const { sqlStateOf } = await import("./helpers/pg-barrier.js");

test.after(() => prisma.$disconnect());

test("T-07-db CHECK de meios tem a definição integral com boleto", async () => {
  const constraints = await prisma.$queryRaw<Array<{ name: string; definition: string }>>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'public.impound_payment_intents'::regclass
      AND conname = 'impound_payment_intents_methods_chk' AND contype = 'c'
  `;
  assert.deepEqual(constraints.map(({ name, definition }) => ({
    name,
    definition: definition.replace(/\s+/g, " ").trim(),
  })), [{
    name: "impound_payment_intents_methods_chk",
    definition: "CHECK (((methods IS NOT NULL) AND (cardinality(methods) >= 1) AND (methods <@ ARRAY['pix'::text, 'credit_card'::text, 'debit_card'::text, 'boleto'::text])))",
  }]);
});

test("T-11-db boleto passa no CHECK, preserva os artefatos no markDone e fica fora da auditoria", async (t) => {
  const slug = "n8-boleto-" + randomUUID();
  const tenant = await prisma.tenant.create({ data: { name: slug, slug, modules: ["patios"] } });
  const [profile] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
    VALUES (${tenant.id}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT') RETURNING id
  `;
  const fixtureBranchId = await insertFilialSql(prisma, tenant.id);
  const [yard] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO yards (tenant_id, name, address, branch_id)
    VALUES (${tenant.id}::uuid, 'Pátio sintético', 'Endereço sintético', ${fixtureBranchId}::uuid) RETURNING id
  `;
  const [process] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes
      (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
       status, entered_at, frozen_at, custody_seq_head)
    VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, ${yard!.id}::uuid, 'Autoridade', true, 'Placa ilegível',
            'RELEASE_IN_PROGRESS', now() - interval '2 days', now(), 0)
    RETURNING id
  `;
  const processId = process!.id;
  const connection = await prisma.providerConnection.create({ data: {
    tenant_id: tenant.id, provider: "stripe", kind: "payment", environment: "sandbox",
    label: "Stripe teste", status: "active", created_by: randomUUID(),
  } });
  const [intent] = await prisma.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_payment_intents
      (tenant_id, process_id, amount, methods, payer_name, payer_document, provider, payment_connection_id, expires_at, settled_charge_ids)
    VALUES (${tenant.id}::uuid, ${processId}::uuid, 100, ARRAY['boleto']::text[], 'Pagador Sintético',
            '52998224725', 'stripe', ${connection.id}::uuid, now() + interval '1 day', ARRAY[]::uuid[])
    RETURNING id
  `;
  const intentId = intent!.id;
  await assert.rejects(prisma.$executeRaw`
    UPDATE impound_payment_intents SET methods = ARRAY['other']::text[]
    WHERE tenant_id = ${tenant.id}::uuid AND id = ${intentId}::uuid
  `, (error) => {
    assert.ok(error instanceof Error);
    assert.equal(sqlStateOf(error), "23514", error.message);
    assert.match(error.message, /impound_payment_intents_methods_chk/);
    return true;
  });

  await prisma.billingProviderConfig.upsert({
    where: { provider: "stripe" },
    create: { provider: "stripe", kind: "payment", environment: "sandbox" },
    update: {},
  });
  const now = new Date();
  const [tariff] = await prisma.$queryRaw<Array<{ id: string; created_at: Date }>>`
    INSERT INTO billing_provider_tariffs
      (provider, currency, payment_method, card_region, installment_count, fixed_fee_cents,
       percentage_rate_micros, calculation_rule, effective_from)
    VALUES ('stripe', 'BRL', 'boleto', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', ${now})
    RETURNING id, created_at
  `;
  const snapshot = buildLedgerSnapshot({
    tenantId: tenant.id, yardId: yard!.id, intentId, operation: "charge:boleto",
    serviceDueCents: 10_000, platformMarginPercentage: "0", yardAmountCents: 8_000, managerAmountCents: 2_000,
    yardRecipientRef: "yard-test", managerRecipientRef: "manager-test", platformRecipientRef: "PLATFORM_MARGIN",
    tariff: {
      id: tariff!.id, provider: "stripe", currency: "BRL", paymentMethod: "boleto", cardRegion: "not_applicable",
      installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1",
      effectiveFrom: now, createdAt: tariff!.created_at, createdBy: null,
    },
    chargeBusinessAt: now, createdBy: null,
  });
  await prisma.$transaction((tx) => writeLedgerInTx(tx, snapshot));
  const repo = new PrismaPatioChargeRepository(prisma);
  const [claimed] = await prisma.$queryRaw<Array<{ id: string; next_attempt_at: Date; lease_until: Date }>>`
    UPDATE patio_charge_outbox
    SET status = 'LEASED', attempts = 1, lease_until = now() + interval '1 minute'
    WHERE tenant_id = ${tenant.id}::uuid AND ledger_id = ${snapshot.id}::uuid
    RETURNING id, next_attempt_at, lease_until
  `;
  assert.ok(claimed);
  const row = {
    id: claimed.id, tenantId: tenant.id, ledgerId: snapshot.id,
    kind: "patio_charge_create", status: "LEASED", reference: snapshot.externalReference,
    attempts: 1, nextAttemptAt: claimed.next_attempt_at, leaseUntil: claimed.lease_until, lastErrorCode: null,
  } as const;

  const done = {
    providerChargeId: "cs_test_" + intentId,
    payUrl: "https://checkout.example.test/session",
    pixCopyPaste: "pix-sintetico",
    boletoLine: "linha-sintetica",
    boletoUrl: "https://boleto.example.test/guia",
  };
  assert.equal(await repo.markDone(row, leaseOf(row), done), true);
  const persisted = await prisma.$queryRaw<Array<Record<string, string | null>>>`
    SELECT external_charge_id, pay_url, pix_copy_paste, boleto_line, boleto_url
    FROM impound_payment_intents WHERE tenant_id = ${tenant.id}::uuid AND id = ${intentId}::uuid
  `;
  assert.deepEqual(persisted, [{
    external_charge_id: done.providerChargeId, pay_url: done.payUrl, pix_copy_paste: done.pixCopyPaste,
    boleto_line: done.boletoLine, boleto_url: done.boletoUrl,
  }]);

  const payments = new RlsPrismaImpoundPaymentRepository(prisma);
  const loaded = await payments.findById(tenant.id, intentId);
  assert.ok(loaded);
  assert.deepEqual(loaded.methods, ["boleto"]);
  assert.equal(loaded.boletoLine, done.boletoLine);
  assert.equal(loaded.boletoUrl, done.boletoUrl);

  const service = new ImpoundPaymentService(payments);
  t.mock.method(service, "create", async () => loaded);
  t.mock.method(JobQueue.prototype, "enqueue", async () => ({ id: randomUUID() }));
  const controller = new ImpoundPaymentController(async () => service);
  const response = await controller.create({
    params: { processId },
    tenantContext: { tenantId: tenant.id, roles: [], permissions: [] },
    header: () => undefined,
  } as unknown as Request);
  assert.equal(response.body.intent.boletoLine, done.boletoLine);
  assert.equal(response.body.intent.boletoUrl, done.boletoUrl);

  const audit = await prisma.auditLog.findFirstOrThrow({
    where: { tenant_id: tenant.id, entity_id: intentId, action: "impound_payment.created" },
  });
  const metadata = JSON.stringify(audit.metadata);
  for (const forbidden of ["boletoLine", "boletoUrl", "payUrl", done.boletoLine, done.boletoUrl, done.payUrl]) {
    assert.ok(!metadata.includes(forbidden), metadata);
  }
});
