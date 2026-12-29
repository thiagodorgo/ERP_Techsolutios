import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { runImpoundPaymentExpiry } from "../src/modules/impound-payments/impound-payment.expiry.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } from "../src/modules/impound-payments/impound-payment.service.js";
import { PAYMENT_METHODS } from "../src/modules/impound-payments/impound-payment.types.js";
import { PrismaProviderTariffRepository } from "../src/modules/subscription-billing/providers/provider-tariff.prisma.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

const url = process.env.DATABASE_URL;

test("N9-TDB · cobrança nova exige conta apta e saldo retido impede retirada", {
  skip: url ? false : "Defina DATABASE_URL para a suíte -db.",
}, async () => {
  const db = createPrismaClient(url!);
  try {
    const slug = `n9-onlconta-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug } });
    const tenantId = tenant.id;
    const user = await db.user.create({ data: { tenant_id: tenantId, name: slug, email: `${slug}@example.invalid` } });
    const actor = { tenantId, userId: user.id, roles: [], permissions: [] };
    await db.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const branch = await db.branch.create({ data: { tenant_id: tenantId, name: slug, code: slug } });
    const [profile] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenantId}::uuid, ${slug}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    assert.ok(profile);
    const account = await db.financialAccount.create({ data: { tenant_id: tenantId, name: slug } });
    const newYard = (name: string, financialAccountId?: string) => db.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name, address: "Rua de teste", active: false, financial_account_id: financialAccountId },
    });
    const newProcess = async (yardId: string) => {
      const [process] = await db.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head, yard_id)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS',
                now() - interval '3 days', now(), 0, NULL, ${yardId}::uuid) RETURNING id
      `;
      assert.ok(process);
      await db.$executeRaw`INSERT INTO impound_releases (tenant_id, process_id) VALUES (${tenantId}::uuid, ${process.id}::uuid)`;
      return process.id;
    };

    let now = new Date();
    await db.billingProviderConfig.upsert({
      where: { provider: "stripe" },
      create: { provider: "stripe", kind: "payment", environment: "sandbox" },
      update: {},
    });
    const tariff = await new PrismaProviderTariffRepository(db).create({
      provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable",
      installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
      calculationRule: "gross_up_minimum_net_v1", effectiveFrom: now, createdBy: null,
    });
    const paymentRepository = new RlsPrismaImpoundPaymentRepository(db);
    const connectionId = await seedPaymentProviderConnection(db, tenantId, "stripe");
    const payments = new ImpoundPaymentService(
      paymentRepository,
      { resolve: async () => ({
        ok: true, account: { scope: "organization", connectionId, ownerTenantId: tenantId },
        provider: "stripe", methods: PAYMENT_METHODS,
      }) },
      { isEnabled: async () => true },
      () => now,
      ORGANIZATION_SCOPE_READER,
      { get: async () => ({}) },
      {
        resolve: async ({ yardId, serviceDueCents, at }) => {
          const yardAmountCents = Math.floor(serviceDueCents / 2);
          return {
            ok: true,
            value: {
              yardId, serviceDueCents, platformMarginPercentage: "0", yardAmountCents, managerAmountCents: serviceDueCents - yardAmountCents,
              yardRecipientRef: "yard:test", managerRecipientRef: "manager:test", platformRecipientRef: "PLATFORM_MARGIN",
              tariff, chargeBusinessAt: at,
            },
          };
        },
      },
    );
    const chargeYard = await newYard("Pátio da cobrança");
    const chargeProcessId = await newProcess(chargeYard.id);
    await db.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, unit_amount, total_amount)
      VALUES (${tenantId}::uuid, ${chargeProcessId}::uuid, 'REMOVAL', 100, 100)
    `;
    const createPayment = (methods = ["pix"]) => payments.create(actor, chargeProcessId, {
      payerName: "Pessoa Teste", payerDocument: "529.982.247-25", methods, clientActionId: randomUUID(),
    });
    const unavailable = {
      statusCode: 422, code: "ONLINE_PAYMENT_UNAVAILABLE", reason: "yard_account_missing",
      message: "A conta financeira do pátio precisa estar apta a receber pagamentos on-line.",
    };
    await assert.rejects(createPayment, unavailable);
    const inactiveAccount = await db.financialAccount.create({
      data: { tenant_id: tenantId, name: `${slug}-inativa`, is_active: false, status: "inactive" },
    });
    await db.yard.update({ where: { id: chargeYard.id }, data: { financial_account_id: inactiveAccount.id } });
    await assert.rejects(createPayment, unavailable);
    const wrongCurrencyAccount = await db.financialAccount.create({
      data: { tenant_id: tenantId, name: `${slug}-usd`, currency: "USD" },
    });
    await db.yard.update({ where: { id: chargeYard.id }, data: { financial_account_id: wrongCurrencyAccount.id } });
    await assert.rejects(createPayment, unavailable);
    assert.equal(await db.impoundPaymentIntent.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await db.impoundPaymentRef.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await db.patioChargeOutbox.count({ where: { tenant_id: tenantId } }), 0);

    const yardService = new YardService(new RlsPrismaYardRepository(db), ORGANIZATION_SCOPE_READER);
    await db.yard.update({ where: { id: chargeYard.id }, data: { financial_account_id: account.id } });
    await yardService.update(actor, chargeYard.id, { active: true });
    await assert.rejects(yardService.update(actor, chargeYard.id, { financial_account_id: null }), {
      statusCode: 422, code: "YARD_INCOMPLETE", reason: "yard_incomplete",
    });

    await assert.rejects(() => createPayment(["debit_card"]), {
      statusCode: 422, code: "ONLINE_PAYMENT_UNAVAILABLE", reason: "payment_methods_insufficient",
    });
    const first = await createPayment();
    assert.equal(first.status, "pending");

    now = first.expiresAt;
    await runImpoundPaymentExpiry({
      repo: paymentRepository,
      resolvePort: async () => { throw new Error("Intenção sem despacho não precisa do provedor."); },
    }, tenantId, now);
    const expired = await paymentRepository.findById(tenantId, first.id);
    assert.equal(expired?.status, "cancelled");
    assert.equal(expired?.cancelReason, "expire");

    await db.financialAccount.update({ where: { id: account.id }, data: { is_active: false } });
    await assert.rejects(createPayment, unavailable);
    await db.financialAccount.update({ where: { id: account.id }, data: { is_active: true } });

    const results = await Promise.allSettled([createPayment(), createPayment()]);
    const created = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    const rejected = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    assert.equal(created.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].statusCode, 409);
    assert.equal(rejected[0].reason, "payment_already_pending");
    assert.notEqual(created[0]?.id, first.id);
    assert.equal(created[0]?.status, "pending");
    assert.equal(await db.impoundPaymentIntent.count({ where: { tenant_id: tenantId, process_id: chargeProcessId } }), 2);
    assert.equal(await db.impoundPaymentRef.count({ where: { tenant_id: tenantId } }), 2);
    assert.equal(await db.patioChargeOutbox.count({ where: { tenant_id: tenantId, status: "PENDING" } }), 1);
    assert.equal(await db.patioChargeOutbox.count({ where: { tenant_id: tenantId, status: "FAILED" } }), 1);

    for (const status of ["pending", "settled"] as const) {
      const yard = await newYard(`Pátio ${status}`, account.id);
      const processId = await newProcess(yard.id);
      const settled = status === "settled";
      const intent = await db.impoundPaymentIntent.create({
        data: {
          tenant_id: tenantId, process_id: processId, status, amount: 100,
          paid_amount: settled ? 110 : 0, applied_amount: settled ? 100 : 0,
          held_amount: settled ? 10 : 0, held_reason: settled ? "overpayment" : null,
          methods: ["pix"], payer_name: "Pessoa Teste", payer_document: "52998224725", provider: "stripe",
          payment_connection_id: connectionId, expires_at: new Date("2099-01-01"), settled_charge_ids: [],
        },
      });
      const remove = () => yardService.update(actor, yard.id, { financialAccountId: null });
      await assert.rejects(remove, { statusCode: 409, code: "YARD_ACCOUNT_IN_USE", reason: "yard_account_in_use" });
      assert.equal((await yardService.get(actor, yard.id)).financialAccountId, account.id);
      if (settled) {
        await db.impoundPaymentIntent.update({
          where: { id: intent.id }, data: { held_amount: 0, refunded_amount: 10, held_reason: null },
        });
        assert.equal((await remove()).financialAccountId, undefined);
      }
    }
  } finally {
    await db.$disconnect();
  }
});
