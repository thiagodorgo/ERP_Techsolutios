import "dotenv/config";

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import type {
  ChargeLookup,
  ChargeResult,
  ChargeStatus,
  ConnectionTestResult,
  CreateChargeInput,
  CustomerProfile,
  ExternalChargeCandidate,
  PaymentProviderPort,
  ProviderDescription,
  RegisterWebhookInput,
  RegisterWebhookResult,
  VerifyWebhookInput,
  VerifyWebhookResult,
} from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import type { ProviderTariff } from "../src/modules/subscription-billing/providers/provider-tariff.repository.js";
import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { writeLedgerInTx } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import * as jobs from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import { createChannelRuntime } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { createBillingDispatchOutboxJobHandler } from "../src/modules/subscription-billing/subscription-billing.jobs.js";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { env } from "../src/config/env.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/index.js";
import { resetVaultRuntimeForTests } from "../src/modules/subscription-billing/vault/vault.factory.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";

// B-LEG-M03-05 05b2 — o consumidor da fila `patio_charge_create` contra o Postgres REAL: o claim (SKIP LOCKED + posse), a
// chamada ao provedor dublado (sem rede) e o registro DONE + `provider_charge_id` no ledger + `external_charge_id` na
// intenção. A suíte roda no job backend-postgres ou em banco descartável indicado por DATABASE_URL.

const connectionString = process.env.DATABASE_URL;

