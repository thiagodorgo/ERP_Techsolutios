import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { PrismaManualSettlementStore } from "../src/modules/charging/charge-prisma.repository.js";
import type { ManualSettlementReceiptV2 } from "../src/modules/charging/charge.types.js";

async function fixtures(tx: Prisma.TransactionClient) {
  const id = async (query: Prisma.Sql) => (await tx.$queryRaw<{ id: string }[]>(query))[0]!.id;
  const slug = randomUUID();
  const tenantId = await id(Prisma.sql`INSERT INTO tenants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`);
  await setTenantRlsContext(tx, tenantId);
  const accountId = await id(Prisma.sql`
    INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id
  `);
  const profileId = await id(Prisma.sql`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
    VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
  `);
  const processId = await id(Prisma.sql`
    INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status)
    VALUES (${tenantId}::uuid, ${profileId}::uuid, 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY')
    RETURNING id
  `);
  const connectionId = await id(Prisma.sql`
    INSERT INTO payment_connections (tenant_id, provider, scope, methods)
    VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
  `);
  await tx.$executeRaw`
    INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
    VALUES (${connectionId}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
  `;
  const actorUserId = randomUUID();
  const paymentIntentId = await id(Prisma.sql`
    INSERT INTO impound_payment_intents
      (tenant_id, process_id, status, amount, methods, payer_name, payer_document, provider, payment_connection_id,
       expires_at, settled_charge_ids, applied_amount, paid_amount, created_by)
    VALUES (${tenantId}::uuid, ${processId}::uuid, 'settled', 10, ARRAY['pix'], 'Pagador', '00000000000', 'stripe',
      ${connectionId}::uuid, now(), ARRAY[]::uuid[], 10, 10, ${actorUserId}::uuid)
    RETURNING id
  `);
  const paidAt = new Date("2027-01-31T23:40:00Z");
  const postingDate = "2027-02-01";
  const receiptId = await id(Prisma.sql`
    INSERT INTO impound_payment_receipts
      (tenant_id, intent_id, provider, external_charge_id, provider_payment_intent_id,
       gross_cents, service_cents, provider_paid_at, applied_service_cents, origin_account_id)
    VALUES (${tenantId}::uuid, ${paymentIntentId}::uuid, 'stripe', ${"ch_" + slug}, ${"pi_" + slug},
      1000, 1000, ${paidAt}, 1000, ${accountId}::uuid)
    RETURNING id
  `);
  const titleId = await id(Prisma.sql`
    INSERT INTO financial_titles
      (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
       paid_amount, status, competencia, created_by, updated_by)
    VALUES (${tenantId}::uuid, 'receivable', 'other', 'Pagador', 10, 'BRL', ${postingDate}::date,
      ${postingDate}::date, 10, 'paid', '2027-02', ${actorUserId}::uuid, ${actorUserId}::uuid)
    RETURNING id
  `);
  const entryId = await id(Prisma.sql`
    INSERT INTO financial_entries
      (tenant_id, account_id, direction, amount, payment_method, occurred_at, competencia, created_by, updated_by)
    VALUES (${tenantId}::uuid, ${accountId}::uuid, 'in', 10, 'pix', '2027-02-01 03:00Z', '2027-02',
      ${actorUserId}::uuid, ${actorUserId}::uuid)
    RETURNING id
  `);
  return { tenantId, processId, accountId, titleId, entryId, actorUserId, paidAt, postingDate, paymentIntentId, receiptId };
}

const databaseUrl = process.env.DATABASE_URL;
test("n9-onlmiolo-db · Prisma grava e relê origem, intenção e retrato de cada canal", {
  skip: databaseUrl ? false : "Defina DATABASE_URL para a suíte PostgreSQL.",
}, async () => {
  assert.ok(databaseUrl);
  const prisma = createPrismaClient(databaseUrl);
  const rollback = new Error("Descartar a massa do teste");
  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const { paymentIntentId, receiptId, postingDate, ...data } = await fixtures(tx);
      const store = new PrismaManualSettlementStore(tx);
      const counterId = randomUUID();
      const onlineId = randomUUID();
      const snapshot: ManualSettlementReceiptV2 = {
        version: 2,
        settlementId: counterId, processId: data.processId, titleId: data.titleId, entryId: data.entryId,
        accountId: data.accountId, paymentMethod: "pix", amount: "10.00", currency: "BRL",
        partyName: "Pagador", issuedAt: data.paidAt.toISOString(), paidAt: data.paidAt.toISOString(),
        lines: [], settledTotal: "10.00", settledCount: 0, estornoCount: 0, chargeIds: [],
        letterhead: {
          branchId: null, logoAttachmentId: null, legalName: null, street: null, number: null,
          district: null, city: null, state: null, phone: null, email: null, cnpj: null,
        },
        payer: { role: null, name: "Pagador", documentType: null, document: null },
        entry: { date: null, time: null, timezone: "America/Sao_Paulo" },
        call: { origin: "Autoridade", removalDocumentNumber: null },
        vehicle: { type: null, plate: null, brand: null, model: null, color: null, chassis: null, renavam: null },
        billingPeriod: { start: null, end: null },
      };
      const common = {
        ...data, requestFingerprint: "a".repeat(64), paymentMethod: "pix",
        amount: "10.00", lines: [], createdBy: data.actorUserId, createdAt: data.paidAt,
      };
      const counter = await store.insert({ ...common, id: counterId, clientActionId: randomUUID(), receipt: snapshot });
      const online = await store.insert({
        ...common, id: onlineId, clientActionId: `online:${receiptId}:1`,
        origin: "online", paymentIntentId, receiptId, actNumber: 1, postingDate,
        receipt: { ...snapshot, settlementId: onlineId, origin: "online" },
      });
      assert.equal(counter.origin, "counter");
      assert.equal(counter.paymentIntentId, null);
      assert.equal(counter.postingDate, null);
      assert.deepEqual(counter.receipt, snapshot);
      assert.equal(Object.hasOwn(counter.receipt, "origin"), false);
      assert.equal(online.origin, "online");
      assert.equal(online.paymentIntentId, paymentIntentId);
      assert.equal(online.receiptId, receiptId);
      assert.equal(online.actNumber, 1);
      assert.equal(online.postingDate, postingDate);
      assert.deepEqual(online.receipt, { ...snapshot, settlementId: onlineId, origin: "online" });
      for (const act of [counter, online]) {
        assert.deepEqual(await store.findById(data.tenantId, act.id), act);
        assert.deepEqual(await store.findByAction(data.tenantId, data.actorUserId, act.clientActionId), act);
      }
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await prisma.$disconnect();
  }
});