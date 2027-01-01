import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner, RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { applyOnlinePayment } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { buildPrismaImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { PrismaPortalAccessLogRepository, signOwnerSession } from "../src/modules/portal-shared/index.js";
import { localDateStr } from "../src/utils/local-calendar.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
type Client = ReturnType<typeof createPrismaClient>;

async function seedPayment(db: Client, amount: number, document: string) {
  const marker = randomUUID();
  const tenant = await db.tenant.create({ data: { name: "Organização sintética", slug: marker } });
  const tenantId = tenant.id;
  return withTenantRls(db, tenantId, async tx => {
    const branch = await insertFilialSql(tx, tenantId);
    const account = await tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Conta do pátio" } });
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id)
      VALUES (${tenantId}::uuid, ${branch}::uuid, 'Pátio', 'Rua de teste', ${account.id}::uuid) RETURNING id
    `;
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
    } });
    const order = await tx.workOrder.create({ data: {
      tenant_id: tenantId, yard_id: yard.id, code: "OS-PAGAMENTO-SINTETICO", title: "Ordem sintética",
    } });
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, service_order_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${order.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade sintética', true,
        'Placa ilegível', 'RELEASE_IN_PROGRESS', now() - interval '3 days', now()) RETURNING id
    `;
    await tx.$executeRaw`INSERT INTO impound_releases (tenant_id, process_id) VALUES (${tenantId}::uuid, ${process.id}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, unit_amount, total_amount)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', ${amount}::numeric, ${amount}::numeric)
    `;
    const party = await tx.party.create({ data: {
      tenant_id: tenantId, kind: "PERSON", display_name: "Pagador sintético", document_type: "CPF",
      document_key: document, identity_confidence: "CONFIRMED",
    } });
    const role = await tx.processPartyRole.create({ data: {
      tenant_id: tenantId, process_id: process.id, party_id: party.id, role: "PAYER", source: "portal",
      snapshot: { displayName: party.display_name, documentType: "CPF", documentKey: document, documents: [], contacts: [] },
    } });
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `;
    await tx.providerConnection.create({ data: {
      id: connection.id, tenant_id: tenantId, kind: "payment", provider: "stripe", environment: "sandbox",
      label: "Provedor sintético", status: "active", created_by: randomUUID(),
    } });
    return { tenantId, processId: process.id, principalId: role.id, connectionId: connection.id, document, amount };
  });
}

test("T-R1-D02 / T-R2-D03: projeção, intenção e confirmação pela rota em duas organizações", { skip: !databaseUrl }, async () => {
  const admin = createPrismaClient(databaseUrl!);
  const runtime = await createEphemeralRole(admin, databaseUrl!).catch(async error => { await admin.$disconnect(); throw error; });
  try {
    const db = runtime.client;
    assert.deepEqual(await db.$queryRaw`
      SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user
    `, [{ superuser: false, bypass: false }]);
    const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'impound_payment_intents'
        AND indexname IN ('impound_payment_intents_live_link_key','impound_payment_intents_public_action_key') ORDER BY indexname
    `;
    assert.deepEqual(indexes.map(row => row.indexdef.replace(/\s+/g, " ")), [
      "CREATE UNIQUE INDEX impound_payment_intents_live_link_key ON public.impound_payment_intents USING btree (tenant_id, process_id) WHERE (status = ANY (ARRAY['pending'::text, 'cancel_requested'::text]))",
      "CREATE UNIQUE INDEX impound_payment_intents_public_action_key ON public.impound_payment_intents USING btree (tenant_id, process_id, public_principal_id, client_action_id) WHERE (public_principal_id IS NOT NULL)",
    ]);
    const now = new Date();
    const effectiveFrom = new Date(now.getTime() - 60_000);
    const tariffId = randomUUID();
    await admin.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment" }, update: {} });
    await admin.$executeRaw`
      INSERT INTO billing_provider_tariffs
        (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES (${tariffId}::uuid, 'stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', ${effectiveFrom})
    `;
    const organizations = [await seedPayment(admin, 100, "11144477735"), await seedPayment(admin, 200, "52998224725")];
    const action = randomUUID();

    for (const ids of organizations) {
      const { tenantId, processId, principalId, connectionId } = ids;
      const ledgerTariff = {
        id: tariffId, provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable",
        installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1",
        effectiveFrom, createdBy: null, createdAt: now,
      } as const;
      const payments = await buildPrismaImpoundPaymentService(db, {
        gate: { isEnabled: async () => true }, clock: () => now,
        connections: { resolve: async () => ({ ok: true, provider: "stripe", methods: ["pix"],
          account: { scope: "organization", connectionId, ownerTenantId: tenantId } }) },
        ledgerInputs: { resolve: async request => ({ ok: true, value: {
          yardId: request.yardId, serviceDueCents: request.serviceDueCents, platformMarginPercentage: "2.5",
          yardAmountCents: request.serviceDueCents, managerAmountCents: 0, yardRecipientRef: "yard:fixture",
          managerRecipientRef: "manager:fixture", platformRecipientRef: "PLATFORM_MARGIN", chargeBusinessAt: now, tariff: ledgerTariff,
        } }) },
      });
      const charges = new ChargeService(new RlsPrismaChargeRepository(db), async () => undefined);
      const sessionSecret = "segredo-sintetico-do-portal-de-pagamento";
      const token = await signOwnerSession({ processId }, { secret: sessionSecret });
      const app = express();
      app.use(express.json());
      app.use("/portal/v1/owner", createOwnerPortalRouter(async () => { throw new Error("Serviço não financeiro chamado"); }, {
        tenantId, sessionSecret, logSecret: "segredo-sintetico-da-auditoria", now: () => +now,
        supportsPublicPix: true,
        resolvePayments: async () => payments, resolveCharges: async () => charges,
        resolveAudit: async () => new PrismaPortalAccessLogRepository(db),
      }));
      const server = app.listen(0, "127.0.0.1");
      const loopbackFetch = globalThis.fetch;
      try {
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        globalThis.fetch = () => { throw new Error("O provedor externo não deve ser chamado"); };
        const request = (path: string, body?: object) => loopbackFetch(`http://127.0.0.1:${address.port}/portal/v1/owner${path}`, {
          method: body ? "POST" : "GET",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}), redirect: "manual",
        });
        const snapshot = () => withTenantRls(db, tenantId, async tx => ({
          intents: await tx.impoundPaymentIntent.findMany({ where: { process_id: processId } }),
          refs: await tx.impoundPaymentRef.count({ where: { tenant_id: tenantId } }),
          queue: await tx.patioChargeOutbox.count({ where: { tenant_id: tenantId } }),
          ledgers: await tx.impoundPaymentLedger.findMany({ where: { tenant_id: tenantId } }),
          settlements: await tx.impoundManualSettlement.count({ where: { tenant_id: tenantId, process_id: processId } }),
        }));
        const initial = await snapshot();
        const projection = await request(`/payment-projection?asOf=${localDateStr(now, "America/Sao_Paulo")}`);
        assert.equal(projection.status, 200);
        const quote = (await projection.json()).data.methods.pix;
        assert.equal(quote.yardAmountLabel, `R$ ${ids.amount},00`);
        assert.equal(quote.totalPayableLabel, `R$ ${ids.amount + 1},00`);
        assert.deepEqual(await snapshot(), initial);
        // A-02: há diárias sem lançamento e sem tarifa para projetar. Amanhã recusa, sem repetir o valor de hoje e sem gravar.
        const tomorrow = new Date(Date.parse(`${localDateStr(now, "America/Sao_Paulo")}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        assert.equal((await request(`/payment-projection?asOf=${tomorrow}`)).status, 422);
        assert.deepEqual(await snapshot(), initial);

        const body = { client_action_id: action, method: "pix" };
        const [first, replay] = await Promise.all([request("/payment-intent", body), request("/payment-intent", body)]);
        assert.equal(first.status, 200);
        assert.equal(replay.status, 200);
        assert.deepEqual(await first.json(), await replay.json());
        const created = await snapshot();
        assert.equal(created.intents.length, 1);
        assert.equal(created.intents[0].public_principal_id, principalId);
        assert.equal(created.intents[0].payer_document, ids.document);
        assert.equal(created.intents[0].created_by, null);
        assert.equal(created.refs, 1);
        assert.equal(created.queue, 1);
        assert.equal(created.ledgers.length, 1);
        assert.equal((await request("/payment-intent", { ...body, method: "credit_card" })).status, 409);
        assert.deepEqual(await snapshot(), created);

        const before = await request("/payment-intent?paid=true");
        assert.equal((await before.json()).data.status, "pending");
        const intent = await payments.createOrReplayPublic({ tenantId, processId }, { method: "pix", clientActionId: action });
        const ledger = created.ledgers[0];
        const grossCents = ids.amount * 100 + 100;
        const chargeId = `ch_${randomUUID()}`;
        const applied = await applyOnlinePayment(new PrismaSettlementUnitRunner(db), {
          tenantId, intentId: intent.id, provider: "stripe", reference: `patio:${intent.id}`,
          ledgerReference: ledger.external_reference, providerIntentId: `pi_${randomUUID()}`, chargeId, account: intent.account,
          grossCents, method: "pix", registeredAt: now,
          captures: [{ providerFactKey: chargeId, grossCents, occurredAt: now }],
        });
        assert.ok(applied.outcome === "applied" && applied.kind === "settled", JSON.stringify(applied));
        const confirmed = await request("/payment-intent");
        assert.equal(confirmed.status, 200);
        const { data } = await confirmed.json();
        assert.equal(data.status, "settled");
        assert.equal(data.paidAmountLabel, `R$ ${ids.amount + 1},00`);
        assert.deepEqual((await (await request("/payment-intent")).json()).data, data);
        assert.equal((await snapshot()).settlements, 1);
      } finally {
        globalThis.fetch = loopbackFetch;
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    }
  } finally {
    try { await runtime.drop(); } finally { await admin.$disconnect(); }
  }
});
