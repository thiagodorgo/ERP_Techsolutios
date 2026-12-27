// B-LEG-M03-06a · (memória) — o ingresso GLOBAL do evento do provedor para a taxa de pátio (contrato 018) e as guardas
// estáticas da fatia. O mundo cobrado entra pelo MESMO orquestrador global (`runBillingReconcileEvent`), passa pela reconsulta
// server-side (R-WH-4: o corpo nunca decide) e entrega o envelope CONFIÁVEL ao consumidor do pátio (`ImpoundSettlementPort`,
// R3.4), fail-closed: sem consumidor/sem valor/sem tarifa → `pending_reconciliation` e o recibo fica `received` retomável.
// Nada aqui toca rede, segredo, banco ou o pacote do provedor — a aplicação financeira concreta é da 05b (gate, não desta fatia).

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { env } from "../src/config/env.js";
import { InMemoryOutboxRepository } from "../src/modules/subscription-billing/outbox/outbox.repository.js";
import { InMemoryStatementChargeRepository } from "../src/modules/subscription-billing/charges/charges.repository.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { runBillingReconcileEvent, type ChannelDeps } from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import { createImpoundSettlementAdapter, type ImpoundSettlementApply } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { ResolvedImpoundPayment, TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import type { ChargeLookup, ChargeStatus, PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { getMemoryVaultForTests, resetVaultRuntimeForTests, setVaultKeysForTests } from "../src/modules/subscription-billing/vault/vault.factory.js";
import { EnvVaultKeyProvider } from "../src/modules/subscription-billing/vault/vault-keys.js";
import { resolveWebhookTargetFromRuntime } from "../src/modules/subscription-billing/webhooks/webhook-runtime.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TENANT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const INTENT_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const NOW = new Date("2026-12-10T12:00:00Z");

/** Resolvedor determinístico do vínculo interno `patio:<intentId>` → organização dona (o mesmo usado na produção). */
const defaultResolver = async (ref: string): Promise<ResolvedImpoundPayment | null> =>
  ref === `patio:${INTENT_ID}` ? { intentId: INTENT_ID, tenantId: TENANT } : null;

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

type Harness = {
  readonly deps: ChannelDeps;
  readonly events: InMemoryWebhookEventRepository;
  readonly applications: TrustedImpoundPayment[];
};

/** Dublês em memória do canal + o consumidor do pátio (adaptador de produção + `apply` capturador). */
function impoundHarness(
  ports: Record<string, PaymentProviderPort>,
  opts: { readonly withConsumer?: boolean; readonly resolveReference?: (ref: string) => Promise<ResolvedImpoundPayment | null> } = {},
): Harness {
  const withConsumer = opts.withConsumer ?? true;
  const resolveReference = opts.resolveReference ?? defaultResolver;
  const applications: TrustedImpoundPayment[] = [];
  const apply: ImpoundSettlementApply = async (input, { idempotencyKey }) => {
    applications.push(input);
    return idempotencyKey === `${input.provider}:${input.externalEventId}` ? "applied" : "rejected";
  };

  const statements = new InMemoryStatementRepository(() => NOW);
  const service = new StatementService(statements, { resolve: async () => ({ kind: "skip" as const, reason: "no_subscription" as const }) }, { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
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
    ports,
    resolveCustomer: async () => ({ ok: true as const, customerId: "cus_1" }),
    settlement: new StatementSettlementService(statements, service),
    statements,
    listTenantIds: async () => statements.tenantIds(),
    invoiceRecovery: service,
    onAudit: async () => {},
    now: () => NOW,
    ...(withConsumer
      ? { impoundPayments: createImpoundSettlementAdapter({ resolveReference, apply }), resolveImpoundPaymentReference: resolveReference }
      : {}),
  };
  return { deps, events, applications };
}

/** Insere um recibo global com referência `patio:<intentId>` (o ingresso do evento do provedor). */
async function insertPatioEvent(
  events: InMemoryWebhookEventRepository,
  externalEventId: string,
  overrides: Readonly<Partial<{ externalResourceId: string; reference: string }>> = {},
) {
  return events.insertIfAbsent(
    {
      provider: "asaas",
      externalEventId,
      bodyDigest: "digest",
      signatureOk: true,
      externalResourceId: overrides.externalResourceId ?? "pay_1",
      externalReference: overrides.reference ?? `patio:${INTENT_ID}`,
    },
    NOW,
  );
}

test("T-R2-01: o evento do pátio delega no consumidor e encerra `processed` — sem consumidor fica retomável", async () => {
  // (a) consumidor presente: a reconsulta decide e o envelope CONFIÁVEL chega integral ao consumidor.
  const port = new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } });
  const bound = impoundHarness({ asaas: port });
  await insertPatioEvent(bound.events, "evt_bound");
  const outcome = await runBillingReconcileEvent(bound.deps, { provider: "asaas", externalEventId: "evt_bound" });
  assert.equal(outcome, "settled");
  assert.equal(port.lookups, 1, "uma reconsulta server-side (o corpo nunca decide)");
  assert.equal(bound.applications.length, 1, "o consumidor recebeu exatamente um envelope");
  assert.deepEqual(bound.applications[0], {
    tenantId: TENANT,
    intentId: INTENT_ID,
    provider: "asaas",
    externalEventId: "evt_bound",
    externalResourceId: "pay_1",
    receivedAt: NOW,
    paidCents: 10350,
    providerFeeCents: 100,
  });
  const after = await bound.events.find("asaas", "evt_bound");
  assert.equal(after?.status, "processed");
  assert.equal(after?.resolvedTenantId, TENANT);

  // (b) SEM o consumidor do pátio (05b ausente): o canal entrega `pending_reconciliation` e o recibo permanece `received`.
  const noConsumer = impoundHarness({ asaas: port }, { withConsumer: false });
  await insertPatioEvent(noConsumer.events, "evt_noconsumer");
  const fail = await runBillingReconcileEvent(noConsumer.deps, { provider: "asaas", externalEventId: "evt_noconsumer" });
  assert.equal(fail, "pending_reconciliation", "sem consumidor, fail-closed mantém o evento retomável");
  assert.equal(noConsumer.applications.length, 0);
  const kept = await noConsumer.events.find("asaas", "evt_noconsumer");
  assert.equal(kept?.status, "received");
});

