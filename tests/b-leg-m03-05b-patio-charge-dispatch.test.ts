import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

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
import {
  InMemoryPatioChargeRepository,
  patioBackoffMsForAttempt,
  type PatioChargeContext,
} from "../src/modules/impound-payments/patio-charge.repository.js";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";

// B-LEG-M03-05 05b2 — o consumidor da fila `patio_charge_create`. Provas SEM banco e SEM rede: o provedor é um dublê que
// GRAVA as chamadas. Cobre: (1) sucesso grava DONE e chama `createCharge` uma vez com input exato SEM split; (2) falha
// transitória reschedule com o MESMO idempotency key e retry; (3) 8 falhas → FAILED; (4) a POSSE (LEASED viva) impede
// dupla cobrança e a expiração permite a recuperação do crash; (5) provedor ausente falha fechado sem rede.

type RecordingError = Error & { code?: string; retryAfterMs?: number };

class RecordingProvider implements PaymentProviderPort {
  readonly createCalls: CreateChargeInput[] = [];
  readonly ensureCalls: CustomerProfile[] = [];
  failFirst = 0;
  rateLimited = false;

  async ensureCustomer(profile: CustomerProfile): Promise<{ readonly customerId: string }> {
    this.ensureCalls.push(profile);
    return { customerId: `cus_${profile.document}` };
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    this.createCalls.push(input);
    if (this.rateLimited) {
      const error: RecordingError = new Error("rate limited");
      error.code = "provider_rate_limited";
      error.retryAfterMs = 120_000;
      throw error;
    }
    if (this.failFirst > 0) {
      this.failFirst -= 1;
      const error: RecordingError = new Error("provider unavailable");
      error.code = "provider_unavailable";
      throw error;
    }
    return { chargeId: `ch_${input.externalReference}`, status: "pending" as ChargeStatus };
  }

  async getCharge(_chargeId: string): Promise<ChargeLookup> { throw new Error("not used in this test"); }
  async listChargesByExternalReference(_ref: string): Promise<readonly ExternalChargeCandidate[]> { return []; }
  async cancelCharge(_chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> { throw new Error("not used"); }
  async refund(_chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> { throw new Error("not used"); }
  async registerWebhook(_input: RegisterWebhookInput): Promise<RegisterWebhookResult> { return { externalId: "whx" }; }
  async verifyWebhook(_input: VerifyWebhookInput): Promise<VerifyWebhookResult> { return { ok: false }; }
  async testConnection(): Promise<ConnectionTestResult> { return { ok: true }; }
  supportedMethods() { return ["pix", "credit_card", "debit_card", "boleto"] as const; }
  describe(): ProviderDescription { return { provider: "stripe", supportedMethods: ["pix", "credit_card", "debit_card", "boleto"], pendingHomologation: [], webhookRegistration: "manual" }; }
}

function context(patch: Partial<PatioChargeContext> = {}): PatioChargeContext {
  return {
    tenantId: randomUUID(),
    intentId: randomUUID(),
    ledgerId: randomUUID(),
    provider: "stripe",
    amountCents: 10100,
    platformMarginCents: 0,
    method: "pix",
    dueDate: "2026-12-28",
    externalReference: "pcl_0123456789abcdef0123456789abcdef",
    payerName: "Maria da Silva",
    payerDocument: "11144477735",
    ...patch,
  };
}

const NO_SPLIT_KEYS = ["amountCents", "customerId", "dueDate", "externalReference", "idempotencyKey", "method", "reconciliationReference"];

test("T-cons-01 dispatch de sucesso: DONE e um createCharge com input exato, sem split/Connect", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  const ctx = context();
  const row = repo.add(ctx, new Date("2026-12-26T12:00:00Z"));
  const t = Date.parse("2026-12-26T12:00:00Z");

  const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });

  assert.equal(result.processed, 1);
  assert.equal(result.outcomes.sent, 1);
  assert.equal(repo.get(row.id)?.status, "DONE");

  assert.equal(provider.ensureCalls.length, 1);
  assert.deepEqual(provider.ensureCalls[0], {
    name: ctx.payerName, document: ctx.payerDocument, idempotencyKey: ctx.externalReference,
  });

  assert.equal(provider.createCalls.length, 1);
  const input = provider.createCalls[0]!;
  // "sem split nativo": o input tem EXATAMENTE estas chaves — nenhum campo Connect/destination/transfer_data.
  assert.deepEqual(Object.keys(input).sort(), [...NO_SPLIT_KEYS].sort());
  assert.equal(input.amountCents, 10100);
  assert.equal(input.externalReference, ctx.externalReference);
  assert.equal(input.reconciliationReference, `patio:${ctx.intentId}`);
  assert.equal(input.idempotencyKey, ctx.externalReference);
  assert.equal(input.method, "pix");
  assert.equal(input.customerId, `cus_${ctx.payerDocument}`);
  assert.equal(input.dueDate, "2026-12-28");