class RecordingProvider implements PaymentProviderPort {
  readonly createCalls: CreateChargeInput[] = [];
  async ensureCustomer(profile: CustomerProfile): Promise<{ readonly customerId: string }> {
    return { customerId: `cus_${profile.document}` };
  }
  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    this.createCalls.push(input);
    return { chargeId: `cs_${input.externalReference}`, status: "pending" as ChargeStatus, payUrl: "https://checkout.example/test", pixCopyPaste: "pix-test" };
  }
  async getCharge(_chargeId: string): Promise<ChargeLookup> { throw new Error("not used"); }
  async listChargesByExternalReference(_ref: string): Promise<readonly ExternalChargeCandidate[]> { return []; }
  async cancelCharge(_chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> { throw new Error("not used"); }
  async refund(_chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> { throw new Error("not used"); }
  async registerWebhook(_input: RegisterWebhookInput): Promise<RegisterWebhookResult> { return { externalId: "whx" }; }
  async verifyWebhook(_input: VerifyWebhookInput): Promise<VerifyWebhookResult> { return { ok: false }; }
  async testConnection(): Promise<ConnectionTestResult> { return { ok: true }; }
  supportedMethods() { return ["pix", "credit_card", "debit_card", "boleto"] as const; }
  describe(): ProviderDescription { return { provider: "stripe", supportedMethods: ["pix", "credit_card", "debit_card", "boleto"], pendingHomologation: [], webhookRegistration: "manual" }; }
}

if (!connectionString) {
  test("B-LEG-M03-05b consumidor patio_charge_create exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  test("B-LEG-M03-05b job Prisma despacha pelo Stripe, mantém pagamento em conferência e libera intenção após expiração", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    const flags = env as { BILLING_PROVIDERS_ENABLED: boolean };
    const previousFlag = flags.BILLING_PROVIDERS_ENABLED;
    const previousPersistence = env.CORE_SAAS_PERSISTENCE;
    const previousVaultKey = env.BILLING_VAULT_KEY;
    const previousVaultVersion = env.BILLING_VAULT_KEY_VERSION;
    t.after(() => {
      flags.BILLING_PROVIDERS_ENABLED = previousFlag;
      env.CORE_SAAS_PERSISTENCE = previousPersistence;
      env.BILLING_VAULT_KEY = previousVaultKey;
      env.BILLING_VAULT_KEY_VERSION = previousVaultVersion;
      resetVaultRuntimeForTests();
    });
    env.CORE_SAAS_PERSISTENCE = "prisma";
    try {
      const marca = randomUUID().slice(0, 8);
      // ── semente mínima: organização + pátio + processo + tarifa + intenção + livro/outbox (via writeLedgerInTx) ──
      const tenant = await admin.tenant.create({ data: { name: `M0305b-consumer ${marca}`, slug: `m0305b-consumer-${marca}`, modules: ["patios"] } });
      const [profile] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
        tenant.id,
        `Perfil ${marca}`,
      );
      const branchId = await insertFilialSql(admin, tenant.id);
      const [yard] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
        "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua Sintética, 1') RETURNING id",
        tenant.id,
        branchId,
        `Pátio ${marca}`,
      );
      const insertProcess = () => admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head, yard_id)
         VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now() - interval '3 days', now(), 0, NULL, $3::uuid) RETURNING id`,
        tenant.id,
        profile!.id,
        yard!.id,
      );
      const [proc] = await insertProcess();
      await admin.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment", environment: "sandbox" }, update: {} });
      // Sempre no passado (2001 a 2024): tarifa que ainda não começou é recusada pelo livro.
      const effectiveFrom = new Date(Date.UTC(2001, 0, 1) + Math.floor(Math.random() * 750_000_000) * 1000);
      const [tariffRow] = await admin.$queryRawUnsafe<Array<{ id: string; created_at: Date }>>(
        `INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
         VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', $1) RETURNING id, created_at`,
        effectiveFrom,
      );
      const connectionId = randomUUID();
      await admin.providerConnection.create({ data: {
        id: connectionId, tenant_id: tenant.id, provider: "stripe", kind: "payment", environment: "sandbox",
        label: "Stripe teste", status: "active", created_by: randomUUID(),
      } });
      const [intent] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document, provider, payment_connection_id, expires_at, settled_charge_ids)
         VALUES ($1::uuid, $2::uuid, 103.50, ARRAY['pix']::text[], 'Maria da Silva', '11144477735', 'stripe', $3::uuid, now() + interval '1 day', ARRAY[]::uuid[]) RETURNING id`,
        tenant.id,
        proc!.id,
        connectionId,
      );
      const intentWhere = { id: intent!.id, tenant_id: tenant.id };
      await admin.impoundPaymentRef.create({ data: {
        intent_id: intent!.id, tenant_id: tenant.id, provider: "stripe", payment_connection_id: connectionId,
      } });
      const tariff: ProviderTariff = {
        id: tariffRow!.id,
        provider: "stripe",
        currency: "BRL",
        paymentMethod: "pix",
        cardRegion: "not_applicable",
        installmentCount: 0,
        fixedFeeCents: 100,
        percentageRateMicros: 0,
        calculationRule: "gross_up_minimum_net_v1",
        effectiveFrom,
        createdBy: null,
        createdAt: tariffRow!.created_at,
      };
      const snapshotFor = (intentId: string, chargeBusinessAt: Date, hasPlatformSplit = false) => buildLedgerSnapshot({
        tenantId: tenant.id,
        yardId: yard!.id,
        intentId,
        operation: "charge:pix",
        serviceDueCents: 10_000,
        platformMarginPercentage: "2.5",
        yardAmountCents: 8_000,
        managerAmountCents: 2_000,
        yardRecipientRef: "yard-ref",
        managerRecipientRef: "manager-ref",
        platformRecipientRef: "PLATFORM_MARGIN",
        ...(hasPlatformSplit ? { hasPlatformSplit: true } : {}),
        tariff,
        chargeBusinessAt,
        createdBy: null,
      });
      const snapshot = snapshotFor(intent!.id, new Date("2026-12-27T01:00:00Z"));
      await admin.$transaction((tx) => writeLedgerInTx(tx, snapshot));
      const [outbox] = await admin.$queryRawUnsafe<Array<{ id: string; status: string }>>(
        "SELECT id, status FROM patio_charge_outbox WHERE tenant_id = $1::uuid AND ledger_id = $2::uuid",
        tenant.id,
        snapshot.id,
      );
      assert.equal(outbox!.status, "PENDING");

      // ── consumidor: claim real (SKIP LOCKED), createCharge no dublê, DONE + provider_charge_id ──
      flags.BILLING_PROVIDERS_ENABLED = false;
      assert.deepEqual((await createChannelRuntime()).patioDispatch?.ports, {});
      resetVaultRuntimeForTests();
      flags.BILLING_PROVIDERS_ENABLED = true;
      const key = { key: randomBytes(32), version: 1 };
      env.BILLING_VAULT_KEY = key.key.toString("base64");
      env.BILLING_VAULT_KEY_VERSION = key.version;
      const kind = "api_token";
      const rowId = randomUUID();
      const sealed = sealProviderCredential("synthetic-token-for-dispatch", key, { tenantId: tenant.id, connectionId, kind, rowId });
      await admin.providerConnectionCredential.create({ data: {
        id: rowId, tenant_id: tenant.id, connection_id: connectionId, kind,
        ciphertext: new Uint8Array(sealed.ciphertext), iv: new Uint8Array(sealed.iv),
        auth_tag: new Uint8Array(sealed.authTag), key_version: key.version, created_by: randomUUID(),
      } });
      const channel = await createChannelRuntime();
      const repo = channel.patioDispatch?.repo;
      assert.ok(repo instanceof PrismaPatioChargeRepository);
      // A fila é global e os arquivos rodam em paralelo no mesmo banco: aqui o consumidor só enxerga esta organização.
      // Sem isto ele reserva a cobrança semeada por outro ensaio, e aquele também perde a dele.
      const scoped = repo as unknown as { client: PrismaClient };
      const shared = scoped.client;
      scoped.client = new Proxy(shared, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (typeof value !== "function") return value;
          if (key !== "$queryRaw") return value.bind(target);
          return async (sql: TemplateStringsArray, ...values: unknown[]) => {
            const rows = await target.$queryRaw<Array<{ tenant_id?: string }>>(sql, ...values);
            return sql.join("").includes("SELECT DISTINCT tenant_id FROM patio_charge_outbox")
              ? rows.filter((row) => row.tenant_id === tenant.id)
              : rows;
          };
        },
      });
      const stripe = await channel.patioDispatch?.resolvePort?.({ tenantId: tenant.id, intentId: intent!.id }, "stripe");
      assert.ok(stripe instanceof StripePaymentAdapter);
      assert.equal(channel.patioDispatch?.ports.stripe, undefined);
      assert.equal(channel.ports.stripe, undefined);
      const provider = new RecordingProvider();
      const ensureCustomer = t.mock.method(StripePaymentAdapter.prototype, "ensureCustomer", provider.ensureCustomer.bind(provider));
      const createCharge = t.mock.method(StripePaymentAdapter.prototype, "createCharge", provider.createCharge.bind(provider));
      const now = new Date(Date.now() + 60000);
      const first = await repo.claimNext(now, 30000);
      assert.ok(first);
      const context = await repo.loadContext(first);
      assert.equal(context.dueDate, "2026-12-26", "às 22:00 de São Paulo ainda é dia 26");
      assert.equal(await repo.confirmLease(first, { attempt: 1 }), true);
      assert.equal(await repo.reschedule(first, { attempt: 1 }, now, "retry"), true);
      const second = await repo.claimNext(now, 30000);
      assert.ok(second);
      assert.equal(await repo.markFailed(second, { attempt: 2 }, "invalid"), true);
      await admin.$executeRawUnsafe("UPDATE patio_charge_outbox SET status='PENDING', attempts=0, next_attempt_at=now() WHERE id=$1::uuid", outbox!.id);
      let persistenceError: unknown;
      const save = repo.markDone.bind(repo);
      repo.markDone = async (...args) => {
        try {
          return await save(...args);
        } catch (error) {
          persistenceError = error;
          throw error;
        }
      };
      const handler = createBillingDispatchOutboxJobHandler({
        enabled: () => true,
        load: async () => ({ jobs, deps: channel }),
        enqueue: async () => {},
      });
      await handler({}, {} as never);
      if (persistenceError) throw persistenceError;
      assert.equal(provider.createCalls.length, 1);
      await handler({}, {} as never);
      assert.equal(provider.createCalls.length, 1);
      assert.equal(provider.createCalls[0]!.amountCents, 10_100);
      assert.equal(provider.createCalls[0]!.method, "pix");
      assert.equal(provider.createCalls[0]!.externalReference, snapshot.externalReference);
      assert.equal(provider.createCalls[0]!.idempotencyKey, snapshot.externalReference);

      const [doneRow] = await admin.$queryRawUnsafe<Array<{ status: string; attempts: number }>>(
        "SELECT status, attempts FROM patio_charge_outbox WHERE id = $1::uuid",
        outbox!.id,
      );
      assert.equal(doneRow!.status, "DONE");
      assert.equal(doneRow!.attempts, 1);
      const [ledgerRow] = await admin.$queryRawUnsafe<Array<{ provider_charge_id: string | null }>>(
        "SELECT provider_charge_id FROM impound_payment_ledgers WHERE id = $1::uuid",
        snapshot.id,
      );
      assert.equal(ledgerRow!.provider_charge_id, `cs_${snapshot.externalReference}`);
      const [intentRow] = await admin.$queryRawUnsafe<Array<{ external_charge_id: string | null }>>(
        "SELECT external_charge_id FROM impound_payment_intents WHERE id = $1::uuid",
        intent!.id,
      );
      const links = await admin.$queryRawUnsafe("SELECT pay_url, pix_copy_paste FROM impound_payment_intents WHERE id=$1::uuid", intent!.id);
      assert.deepEqual(links, [{ pay_url: "https://checkout.example/test", pix_copy_paste: "pix-test" }]);
      await admin.$executeRawUnsafe("UPDATE patio_charge_outbox SET status='LEASED', attempts=8, lease_until=now() WHERE id=$1::uuid", outbox!.id);
      const expired = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => now });
      assert.equal(expired.processed, 0);
      assert.deepEqual(await admin.$queryRawUnsafe("SELECT status, attempts, lease_until, last_error_code FROM patio_charge_outbox WHERE id=$1::uuid", outbox!.id),
        [{ status: "FAILED", attempts: 8, lease_until: null, last_error_code: "lease_expired" }]);
      assert.equal(provider.createCalls.length, 1);
      assert.equal(intentRow!.external_charge_id, `cs_${snapshot.externalReference}`);

      await admin.patioChargeOutbox.update({ where: { id: outbox!.id, tenant_id: tenant.id }, data: {
        status: "PENDING", attempts: 1, next_attempt_at: new Date(), last_error_code: null,
      } });
      // Com a cobrança gravada, a repetição só fecha a fila: não chama o provedor nem mexe no link.
      assert.equal((await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => now })).outcomes.sent, 1);
      assert.equal(provider.createCalls.length, 1);
      assert.deepEqual(await admin.$queryRawUnsafe("SELECT pay_url, pix_copy_paste FROM impound_payment_intents WHERE id=$1::uuid", intent!.id), links);
      // A queda antes de gravar a cobrança deixa a fila aberta e a referência vazia.
      await admin.impoundPaymentIntent.update({ where: intentWhere, data: { external_charge_id: null } });
      await admin.impoundPaymentLedger.update({ where: { id: snapshot.id, tenant_id: tenant.id }, data: { provider_charge_id: null } });
      await admin.patioChargeOutbox.update({ where: { id: outbox!.id, tenant_id: tenant.id }, data: {
        status: "PENDING", attempts: 1, next_attempt_at: new Date(), last_error_code: null,
      } });
      const queued = await admin.patioChargeOutbox.findUniqueOrThrow({ where: { id: outbox!.id, tenant_id: tenant.id } });
      assert.ok(queued.first_attempt_at, "a primeira tentativa fica gravada");
      createCharge.mock.mockImplementation(async () => ({
        chargeId: intentRow!.external_charge_id!, status: "cancelled",
      }));
      const result = await runPatioChargeDispatch({ ...channel.patioDispatch!, now: () => now });
      assert.equal(result.outcomes.sent, 0);
      assert.equal(result.outcomes.failed, 1);
      const queue = await admin.patioChargeOutbox.findUniqueOrThrow({ where: { id: outbox!.id, tenant_id: tenant.id } });
      assert.equal(queue.status, "FAILED");
      assert.equal(queue.last_error_code, "provider_session_expired");
      assert.equal(queue.lease_until, null);
      const ended = await admin.impoundPaymentIntent.findUniqueOrThrow({ where: intentWhere });
      assert.equal(ended.status, "cancelled");
      assert.equal(ended.cancel_reason, "expire");
      assert.equal(ended.pay_url, null);
      assert.equal(ended.paid_amount.toString(), "0");
      const ref = await admin.impoundPaymentRef.findUniqueOrThrow({ where: { intent_id: intent!.id, tenant_id: tenant.id } });
      assert.equal(ref.watch, "none");
      assert.equal(ref.external_charge_id, intentRow!.external_charge_id);
      const replacement = await admin.impoundPaymentIntent.create({ data: {
        tenant_id: tenant.id, process_id: proc!.id, amount: 103.50, methods: ["pix"],
        payer_name: "Pagador sintético", payer_document: "11144477735", provider: "stripe",
        payment_connection_id: connectionId, expires_at: new Date(now.getTime() + 3_600_000), settled_charge_ids: [],
      } });
      const replacementWhere = { id: replacement.id, tenant_id: tenant.id };
      await admin.impoundPaymentRef.create({ data: {
        intent_id: replacement.id, tenant_id: tenant.id, provider: "stripe", payment_connection_id: connectionId,
      } });
      const replacementSnapshot = snapshotFor(replacement.id, now);
      await admin.$transaction((tx) => writeLedgerInTx(tx, replacementSnapshot));
      createCharge.mock.mockImplementation(provider.createCharge.bind(provider));
      await handler({}, {} as never);
      const previous = await admin.impoundPaymentIntent.findUniqueOrThrow({ where: replacementWhere });
      const ledgerWhere = { id: replacementSnapshot.id, tenant_id: tenant.id };
      const previousLedger = await admin.impoundPaymentLedger.findUniqueOrThrow({ where: ledgerWhere });
      assert.equal(previous.external_charge_id, `cs_${replacementSnapshot.externalReference}`);
      assert.equal(previous.status, "pending");
      assert.equal(previous.paid_amount.toString(), "0");
      assert.equal(previousLedger.status, "PENDING");
      const lookup = t.mock.method(StripePaymentAdapter.prototype, "getCharge", async () => ({
        status: "paid" as const, paidCents: replacementSnapshot.amountCents, providerFeeCents: 100, raw: {},
      }));
      const event = { provider: "stripe", externalEventId: `evt_${marca}` };
      await channel.events.insertIfAbsent({
        ...event, bodyDigest: "digest", signatureOk: true,
        externalResourceId: previous.external_charge_id!, externalReference: `patio:${replacement.id}`,
      }, now);
      assert.equal(await jobs.runBillingReconcileEvent(channel, event), "pending_reconciliation");
      assert.equal(lookup.mock.callCount(), 1);
      assert.equal((await channel.events.find(event.provider, event.externalEventId))?.status, "received");
      assert.deepEqual(await admin.impoundPaymentIntent.findUniqueOrThrow({ where: replacementWhere }), previous);
      assert.deepEqual(await admin.impoundPaymentLedger.findUniqueOrThrow({ where: ledgerWhere }), previousLedger);

      // T-MARGEM-PENDENTE-db: a guia antiga tem uma parcela interna valida. O livro fica
      // intacto e a fila comum nem resolve o cliente nem cria cobranca pelo total antigo.
      const [internalProcess] = await insertProcess();
      const internalIntent = await admin.impoundPaymentIntent.create({ data: {
        tenant_id: tenant.id, process_id: internalProcess!.id, amount: 103.50, methods: ["pix"],
        payer_name: "Pagador sintetico", payer_document: "11144477735", provider: "stripe",
        payment_connection_id: connectionId, expires_at: new Date(now.getTime() + 3_600_000), settled_charge_ids: [],
      } });
      const internalSnapshot = snapshotFor(internalIntent.id, now, true);
      await admin.$transaction(tx => writeLedgerInTx(tx, internalSnapshot));
      const internalCustomersBefore = ensureCustomer.mock.callCount();
      const internalChargesBefore = createCharge.mock.callCount();
      const internalResult = await runPatioChargeDispatch({ ...channel.patioDispatch!, now: () => now });
      assert.equal(internalResult.outcomes.failed, 1);
      assert.equal(ensureCustomer.mock.callCount(), internalCustomersBefore);
      assert.equal(createCharge.mock.callCount(), internalChargesBefore);
      const blockedInternal = await admin.patioChargeOutbox.findFirstOrThrow({
        where: { tenant_id: tenant.id, ledger_id: internalSnapshot.id },
      });
      assert.equal(blockedInternal.status, "FAILED");
      assert.equal(blockedInternal.last_error_code, "platform_margin_requires_split");
      const storedInternal = await admin.impoundPaymentLedger.findUniqueOrThrow({
        where: { tenant_id: tenant.id, id: internalSnapshot.id },
      });
      assert.equal(storedInternal.amount_cents, internalSnapshot.amountCents);
      assert.equal(storedInternal.platform_margin_cents, internalSnapshot.platformMarginCents);
      assert.equal(storedInternal.provider_charge_id, null);
      assert.deepEqual(await admin.impoundPaymentIntent.findUniqueOrThrow({
        where: { id: internalIntent.id, tenant_id: tenant.id },
      }), internalIntent);

      // Simula uma linha antiga, gravada antes da validação na emissão: um livro COM margem (divisão) cuja parcela
      // PLATFORM_MARGIN aponta para um destino externo — precisa ser bloqueado antes do provedor.
      // A guia ainda não tem cobrança: com cobrança gravada (a `replacement`), a fila só fecha e nunca chega à divisão.
      const [legacyProcess] = await insertProcess();
      const legacyIntent = await admin.impoundPaymentIntent.create({ data: {
        tenant_id: tenant.id, process_id: legacyProcess!.id, amount: 103.50, methods: ["pix"],
        payer_name: "Pagador sintetico", payer_document: "11144477735", provider: "stripe",
        payment_connection_id: connectionId, expires_at: new Date(now.getTime() + 3_600_000), settled_charge_ids: [],
      } });
      const legacySplit = snapshotFor(legacyIntent.id, now, true);
      const legacySnapshot = {
        ...legacySplit,
        id: randomUUID(),
        operation: "charge:legacy",
        externalReference: "pcl_" + randomUUID().replaceAll("-", ""),
        parts: legacySplit.parts.map(part => part.kind === "PLATFORM_MARGIN"
          ? { ...part, recipientRef: "acct_external" }
          : part),
      };
      await admin.$transaction(tx => writeLedgerInTx(tx, legacySnapshot));
      const customerCallsBefore = ensureCustomer.mock.callCount();
      const chargeCallsBefore = createCharge.mock.callCount();
      const rejected = await runPatioChargeDispatch({ ...channel.patioDispatch!, now: () => now });
      assert.equal(rejected.outcomes.failed, 1);
      assert.equal(ensureCustomer.mock.callCount(), customerCallsBefore);
      assert.equal(createCharge.mock.callCount(), chargeCallsBefore);
      const blocked = await admin.patioChargeOutbox.findFirstOrThrow({
        where: { tenant_id: tenant.id, ledger_id: legacySnapshot.id },
      });
      assert.equal(blocked.status, "FAILED");
      assert.equal(blocked.last_error_code, "platform_margin_external_destination");
      assert.deepEqual(await admin.impoundPaymentIntent.findUniqueOrThrow({
        where: { id: legacyIntent.id, tenant_id: tenant.id },
      }), legacyIntent);
      assert.deepEqual(await admin.impoundPaymentIntent.findUniqueOrThrow({ where: replacementWhere }), previous);

    } finally {
      await admin.$disconnect();
    }
  });
}