test("T-R2-02: zero `PaymentProviderEvent`, zero ingresso/fila de pátio e uma única montagem global", async () => {
  // (1) Zero PaymentProviderEvent em todo o src (o ingresso é o recibo global, sem símbolo/tabela/fila próprios).
  for (const file of await tsFilesUnder(path.join(ROOT, "src"))) {
    const text = await fs.readFile(file, "utf8");
    assert.ok(!text.includes("PaymentProviderEvent"), `símbolo proibido em ${path.relative(ROOT, file)}`);
  }

  // (2) Zero mount/route/job de ingresso webhook dentro do módulo do pátio.
  const ingress = /app\.use|BILLING_WEBHOOK_MOUNT_PATH|createSubscriptionBillingWebhookRouter|billing\.reconcile-webhook/;
  for (const file of await tsFilesUnder(path.join(ROOT, "src", "modules", "impound-payments"))) {
    const text = await fs.readFile(file, "utf8");
    assert.ok(!ingress.test(text), `ingresso/fila proibido em ${path.relative(ROOT, file)}`);
  }

  // (3) A montagem global existe EXATAMENTE uma vez em cada ponto (o import não conta; a âncora é o uso/registro/declaração).
  const appText = await fs.readFile(path.join(ROOT, "src", "app.ts"), "utf8");
  const registryText = await fs.readFile(path.join(ROOT, "src", "infra", "jobs", "job.registry.ts"), "utf8");
  const typesText = await fs.readFile(path.join(ROOT, "src", "infra", "jobs", "job.types.ts"), "utf8");
  assert.equal(appText.split("app.use(BILLING_WEBHOOK_MOUNT_PATH").length - 1, 1, "uma montagem do webhook no app");
  assert.equal(registryText.split('registry.register("billing.reconcile-webhook",').length - 1, 1, "um registro do job");
  assert.equal(typesText.split('"billing.reconcile-webhook",').length - 1, 1, "uma declaração do job");
});