  assert.equal(repo.done.length, 1);
  assert.equal(repo.done[0]!.done.providerChargeId, `ch_${ctx.externalReference}`);
});

test("T-cons-02 falha transitória reschedule e retry com a MESMA idempotency key", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  provider.failFirst = 1;
  const ctx = context();
  const row = repo.add(ctx, new Date("2026-12-26T12:00:00Z"));
  let t = Date.parse("2026-12-26T12:00:00Z");

  const first = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });
  assert.equal(first.outcomes.retry, 1);
  assert.equal(provider.createCalls.length, 1);
  assert.equal(repo.get(row.id)?.status, "PENDING");
  assert.equal(repo.get(row.id)?.lastErrorCode, "provider_unavailable");

  t += patioBackoffMsForAttempt(1) + 1_000;
  const second = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });
  assert.equal(second.outcomes.sent, 1);
  assert.equal(provider.createCalls.length, 2);
  assert.equal(repo.get(row.id)?.status, "DONE");

  // A chave de idempotência é ESTÁVEL entre tentativas: nunca uma chave nova por retry.
  assert.equal(provider.createCalls[0]!.idempotencyKey, ctx.externalReference);
  assert.equal(provider.createCalls[1]!.idempotencyKey, ctx.externalReference);
  assert.equal(provider.createCalls[1]!.recoverFromReference, true);
  assert.deepEqual(provider.ensureCalls.map(({ idempotencyKey }) => idempotencyKey), [ctx.externalReference, ctx.externalReference]);
});

test("T-cons-03 8 falhas esgotam: FAILED e nenhuma nova chamada depois", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  provider.failFirst = 8;
  const ctx = context();
  const row = repo.add(ctx, new Date("2026-12-26T12:00:00Z"));
  let t = Date.parse("2026-12-26T12:00:00Z");

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const run = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });
    if (attempt < 8) assert.equal(run.outcomes.retry, 1, `tentativa ${attempt} reschedule`);
    else assert.equal(run.outcomes.failed, 1, "tentativa 8 vira FAILED");
    t += patioBackoffMsForAttempt(attempt) + 1_000;
  }

  assert.equal(provider.createCalls.length, 8);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.lastErrorCode, "provider_unavailable");

  const idle = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });
  assert.equal(idle.processed, 0);
  assert.equal(provider.createCalls.length, 8);
});

test("T-429 respeita Retry-After e repete a cobrança com a mesma referência e chave", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  provider.rateLimited = true;
  const ctx = context();
  const t0 = Date.parse("2026-12-26T12:00:00Z");
  const row = repo.add(ctx, new Date(t0));
  const dispatchAt = (elapsedMs: number) =>
    runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t0 + elapsedMs) });

  const first = await dispatchAt(0);
  assert.equal(first.outcomes.rate_limited, 1);
  assert.equal(repo.get(row.id)?.status, "PENDING");
  assert.equal(repo.get(row.id)?.attempts, 1);
  assert.equal(provider.ensureCalls.length, 1);
  assert.equal(provider.createCalls.length, 1);

  const early = await dispatchAt(119_999);
  assert.equal(early.processed, 0, "t=119999: a cobrança ainda não está elegível");
  assert.equal(repo.get(row.id)?.status, "PENDING");
  assert.equal(repo.get(row.id)?.attempts, 1);
  assert.equal(provider.ensureCalls.length, 1);
  assert.equal(provider.createCalls.length, 1);

  provider.rateLimited = false;
  const retry = await dispatchAt(120_000);
  assert.equal(retry.outcomes.sent, 1);
  assert.equal(repo.get(row.id)?.status, "DONE");
  assert.equal(repo.get(row.id)?.attempts, 2);
  assert.equal(provider.ensureCalls.length, 2);
  assert.deepEqual(
    provider.createCalls.map(({ externalReference, idempotencyKey }) => [externalReference, idempotencyKey]),
    [[ctx.externalReference, ctx.externalReference], [ctx.externalReference, ctx.externalReference]],
  );
});

test("T-429 marca FAILED na oitava ocorrência e não faz uma nona chamada", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  provider.rateLimited = true;
  const t0 = Date.parse("2026-12-26T12:00:00Z");
  const row = repo.add(context(), new Date(t0));
  const dispatchAt = (elapsedMs: number) =>
    runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t0 + elapsedMs) });

  for (let attempt = 1; attempt <= 7; attempt += 1) {
    const result = await dispatchAt((attempt - 1) * 120_000);
    assert.equal(result.outcomes.rate_limited, 1, `tentativa ${attempt} reagendada`);
    assert.equal(repo.get(row.id)?.status, "PENDING");
    assert.equal(repo.get(row.id)?.attempts, attempt);
    assert.equal(provider.createCalls.length, attempt);
  }

  const last = await dispatchAt(7 * 120_000);
  assert.equal(last.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.lastErrorCode, "provider_rate_limited");
  assert.equal(repo.get(row.id)?.attempts, 8);
  assert.equal(provider.ensureCalls.length, 8);
  assert.equal(provider.createCalls.length, 8);

  const idle = await dispatchAt(24 * 60 * 60 * 1_000);
  assert.equal(idle.processed, 0);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.attempts, 8);
  assert.equal(provider.ensureCalls.length, 8);
  assert.equal(provider.createCalls.length, 8);
});

