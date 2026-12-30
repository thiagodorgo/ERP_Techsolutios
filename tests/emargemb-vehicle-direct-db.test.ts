import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { withTenantRls } from "../src/database/rls.js";
import { createVehicleConnectBindingStore } from "../src/modules/impound-payments/vehicle-connect.prisma.js";
import { createVehicleDirectDispatchStore, reserveVehicleDirectChargeInTx } from "../src/modules/impound-payments/vehicle-direct-charge.prisma.js";
import { dispatchVehicleDirectCharge } from "../src/modules/impound-payments/vehicle-direct-charge.service.js";
import express from "express";
import { createVehicleConnectNoticeRouter } from "../src/modules/impound-payments/vehicle-connect-notice.http.js";
import { createVehicleConnectInbox, recordVehicleMarginFeeEvidence } from "../src/modules/impound-payments/vehicle-connect-notice.prisma.js";
import { recordVehicleMarginInTx } from "../src/modules/impound-payments/vehicle-margin-ledger.prisma.js";
import { dispatchVehicleMarginReturn } from "../src/modules/impound-payments/vehicle-margin-adjustment.service.js";
import { createVehicleMarginReturnStore, recordVehicleMarginReversalInTx } from "../src/modules/impound-payments/vehicle-margin-adjustment.prisma.js";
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
    // CHECK de coluna que cita mais de uma coluna recebe do PostgreSQL o nome <tabela>_check.
    const sums = await db.$queryRaw<{ name: string; expr: string }[]>`
      SELECT c.conname AS name, regexp_replace(pg_get_expr(c.conbin, c.conrelid), '[()[:space:]]', '', 'g') AS expr
      FROM pg_constraint c
      WHERE c.conrelid = 'public.vehicle_direct_charge_attempts'::regclass
        AND c.conname = 'vehicle_direct_charge_attempts_check'
    `;
    assert.deepEqual(sums, [{
      name: "vehicle_direct_charge_attempts_check",
      expr: "amount_cents=service_cents+margin_cents+fee_cents",
    }]);
  } finally {
    await db.$disconnect();
  }
});

