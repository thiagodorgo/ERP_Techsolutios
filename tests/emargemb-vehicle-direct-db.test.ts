import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { withTenantRls } from "../src/database/rls.js";
import { createVehicleConnectBindingStore } from "../src/modules/impound-payments/vehicle-connect.prisma.js";
import { createVehicleDirectDispatchStore, reserveVehicleDirectChargeInTx } from "../src/modules/impound-payments/vehicle-direct-charge.prisma.js";
import { dispatchVehicleDirectCharge } from "../src/modules/impound-payments/vehicle-direct-charge.service.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import { createCensusPrismaClient } from "./helpers/census-db.js";

test("T-8-db · fila tem uma tentativa por operação e limite exato de soma", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatória no backend-postgres");
  const db = createCensusPrismaClient(databaseUrl);
  try {
    const keys = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
        'vehicle_direct_charge_attempts_create_version_key', 'vehicle_direct_charge_outbox_pkey'
      )
      ORDER BY indexname
    `;
    assert.deepEqual(keys, [
      {
        indexname: "vehicle_direct_charge_attempts_create_version_key",
        indexdef: "CREATE UNIQUE INDEX vehicle_direct_charge_attempts_create_version_key ON public.vehicle_direct_charge_attempts USING btree (tenant_id, intent_id, version, operation)",
      },
      {
        indexname: "vehicle_direct_charge_outbox_pkey",
        indexdef: "CREATE UNIQUE INDEX vehicle_direct_charge_outbox_pkey ON public.vehicle_direct_charge_outbox USING btree (tenant_id, attempt_id)",
      },
    ]);
    const sums = await db.$queryRaw<{ name: string; expr: string }[]>`
      SELECT c.conname AS name, regexp_replace(pg_get_expr(c.conbin, c.conrelid), '[()[:space:]]', '', 'g') AS expr
      FROM pg_constraint c
      WHERE c.conrelid = 'public.vehicle_direct_charge_attempts'::regclass
        AND c.conname = 'vehicle_direct_charge_attempts_amount_cents_check'
    `;
    assert.deepEqual(sums, [{
      name: "vehicle_direct_charge_attempts_amount_cents_check",
      expr: "amount_cents=service_cents+margin_cents+fee_cents",
    }]);
  } finally {
    await db.$disconnect();
  }
});

test("T-8-db · reservar e enfileirar são um único ato; o tempo esgotado não reenvia", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatória no backend-postgres");
  const db = createCensusPrismaClient(databaseUrl);
  const issuedAt = new Date("2027-01-01T12:00:00Z");
  const expiresAt = new Date("2027-01-01T13:00:00Z");
  const now = new Date("2027-01-01T12:05:00Z");
  const rateAt = new Date("2026-12-31T12:00:00Z");
  try {
    const tenant = await db.tenant.create({ data: { name: "Empresa de prova", slug: `direct-${randomUUID()}`, modules: ["patios"] } });
    const scope = { tenantId: tenant.id, environment: "test" } as const;
    const actorUserId = randomUUID();
    const intent = await withTenantRls(db, tenant.id, async (tx) => {
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT",
      } });
      const branchId = await insertFilialSql(tx, tenant.id);
      const [yard] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO yards (tenant_id, branch_id, name, address)
        VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Pátio de prova', 'Endereço sintético') RETURNING id
      `;
      const [process] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO impound_processes (
          tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
          status, entered_at, frozen_at, custody_seq_head, yard_id
        ) VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Placa ilegível',
          'RELEASE_IN_PROGRESS', ${rateAt}, ${rateAt}, 0, ${yard!.id}::uuid)
        RETURNING id
      `;
      const connection = await tx.providerConnection.create({ data: {
        tenant_id: tenant.id, kind: "payment", provider: "stripe", environment: "sandbox",
        label: "Stripe teste", status: "active", created_by: actorUserId,
      } });
      await tx.platformPayoutShareRate.create({ data: {
        tenant_id: tenant.id, version: 1, rate_percent: "2.500000", status: "ACTIVE",
        effective_from: rateAt, contract_approved_at: rateAt, contract_approved_by: actorUserId,
        created_by: actorUserId, updated_by: actorUserId, reason: "Cadastro de prova",
      } });
      const [guide] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO impound_payment_intents (
          tenant_id, process_id, amount, methods, payer_name, payer_document, provider, payment_connection_id,
          created_at, expires_at, settled_charge_ids
        ) VALUES (
          ${tenant.id}::uuid, ${process!.id}::uuid, 100, ARRAY['pix'], 'Pagador Exemplo', '00000000000', 'stripe',
          ${connection.id}::uuid, ${issuedAt}, ${expiresAt}, ARRAY[]::uuid[]
        ) RETURNING id
      `;
      return guide!;
    });
    const accountId = `acct_${tenant.id.replaceAll("-", "")}`;
    const bindings = createVehicleConnectBindingStore(db);
    await bindings.change(scope, {
      kind: "confirm", expectedVersion: 0, actorUserId, credentialVersion: "teste",
      observation: { ...scope, accountId, ownershipConfirmed: true, country: "BR", currency: "brl",
        chargesEnabled: true, payoutsEnabled: true, requirementsPending: false, methods: ["pix"] },
    });
    const release = { credentialVersion: "teste", homologatedMethods: ["pix"] } as const;
    await bindings.change(scope, { ...release, kind: "enable", expectedVersion: 1, actorUserId, platformEnabled: true, methods: ["pix"] });
    const input = {
      ...scope, intentId: intent.id, expectedVersion: 0, method: "pix", now, release,
      quote: { id: "cotacao-1", amountCents: 10350, feeCents: 100, currency: "BRL", processingPaidBy: "connected_account", expiresAt },
    } as const;

    await assert.rejects(withTenantRls(db, tenant.id, async (tx) => {
      await reserveVehicleDirectChargeInTx(tx, input);
      throw new Error("interromper a transação");
    }), { message: "interromper a transação" });
    const register = () => withTenantRls(db, tenant.id, (tx) => reserveVehicleDirectChargeInTx(tx, input));
    const attempt = await register();
    await assert.rejects(register(), { code: "attempt_conflict" });
    const store = createVehicleDirectDispatchStore(db);
    const calls: string[] = [];
    const port = {
      async create(request: { options: { stripeAccount: string } }) {
        calls.push(request.options.stripeAccount);
        throw new Error("tempo esgotado");
      },
      async find(request: { stripeAccount: string }) {
        calls.push(request.stripeAccount);
        return { status: "found", attemptId: attempt.id, providerIntentId: "pi_Exemplo", accountId, currency: "brl",
          amountCents: 10350, applicationFeeCents: 250 } as const;
      },
    };
    assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, null), "idle");
    assert.deepEqual(calls, []);
    assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, now, release), "uncertain");
    assert.equal(await dispatchVehicleDirectCharge(store, port, scope, attempt.id, expiresAt, null), "sent");
    assert.deepEqual(calls, [accountId, accountId]);
    const rows = await withTenantRls(db, tenant.id, (tx) => tx.$queryRaw`
      SELECT state, provider_intent_id FROM vehicle_direct_charge_outbox WHERE tenant_id = ${tenant.id}::uuid
    `);
    assert.deepEqual(rows, [{ state: "sent", provider_intent_id: "pi_Exemplo" }]);
  } finally {
    await db.$disconnect();
  }
});