test("T-cons-04 a POSSE impede dupla cobrança; a expiração permite recuperar o crash", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  const ctx = context();
  const row = repo.add(ctx, new Date("2026-12-26T12:00:00Z"));
  const t0 = Date.parse("2026-12-26T12:00:00Z");

  // Uma instância reclamou e ficou em voo (LEASED viva).
  const claimed = await repo.claimNext(new Date(t0), 60_000);
  assert.equal(claimed?.status, "LEASED");
  assert.equal(claimed?.attempts, 1);

  // Enquanto a posse está viva, outra rodada NÃO reclama (0 createCharge).
  const during = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t0 + 30_000) });
  assert.equal(during.processed, 0);
  assert.equal(provider.createCalls.length, 0);

  // Posse expirada (crash): a linha volta a ser elegível e a cobrança nasce uma única vez.
  const after = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t0 + 61_000) });
  assert.equal(after.outcomes.sent, 1);
  assert.equal(provider.createCalls.length, 1);
  assert.equal(repo.get(row.id)?.status, "DONE");
});

test("T-cons-05 provedor da linha ausente com Stripe ligado: FAILED sem nenhuma chamada", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  const ctx = context({ provider: "unsupported" });
  const row = repo.add(ctx, new Date("2026-12-26T12:00:00Z"));
  const t = Date.parse("2026-12-26T12:00:00Z");

  const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => new Date(t) });

  assert.equal(result.outcomes.provider_missing, 1);
  assert.equal(result.outcomes.failed, 0);
  assert.equal(provider.createCalls.length, 0);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.lastErrorCode, "provider_not_configured");
});

test("T-F4A-09 o despacho usa a mesma conexão gravada para cliente e cobrança", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const original = new RecordingProvider();
  const currentDefault = new RecordingProvider();
  const ctx = context();
  const now = new Date("2026-12-26T12:00:00Z");
  const row = repo.add(ctx, now);
  const dispatched: { tenantId: string; intentId: string; provider: string }[] = [];
  const deps = {
    repo, ports: { stripe: currentDefault }, now: () => now,
    async resolvePort(payment: { tenantId: string; intentId: string }, provider: string) {
      dispatched.push({ ...payment, provider });
      return original;
    },
  };
  assert.equal((await runPatioChargeDispatch(deps)).outcomes.sent, 1);
  assert.equal(repo.get(row.id)?.status, "DONE");
  assert.deepEqual(dispatched, [{ tenantId: ctx.tenantId, intentId: ctx.intentId, provider: "stripe" }]);
  assert.equal(original.ensureCalls.length, 1);
  assert.equal(original.createCalls.length, 1);
  const missing = repo.add(context(), now);
  const result = await runPatioChargeDispatch({ ...deps, resolvePort: async () => undefined });
  assert.equal(result.outcomes.provider_missing, 1);
  assert.equal(repo.get(missing.id)?.status, "FAILED");
  assert.equal(currentDefault.ensureCalls.length + currentDefault.createCalls.length, 0);
});

test("T-M05-11-FILA-MARGEM recusa snapshot existente com destino externo antes do provedor", async () => {
  const now = new Date("2030-01-01T00:00:00Z");
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  const row = repo.add({ ...context(), hasExternalPlatformMargin: true }, now);

  const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => now });

  assert.equal(result.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.lastErrorCode, "platform_margin_external_destination");
  assert.deepEqual(provider.ensureCalls, []);
  assert.deepEqual(provider.createCalls, []);
});

test("T-MARGEM-PENDENTE a fila comum bloqueia a guia legada com margem interna antes do provedor", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const provider = new RecordingProvider();
  const now = new Date("2026-12-26T12:00:00Z");
  const legacy = context({ amountCents: 10350, platformMarginCents: 250, hasExternalPlatformMargin: false });
  const row = repo.add(legacy, now);

  const result = await runPatioChargeDispatch({ repo, ports: { stripe: provider }, now: () => now });

  assert.deepEqual(provider.createCalls.map(input => input.amountCents), []);
  assert.equal(provider.ensureCalls.length, 0);
  assert.equal(result.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.lastErrorCode, "platform_margin_requires_split");
});
