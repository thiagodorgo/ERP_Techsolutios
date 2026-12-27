// B-LEG-M03-06a · -db (Postgres descartável) — a perna do PÁTIO do ingresso GLOBAL de evento do provedor REPETIDA no banco
// real, sob o papel efêmero NOSUPERUSER NOBYPASSRLS: o recibo `billing_webhook_events` (dedupe `(provider, external_event_id)`
// real), o índice `impound_payment_refs` (exceção DECLARADA, sem RLS) e a RLS FORCE de `impound_processes`. As guardas R4.5
// que exigem o banco (T-R2-04b outcome+`outcomes`, T-R2-06 concorrência, T-R2-07 tenant forjado+RLS, T-R2-08 erro de ledger).
// Nenhum efeito financeiro: a aplicação concreta é da 05b (gate). Zero rede, zero segredo.

import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../src/database/pg-connection.js";

import { InMemoryStatementChargeRepository } from "../src/modules/subscription-billing/charges/charges.repository.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { createImpoundSettlementAdapter, type ImpoundSettlementApply } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { ImpoundSettlementPort, ResolvedImpoundPayment, TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import type { ChargeLookup, ChargeStatus, PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { runBillingPollPending, runBillingReconcileEvent, type ChannelDeps } from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import { InMemoryOutboxRepository } from "../src/modules/subscription-billing/outbox/outbox.repository.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = new Date("2026-12-10T12:00:00Z");

// Cada teste ganha uma intenção nova: `impound_payment_refs` tem PK na intenção, e a base é compartilhada entre testes.
const freshIntent = () => randomUUID();

const minutesAfter = (base: Date, n: number) => new Date(base.getTime() + n * 60_000);

/** Porta falsa de pagamento: a reconsulta devolve o estado programado e conta as chamadas (sem rede). */
class ScriptedPort implements PaymentProviderPort {
  lookups = 0;
  constructor(private lookup: ChargeLookup) {}
  setLookup(lookup: ChargeLookup) {
    this.lookup = lookup;
  }
  async ensureCustomer() {
    return { customerId: "cus_1" };
  }
  async createCharge() {
    return { chargeId: "pay_1", status: "pending" as const };
  }
  async getCharge(_chargeId: string): Promise<ChargeLookup> {
    this.lookups += 1;
    return this.lookup;
  }
  async listChargesByExternalReference() {
    return [];
  }
  async cancelCharge(chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    return { chargeId, status: "cancelled" };
  }
  async refund(chargeId: string, _amountCents?: number): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    return { chargeId, status: "refunded" };
  }
  async registerWebhook() {
    return { externalId: "h" };
  }
  async verifyWebhook() {
    return { ok: false };
  }
  async testConnection() {
    return { ok: true } as const;
  }
  supportedMethods() {
    return ["pix", "credit_card", "debit_card"] as const;
  }
  describe() {
    return { provider: "asaas", supportedMethods: this.supportedMethods(), pendingHomologation: [], webhookRegistration: "api" as const };
  }
}