test("T-R2-02b: zero SDK/import/rede Stripe na fatia 06a (sem dependência no package/lock)", async () => {
  // (a) package.json e package-lock.json sem dependência cujo nome contenha "stripe".
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
  const depNames = [
    ...Object.keys((pkg.dependencies as Record<string, unknown> | undefined) ?? {}),
    ...Object.keys((pkg.devDependencies as Record<string, unknown> | undefined) ?? {}),
    ...Object.keys((pkg.peerDependencies as Record<string, unknown> | undefined) ?? {}),
    ...Object.keys((pkg.optionalDependencies as Record<string, unknown> | undefined) ?? {}),
  ];
  assert.ok(depNames.every((name) => !name.toLowerCase().includes("stripe")), "package.json sem dependência stripe");

  const lock = JSON.parse(await fs.readFile(path.join(ROOT, "package-lock.json"), "utf8")) as { packages?: Record<string, unknown> };
  const lockNames = Object.keys(lock.packages ?? {});
  assert.ok(lockNames.every((name) => !name.toLowerCase().includes("stripe")), "package-lock.json sem pacote stripe");

  // (b)(c) Arquivos PERMITIDOS da 06a sem import/require de stripe, sem fetch/http.request/https.request/axios e sem host stripe.com.
  // A palavra `fetch` aparece uma única vez, num COMENTÁRIO de documentação (channel.jobs.ts) que explica que o fetch vive
  // DENTRO das portas do dono (05b) — não é rede da 06a. A guarda varre as FORMAS DE CHAMADA (`fetch(`, `http.request(`, …).
  const importStripe = /["']stripe["']/i;
  const networkCall = /\bfetch\s*\(|http\.request\s*\(|https\.request\s*\(|\baxios\b|stripe\.com/i;
  for (const rel of PERMITTED_06A_FILES) {
    const text = await fs.readFile(path.join(ROOT, rel), "utf8");
    assert.ok(!importStripe.test(text), `import/require de stripe em ${rel}`);
    assert.ok(!networkCall.test(text), `rede/SDK Stripe direta em ${rel}`);
  }
});

test("T-R2-03a: cofre indisponível, configuração ausente ou desligada — o alvo nunca resolve (404 uniforme)", async () => {
  const previous = { flag: mutableEnv.BILLING_PROVIDERS_ENABLED, persistence: mutableEnv.CORE_SAAS_PERSISTENCE };
  try {
    mutableEnv.CORE_SAAS_PERSISTENCE = "memory";
    mutableEnv.BILLING_PROVIDERS_ENABLED = true; // canal LIGADO; a única variável é o cofre/a configuração

    // (1) Cofre indisponível (chave vazia), configuração presente e ligada → null; controle positivo → asaas.
    resetVaultRuntimeForTests();
    setVaultKeysForTests(emptyKeys());
    await upsertAsaasConfig(true);
    assert.equal(await resolveAsaas(), null, "cofre indisponível falha fechado");
    resetVaultRuntimeForTests();
    setVaultKeysForTests(testKeys());
    await upsertAsaasConfig(true);
    assert.equal(await resolveAsaas(), "asaas", "controle positivo: mesmo arranjo com cofre disponível");

    // (2) Configuração ausente (cofre disponível, sem upsert) → null.
    resetVaultRuntimeForTests();
    setVaultKeysForTests(testKeys());
    assert.equal(await resolveAsaas(), null, "configuração ausente falha fechado");

    // (3) Configuração presente mas DESLIGADA (enabled=false) → null.
    resetVaultRuntimeForTests();
    setVaultKeysForTests(testKeys());
    await upsertAsaasConfig(false);
    assert.equal(await resolveAsaas(), null, "configuração desligada falha fechado");
  } finally {
    mutableEnv.BILLING_PROVIDERS_ENABLED = previous.flag;
    mutableEnv.CORE_SAAS_PERSISTENCE = previous.persistence;
    resetVaultRuntimeForTests();
  }
});

test("T-R2-03b: canal desligado não resolve o alvo — a flag decide a cada chamada", async () => {
  const previous = { flag: mutableEnv.BILLING_PROVIDERS_ENABLED, persistence: mutableEnv.CORE_SAAS_PERSISTENCE };
  try {
    mutableEnv.CORE_SAAS_PERSISTENCE = "memory";
    resetVaultRuntimeForTests();
    setVaultKeysForTests(testKeys());
    await upsertAsaasConfig(true);

    mutableEnv.BILLING_PROVIDERS_ENABLED = false;
    assert.equal(await resolveAsaas(), null, "canal desligado falha fechado antes de qualquer processamento");

    mutableEnv.BILLING_PROVIDERS_ENABLED = true;
    assert.equal(await resolveAsaas(), "asaas", "controle positivo: o MESMO arranjo com a flag ligada");
  } finally {
    mutableEnv.BILLING_PROVIDERS_ENABLED = previous.flag;
    mutableEnv.CORE_SAAS_PERSISTENCE = previous.persistence;
    resetVaultRuntimeForTests();
  }
});

test("T-R2-04: a reconsulta vence o payload — sem valor pago, `pending_reconciliation` e zero aplicação", async () => {
  // O webhook chegou (signatureOk) mas a reconsulta server-side NÃO confirma pagamento (o corpo nunca decide).
  const port = new ScriptedPort({ status: "paid", raw: {} });
  const { deps, events, applications } = impoundHarness({ asaas: port });
  await insertPatioEvent(events, "evt_nopaid");
  const outcome = await runBillingReconcileEvent(deps, { provider: "asaas", externalEventId: "evt_nopaid" });
  assert.equal(outcome, "pending_reconciliation");
  assert.equal(port.lookups, 1, "a reconsulta foi feita");
  assert.equal(applications.length, 0, "nenhum envelope foi entregue ao consumidor");
  const after = await events.find("asaas", "evt_nopaid");
  assert.equal(after?.status, "received", "o recibo permanece retomável");
});

test("T-R2-05: 10_350 = 10_000 + margem 250 + tarifa 100; tarifa ausente nunca vira zero", async () => {
  // (a) caso de bordo: o bruto pago vem da reconsulta e a tarifa do provedor é 100.
  const port = new ScriptedPort({ status: "paid", paidCents: 10350, raw: { providerFeeCents: 100 } });
  const bound = impoundHarness({ asaas: port });
  await insertPatioEvent(bound.events, "evt_bound");
  const settled = await runBillingReconcileEvent(bound.deps, { provider: "asaas", externalEventId: "evt_bound" });
  assert.equal(settled, "settled");
  assert.equal(bound.applications.length, 1);
  assert.equal(bound.applications[0].paidCents, 10350);
  assert.equal(bound.applications[0].providerFeeCents, 100);

  // (b) tarifa ausente: o consumidor aplica o bruto e a tarifa continua desconhecida.
  const feePort = new ScriptedPort({ status: "paid", paidCents: 10000, raw: {} });
  const missing = impoundHarness({ asaas: feePort });
  await insertPatioEvent(missing.events, "evt_nofee");
  const outcome = await runBillingReconcileEvent(missing.deps, { provider: "asaas", externalEventId: "evt_nofee" });
  assert.equal(outcome, "settled");
  assert.equal(missing.applications.length, 1);
  assert.equal(missing.applications[0]?.providerFeeCents, undefined);
  assert.equal((await missing.events.find("asaas", "evt_nofee"))?.status, "processed");
});

// ── auxiliares de guarda de produção (padrão tests/ass-08b-channel-flag.test.ts) ─────────────────────────────

type MutableEnv = { BILLING_PROVIDERS_ENABLED: boolean; CORE_SAAS_PERSISTENCE: string };
const mutableEnv = env as unknown as MutableEnv;

function testKeys(): EnvVaultKeyProvider {
  return new EnvVaultKeyProvider({ BILLING_VAULT_KEY: randomBytes(32).toString("base64"), BILLING_VAULT_KEY_VERSION: "1" });
}

function emptyKeys(): EnvVaultKeyProvider {
  return new EnvVaultKeyProvider({ BILLING_VAULT_KEY: "", BILLING_VAULT_KEY_VERSION: "1" });
}

async function upsertAsaasConfig(enabled: boolean): Promise<void> {
  const { configs } = getMemoryVaultForTests();
  await configs.upsert({ provider: "asaas", kind: "payment", environment: "sandbox", settings: {} }, new Date());
  configs.setEnabledForTests("asaas", enabled);
}

async function resolveAsaas(): Promise<string | null> {
  return (await resolveWebhookTargetFromRuntime("asaas"))?.provider ?? null;
}

async function tsFilesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".ts")) out.push(full);
    }
  };
  await walk(dir);
  return out;
}

const PERMITTED_06A_FILES = [
  "src/modules/charging/m03-access.contract.ts",
  "src/modules/subscription-billing/webhooks/reconcile.service.ts",
  "src/modules/subscription-billing/outbox/channel.jobs.ts",
  "src/modules/subscription-billing/outbox/channel.runtime.ts",
  "src/modules/impound-payments/impound-payment.types.ts",
  "src/modules/impound-payments/impound-payment.repository.ts",
  "src/modules/impound-payments/impound-payment-prisma.repository.ts",
  "src/modules/impound-payments/impound-payment.provider-event.ts",
  "src/modules/impound-payments/index.ts",
] as const;