test("T-8-db e T-9-db · fila retoma o envio e rota de aviso persiste antes de responder", async (t) => {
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
    const chargeId = `ch_${tenant.id.replaceAll("-", "")}`;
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

    await t.test("T-9-db · aviso validado é persistido uma vez; fee só disponível conta", async () => {
      const inbox = createVehicleConnectInbox(db, async () => [tenant.id]);
      const app = express();
      app.use("/notice", createVehicleConnectNoticeRouter(inbox, async (body, signature) =>
        signature === "fixture" && Buffer.from(body).toString("utf8") === " {}"
          ? { environment: "test", accountId, id: "evt_Exemplo", objectId: "pi_Exemplo",
            destination: "connected", kind: "payment_intent.succeeded" }
          : null, { environment: "test", kind: "connected" }));
      const server = app.listen(0, "127.0.0.1");
      try {
        await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const post = (body: string) => fetch(`http://127.0.0.1:${address.port}/notice`, {
          method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": "fixture" },
        });
        assert.equal((await post("{}")).status, 400);
        assert.equal((await post(" {}")).status, 202);
        assert.equal((await post(" {}")).status, 202);
        await withTenantRls(db, tenant.id, async tx => {
          assert.deepEqual(await tx.$queryRaw`
            SELECT event_id, state FROM vehicle_connect_notice_inbox WHERE tenant_id = ${tenant.id}::uuid
          `, [{ event_id: "evt_Exemplo", state: "pending" }]);
          const fee = { accountId, environment: "test", chargeId, feeId: "fee_Exemplo",
            amountCents: 250, refundedCents: 0, currency: "brl", balanceTransactionId: "txn_Exemplo" } as const;
          const evidence = { attempt, chargeId: fee.chargeId, netMarginCents: 250, observedAt: now };
          assert.equal((await recordVehicleMarginFeeEvidence(tx, { ...evidence, fee: null })).state, "pending");
          assert.equal((await recordVehicleMarginFeeEvidence(tx, { ...evidence, fee: { ...fee, balanceStatus: "pending" } })).state, "pending");
          for (const _ of [1, 2]) {
            assert.equal((await recordVehicleMarginFeeEvidence(tx, { ...evidence, fee: { ...fee, balanceStatus: "available" } })).state, "received");
          }
          assert.deepEqual(await tx.$queryRaw`
            SELECT available, observed_cents FROM vehicle_margin_fee_evidence WHERE tenant_id = ${tenant.id}::uuid ORDER BY available
          `, [{ available: false, observed_cents: 250n }, { available: true, observed_cents: 250n }]);
        });
      } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    });

    await t.test("T-9-db e T-10-db · livro atômico, devolução externa parcial e perda posterior abatida uma vez", async () => {
      const receiptId = randomUUID();
      const settlement = { tenantId: tenant.id, intentId: intent.id, receiptId, installment: 1, appliedCents: 10000,
        postingMonth: "2027-01" };
      const register = () => withTenantRls(db, tenant.id, async tx => {
        await tx.impoundPaymentReceipt.create({ data: {
          tenant_id: tenant.id, id: receiptId, intent_id: intent.id, provider: "stripe", external_charge_id: chargeId,
          provider_payment_intent_id: "pi_Exemplo", gross_cents: 10350n, service_cents: 10000n, applied_service_cents: 10000n,
          held_service_cents: 0n, refunded_service_cents: 0n, provider_paid_at: now, is_duplicate: false,
        } });
        await recordVehicleMarginInTx(tx, settlement);
        throw new Error("falha do ato");
      });
      await assert.rejects(register(), { message: "falha do ato" });
      await withTenantRls(db, tenant.id, async tx => {
        assert.equal(await tx.impoundPaymentReceipt.count({ where: { tenant_id: tenant.id, id: receiptId } }), 0);
        assert.deepEqual(await tx.$queryRaw`
          SELECT id FROM vehicle_margin_ledger_entries WHERE tenant_id = ${tenant.id}::uuid
        `, []);
        await tx.impoundPaymentReceipt.create({ data: {
          tenant_id: tenant.id, id: receiptId, intent_id: intent.id, provider: "stripe", external_charge_id: chargeId,
          provider_payment_intent_id: "pi_Exemplo", gross_cents: 10350n, service_cents: 10000n, applied_service_cents: 10000n,
          held_service_cents: 0n, refunded_service_cents: 0n, provider_paid_at: now, is_duplicate: false,
        } });
        await recordVehicleMarginInTx(tx, settlement);
        await recordVehicleMarginInTx(tx, settlement);
        const context = { tenantId: tenant.id, receiptId, occurredAt: now, postingMonth: "2027-01" };
        const refund = { kind: "refund", route: "external", movementId: "re_primeiro", returnedServiceCents: 2000, externalProof: "comprovante_sintetico",
          feeReturn: { evidence: "comprovante_sintetico", feeAlreadyReturnedCents: 0 } } as const;
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: refund }), "adjust");
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: refund }), "replay");
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: { kind: "dispute_open", disputeId: "dp_ganha" } }), "reserve");
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: { kind: "dispute_won", disputeId: "dp_ganha" } }), "release");
        const lost = { kind: "dispute_lost", disputeId: "dp_perdida", movementId: "txn_debito",
          returnedServiceCents: 8000, unrecoverableFeeCents: 1800 } as const;
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: lost }), "await_open");
        assert.deepEqual(await tx.$queryRaw`
          SELECT phase FROM vehicle_margin_dispute_events
          WHERE tenant_id = ${tenant.id}::uuid AND provider_dispute_id = 'dp_perdida'
        `, [{ phase: "loss_pending" }]);
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: { kind: "dispute_open", disputeId: "dp_perdida" } }), "adjust");
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: lost }), "replay");
        assert.deepEqual(await tx.$queryRaw`
          SELECT amount_cents, dispatch_state FROM vehicle_margin_return_requests
          WHERE tenant_id = ${tenant.id}::uuid AND economic_id = 'txn_debito'
        `, [{ amount_cents: 200n, dispatch_state: "awaiting_evidence" }]);
        const confirmed = { ...lost, feeReturn: { evidence: "confirmacao_provedor", feeAlreadyReturnedCents: 12 } };
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: confirmed }), "completed");
        assert.equal(await recordVehicleMarginReversalInTx(tx, { ...context, request: confirmed }), "replay");
        assert.deepEqual(await tx.$queryRaw`
          SELECT base_cents, margin_cents, fee_cents FROM vehicle_margin_ledger_entries
          WHERE tenant_id = ${tenant.id}::uuid ORDER BY base_cents DESC
        `, [{ base_cents: 10000n, margin_cents: 250n, fee_cents: 100n },
          { base_cents: -2000n, margin_cents: -50n, fee_cents: 0n }, { base_cents: -8000n, margin_cents: -200n, fee_cents: 0n }]);
        assert.deepEqual(await tx.$queryRaw`
          SELECT economic_id, amount_cents, channel, provider_returned_cents, return_evidence, dispatch_state
          FROM vehicle_margin_return_requests WHERE tenant_id = ${tenant.id}::uuid ORDER BY economic_id
        `, [
          { economic_id: "re_primeiro", amount_cents: 50n, channel: "separate_fee", provider_returned_cents: null,
            return_evidence: null, dispatch_state: "ready" },
          { economic_id: "txn_debito", amount_cents: 200n, channel: "separate_fee", provider_returned_cents: 12n,
            return_evidence: "confirmacao_provedor", dispatch_state: "ready" },
        ]);
        assert.deepEqual(await tx.$queryRaw`
          SELECT company_fee_cents FROM vehicle_margin_dispute_events
          WHERE tenant_id = ${tenant.id}::uuid AND phase = 'lost'
        `, [{ company_fee_cents: 1800n }]);
      });
      await assert.rejects(withTenantRls(db, tenant.id, tx => tx.$executeRaw`
        INSERT INTO vehicle_margin_ledger_entries (
          tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
          base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents,
          modality, evidence, adjustment_of_entry_id, adjustment_event_ref, payment_receipt_id
        )
        SELECT tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
          0, rate_id, rate_version, rate_percent, -1, 0, -1, 'direct_charge_reversal', '{}', id, 're_excesso', payment_receipt_id
        FROM vehicle_margin_ledger_entries WHERE tenant_id = ${tenant.id}::uuid AND adjustment_of_entry_id IS NULL
      `), /vehicle_margin_reversal_limit/);
      const returns = createVehicleMarginReturnStore(db);
      const command = { tenantId: tenant.id, receiptId, economicId: "re_primeiro" };
      const provider = {
        async create(request: NonNullable<Awaited<ReturnType<typeof returns.claim>>>) {
          assert.equal(request.channel, "separate_fee");
          const dispute = request.economicId === "txn_debito";
          assert.equal(request.amountCents, dispute ? 188 : 50);
          assert.equal(request.evidence, dispute ? "confirmacao_provedor" : "comprovante_sintetico");
          return { id: dispute ? "fr_Perda" : "fr_Exemplo", accountId, environment: "test", feeId: request.providerFeeId,
            economicId: request.economicId, amountCents: request.amountCents, currency: "brl" } as const;
        },
        async find() { throw new Error("não há tentativa incerta"); },
      };
      assert.equal(await dispatchVehicleMarginReturn(returns, null, command), "idle");
      assert.equal(await dispatchVehicleMarginReturn(returns, provider, command), "sent");
      assert.equal(await dispatchVehicleMarginReturn(returns, provider, command), "idle");
      const disputeCommand = { ...command, economicId: "txn_debito" };
      assert.equal(await dispatchVehicleMarginReturn(returns, provider, disputeCommand), "sent");
      assert.equal(await dispatchVehicleMarginReturn(returns, provider, disputeCommand), "idle");
      await assert.rejects(withTenantRls(db, tenant.id, tx => tx.$executeRaw`
        UPDATE vehicle_margin_return_requests SET return_evidence = 'prova_diferente'
        WHERE tenant_id = ${tenant.id}::uuid AND receipt_id = ${receiptId}::uuid AND economic_id = 'txn_debito'
      `), /vehicle_margin_return_evidence_immutable/);
    });
  } finally {
    await db.$disconnect();
  }
});