if (!connectionString) {
  test("B-LEG-M03-06a · -db exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let db: any;
  let role: EphemeralRole;
  let impoundRepo: RlsPrismaImpoundPaymentRepository;
  let databaseName = "";
  let targetUrl = "";

  const workingApply: ImpoundSettlementApply = async (input, { idempotencyKey }) =>
    idempotencyKey === `${input.provider}:${input.externalEventId}` ? "applied" : "rejected";

  const failingApply: ImpoundSettlementApply = async () => {
    throw Object.assign(new Error("ledger_unavailable"), { code: "ledger_unavailable" });
  };

  /** O resolvedor do índice GLOBAL do pátio no papel NOSUPERUSER (exceção declarada, sem RLS). */
  const resolveRef = (ref: string): Promise<ResolvedImpoundPayment | null> => impoundRepo.resolveImpoundPaymentReference(ref);

  type PatioHarness = {
    readonly deps: ChannelDeps;
    readonly events: PrismaWebhookEventRepository;
    readonly applications: TrustedImpoundPayment[];
    readonly applyKeys: string[];
    readonly consumerCalls: () => number;
  };

  /** Dublês em memória do canal que não são o alvo do teste + o consumidor do pátio sobre o banco real. `apply` ausente =
   * adaptador sem ledger (fica `pending_reconciliation`), como na fatia 05b ainda ausente. */
  function patioHarness(args: {
    readonly ports: Record<string, PaymentProviderPort>;
    readonly apply?: ImpoundSettlementApply;
  }): PatioHarness {
    const applications: TrustedImpoundPayment[] = [];
    const applyKeys: string[] = [];
    const apply: ImpoundSettlementApply | undefined = args.apply
      ? async (input, opts) => {
          const outcome = await args.apply!(input, opts);
          applications.push(input);
          applyKeys.push(opts.idempotencyKey);
          return outcome;
        }
      : undefined;

    const base = createImpoundSettlementAdapter({ resolveReference: resolveRef, ...(apply ? { apply } : {}) });
    let calls = 0;
    const port: ImpoundSettlementPort = {
      async reconcileTrustedImpoundPayment(input) {
        calls += 1;
        return base.reconcileTrustedImpoundPayment(input);
      },
    };

    const statements = new InMemoryStatementRepository(() => NOW);
    const service = new StatementService(statements, { resolve: async () => ({ kind: "skip" as const, reason: "no_subscription" as const }) }, { record: async () => {} });
    const events = new PrismaWebhookEventRepository(role.client);
    const deps: ChannelDeps = {
      outbox: new InMemoryOutboxRepository({
        readStatement: async (tenantId, statementId) => {
          const statement = await statements.findStatement(tenantId, statementId);
          return statement && {
            status: statement.status, reopenedAt: statement.reopenedAt, totalCents: statement.totalCents,
            paidCents: statement.paidCents,
            providerPayments: (await statements.listPayments(tenantId, statementId))
              .map(payment => ({ source: payment.source, externalChargeId: payment.externalChargeId })),
          };
        },
        clock: () => NOW,
      }),
      events,
      refs: new InMemoryStatementRefRepository(),
      charges: new InMemoryStatementChargeRepository(),
      ports: args.ports,
      resolveCustomer: async () => ({ ok: true as const, customerId: "cus_1" }),
      settlement: new StatementSettlementService(statements, service),
      statements,
      listTenantIds: async () => [],
      invoiceRecovery: service,
      onAudit: async () => {},
      now: () => NOW,
      impoundPayments: port,
      resolveImpoundPaymentReference: resolveRef,
    };
    return { deps, events, applications, applyKeys, consumerCalls: () => calls };
  }

  async function seedTenant(slug: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /** A referência GLOBAL do pátio em escopo de organização (só `payment_connection_id`, conforme os CHECKs da migração). */
  async function seedImpoundRef(intentId: string, tenantId: string, provider = "asaas"): Promise<void> {
    await db.$executeRawUnsafe(
      `INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id) VALUES ($1::uuid, $2::uuid, $3, $4::uuid)`,
      intentId,
      tenantId,
      provider,
      randomUUID(),
    );
  }

  /** 1 processo real de custódia (para provar que o FORCE RLS o esconde do papel sem GUC). */
  async function seedImpoundProcess(tenantId: string): Promise<void> {
    const profiles = (await db.$queryRawUnsafe(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'perfil-teste', 'ORG') RETURNING id`, tenantId)) as Array<{ id: string }>;
    await db.$executeRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason)
       VALUES ($1::uuid, $2::uuid, 'autoridade-teste', true, 'veiculo nao identificado (teste)')`,
      tenantId,
      profiles[0]!.id,
    );
  }

  /** Semente determinística do recibo global `received` (o ingresso do evento do provedor). */
  async function seedWebhook(
    provider: string,
    externalEventId: string,
    opts: { readonly receivedAt: Date; readonly resourceId: string; readonly reference: string },
  ): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO billing_webhook_events (provider, external_event_id, received_at, body_digest, signature_ok, external_resource_id, external_reference)
       VALUES ($1, $2, $3, 'sha256-digest', true, $4, $5) RETURNING id`,
      provider,
      externalEventId,
      opts.receivedAt,
      opts.resourceId,
      opts.reference,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function eventRow(id: string) {
    const rows = (await db.$queryRawUnsafe(
      `SELECT status, job_attempts, resolved_tenant_id, resolved_statement_id, error FROM billing_webhook_events WHERE id = $1::uuid`,
      id,
    )) as Array<{ status: string; job_attempts: number; resolved_tenant_id: string | null; resolved_statement_id: string | null; error: string | null }>;
    return rows[0]!;
  }

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("setup: base própria migrada, papel NOSUPERUSER NOBYPASSRLS e repositórios reais", async () => {
    admin = createPrismaClient(connectionString!);
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m06a_rv_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const url = new URL(connectionString!);
    url.pathname = `/${databaseName}`;
    targetUrl = url.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
    db = createPrismaClient(targetUrl);
    role = await createEphemeralRole(db, targetUrl);
    impoundRepo = new RlsPrismaImpoundPaymentRepository(role.client);
    const [posture] = (await db.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  });

  test("T-R2-04b (db): sem ledger fica retomável e o poll conta `pending_reconciliation`; com aplicação, `settled`", async () => {
    const tenant = await seedTenant(`m06a-04b-${randomUUID().slice(0, 8)}`);
    const intent = freshIntent();
    await seedImpoundRef(intent, tenant);

    // (i) adaptador SEM ledger (apply ausente): o poll-pending acha o órfão e entrega pending, SEM efeito e retomável.
    const noLedger = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) } });
    await seedWebhook("asaas", "evt_04b_stale", { receivedAt: minutesAfter(NOW, -45), resourceId: "pay_1", reference: `patio:${intent}` });
    const first = await runBillingPollPending(noLedger.deps);
    assert.equal(first.events, 1);
    assert.equal(first.outcomes.pending_reconciliation, 1, "o poll conta o pending quando É o chamador (R4.5)");
    assert.equal(first.outcomes.settled, undefined);
    assert.equal(noLedger.consumerCalls(), 1, "o consumidor foi chamado uma vez");
    assert.equal(noLedger.applications.length, 0, "sem ledger, zero aplicação");
    assert.equal((await noLedger.events.find("asaas", "evt_04b_stale"))?.status, "received", "o recibo permanece retomável");

    // replay: o mesmo recibo continua `received`/órfão e o consumidor é CHAMADO DE NOVO (entrega durável, zero efeito).
    const replay = await runBillingPollPending(noLedger.deps);
    assert.equal(replay.events, 1);
    assert.equal(replay.outcomes.pending_reconciliation, 1);
    assert.equal(noLedger.consumerCalls(), 2, "o replay re-chama o consumidor");
    assert.equal((await noLedger.events.find("asaas", "evt_04b_stale"))?.status, "received");

    // (ii) sem valor/tarifa: a reconsulta não confirma pagamento → pending direto, zero aplicação.
    const noValue = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", raw: {} }) }, apply: workingApply });
    await seedWebhook("asaas", "evt_04b_novalue", { receivedAt: NOW, resourceId: "pay_1", reference: `patio:${intent}` });
    const noValueOutcome = await runBillingReconcileEvent(noValue.deps, { provider: "asaas", externalEventId: "evt_04b_novalue" });
    assert.equal(noValueOutcome, "pending_reconciliation");
    assert.equal(noValue.applications.length, 0);
    assert.equal((await noValue.events.find("asaas", "evt_04b_novalue"))?.status, "received");

    // (iii) com aplicação: o MESMO orquestrador encerra `processed` e entrega exatamente um envelope íntegro.
    const withLedger = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) }, apply: workingApply });
    await seedWebhook("asaas", "evt_04b_apply", { receivedAt: NOW, resourceId: "pay_2", reference: `patio:${intent}` });
    const settled = await runBillingReconcileEvent(withLedger.deps, { provider: "asaas", externalEventId: "evt_04b_apply" });
    assert.equal(settled, "settled");
    assert.equal(withLedger.applications.length, 1);
    assert.deepEqual(withLedger.applications[0], {
      tenantId: tenant,
      intentId: intent,
      provider: "asaas",
      externalEventId: "evt_04b_apply",
      externalResourceId: "pay_2",
      receivedAt: NOW,
      paidCents: 10350,
      providerFeeCents: 100,
    });
    const appliedAfter = await withLedger.events.find("asaas", "evt_04b_apply");
    assert.equal(appliedAfter?.status, "processed");
    assert.equal(appliedAfter?.resolvedTenantId, tenant);
  });

  test("T-R2-06 (db): 20 replays concorrentes -> um único recibo e no máximo uma aplicação", async () => {
    const tenant = await seedTenant(`m06a-06-${randomUUID().slice(0, 8)}`);
    const intent = freshIntent();
    await seedImpoundRef(intent, tenant);
    const events = new PrismaWebhookEventRepository(role.client);
    const payload = { provider: "asaas", externalEventId: "evt_conc", bodyDigest: "digest", signatureOk: true, externalResourceId: "pay_1", externalReference: `patio:${intent}` };

    const results = await Promise.all(Array.from({ length: 20 }, () => events.insertIfAbsent(payload, NOW)));
    assert.equal(results.filter((r) => r.created).length, 1, "exatamente um ingresso novo na corrida de dedupe");
    assert.equal(results.filter((r) => !r.created).length, 19);
    const counted = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM billing_webhook_events WHERE provider = 'asaas' AND external_event_id = 'evt_conc'`)) as Array<{ n: number }>;
    assert.equal(counted[0]!.n, 1);

    const harness = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) }, apply: workingApply });
    const settled = await runBillingReconcileEvent(harness.deps, { provider: "asaas", externalEventId: "evt_conc" });
    assert.equal(settled, "settled");
    assert.equal(harness.applications.length, 1, "no máximo uma aplicação");
    assert.equal(harness.applyKeys[0], "asaas:evt_conc");
    assert.equal((await harness.events.find("asaas", "evt_conc"))?.status, "processed");
  });

  test("T-R2-07 (db): tenant forjado é `rejected` com zero escrita; o FORCE RLS esconde o processo do papel", async () => {
    const tenantA = await seedTenant(`m06a-07a-${randomUUID().slice(0, 8)}`);
    const tenantB = await seedTenant(`m06a-07b-${randomUUID().slice(0, 8)}`);
    const tenantC = await seedTenant(`m06a-07c-${randomUUID().slice(0, 8)}`);
    const intentOwner = freshIntent();
    const intentGhost = freshIntent();
    await seedImpoundRef(intentOwner, tenantA);
    await seedImpoundProcess(tenantA);

    // RLS posture: o índice do pátio é a exceção DECLARADA (legível sem GUC); o agregado tem FORCE RLS (0 linhas sem GUC).
    const refRows = (await role.client.$queryRawUnsafe(`SELECT intent_id FROM impound_payment_refs`)) as Array<{ intent_id: string }>;
    assert.ok(refRows.some((r) => r.intent_id === intentOwner), "índice do pátio legível sob NOSUPERUSER NOBYPASSRLS (exceção declarada)");
    const procCount = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM impound_processes`)) as Array<{ n: number }>;
    assert.equal(procCount[0]!.n, 0, "FORCE RLS esconde impound_processes sem app.current_tenant_id");

    // A porta canônica é fail-closed contra tenantId forjado: resolve o dono pelo índice (A), mas recebe B/C → rejected, zero aplicação.
    const applyCapture: TrustedImpoundPayment[] = [];
    const apply: ImpoundSettlementApply = async (input, { idempotencyKey }) => {
      applyCapture.push(input);
      return idempotencyKey === `${input.provider}:${input.externalEventId}` ? "applied" : "rejected";
    };
    const port = createImpoundSettlementAdapter({ resolveReference: resolveRef, apply });
    for (const forged of [tenantB, tenantC]) {
      const outcome = await port.reconcileTrustedImpoundPayment({
        tenantId: forged,
        intentId: intentOwner,
        provider: "asaas",
        externalEventId: `evt_forge_${forged.slice(0, 8)}`,
        externalResourceId: "pay_1",
        receivedAt: NOW,
        paidCents: 10350,
        providerFeeCents: 100,
      });
      assert.equal(outcome, "rejected", "tenant forjado não baixa");
    }
    assert.equal(applyCapture.length, 0, "tenant forjado nunca chega à aplicação");

    // controle positivo: o dono de verdade aplica.
    const ok = await port.reconcileTrustedImpoundPayment({ tenantId: tenantA, intentId: intentOwner, provider: "asaas", externalEventId: "evt_owner", externalResourceId: "pay_1", receivedAt: NOW, paidCents: 10350, providerFeeCents: 100 });
    assert.equal(ok, "applied");
    assert.equal(applyCapture.length, 1);

    // strike do índice: referência sem linha → `rejected` no caminho do orquestrador, zero aplicação.
    const harness = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) }, apply: workingApply });
    await seedWebhook("asaas", "evt_unresolved", { receivedAt: NOW, resourceId: "pay_1", reference: `patio:${intentGhost}` });
    const outcome = await runBillingReconcileEvent(harness.deps, { provider: "asaas", externalEventId: "evt_unresolved" });
    assert.equal(outcome, "rejected");
    assert.equal(harness.applications.length, 0);
    const unresolvedAfter = await harness.events.find("asaas", "evt_unresolved");
    assert.equal(unresolvedAfter?.status, "rejected");
    assert.equal(unresolvedAfter?.error, "unresolved_reference");
  });

  test("T-R2-08 (db): erro do ledger deixa o recibo intacto e retomável (fail-closed, zero aplicação)", async () => {
    const tenant = await seedTenant(`m06a-08-${randomUUID().slice(0, 8)}`);
    const intent = freshIntent();
    await seedImpoundRef(intent, tenant);

    const failing = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) }, apply: failingApply });
    const evtId = await seedWebhook("asaas", "evt_lfail", { receivedAt: NOW, resourceId: "pay_1", reference: `patio:${intent}` });
    const before = await eventRow(evtId);
    await assert.rejects(() => runBillingReconcileEvent(failing.deps, { provider: "asaas", externalEventId: "evt_lfail" }), /ledger_unavailable/);
    assert.deepEqual(await eventRow(evtId), before, "snapshot do recibo inalterado (o erro propaga, nada grava)");
    assert.equal(failing.applications.length, 0, "zero aplicação");

    // retomável: com o ledger de volta, o MESMO recibo settle sem nascer um segundo evento.
    const recovering = patioHarness({ ports: { asaas: new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } }) }, apply: workingApply });
    const retry = await runBillingReconcileEvent(recovering.deps, { provider: "asaas", externalEventId: "evt_lfail" });
    assert.equal(retry, "settled");
    assert.equal(recovering.applications.length, 1);
    assert.equal((await recovering.events.find("asaas", "evt_lfail"))?.status, "processed");
  });
}