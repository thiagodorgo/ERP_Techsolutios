import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { TenantRowsLeakError } from "../src/database/rls.js";
import { PrismaImpoundPaymentRepository, RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import type { NewIntentInput } from "../src/modules/impound-payments/impound-payment.types.js";

// B-PATIO-REC-01 — K2 (emenda 1 §12; achado C2-1 da junta do #488). Ambiente [SB]. O CANÁRIO de organização em TODO método de
// leitura do repositório Prisma, além do filtro `tenant_id`. Contra o Postgres real o filtro já impede que a linha alheia volte
// (T-ISO-db-1 mede o filtro como superusuário); para medir a SEGUNDA camada, cada caso injeta, por um executor falso, a linha de
// outra organização que um filtro faltante devolveria. Sem o canário do método, a linha alheia sai do repositório.

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();

test("F4a traduz somente a FK da conexão para provider_changed nas duas gravações", async () => {
  const intentId = randomUUID();
  const input: NewIntentInput = {
    id: intentId, tenantId: TENANT_A, processId: randomUUID(), amountCents: 35000,
    currency: "BRL", methods: ["pix"], payerName: "Pagador", payerDocument: "00000000000",
    provider: "stripe", account: { scope: "organization", connectionId: randomUUID() },
    occurredAt: new Date(), expiresAt: new Date(Date.now() + 60000),
  };
  const ref = { intentId, tenantId: input.tenantId, provider: input.provider, account: input.account, watch: "open" as const };
  const repositoryWith = (error: unknown) => {
    const create = async () => { throw error; };
    return new PrismaImpoundPaymentRepository({ impoundPaymentIntent: { create }, impoundPaymentRef: { create } } as never);
  };
  const intentFk = Object.assign(new Error("foreign key"), {
    code: "P2003", meta: { field_name: "impound_payment_intents_connection_fkey (index)" },
  });
  const refFk = Object.assign(new Error("foreign key"), {
    code: "P2003", meta: { driverAdapterError: { cause: { constraint: { index: "impound_payment_refs_connection_fkey" } } } },
  });
  const otherFk = Object.assign(new Error("foreign key"), {
    code: "P2003", meta: { field_name: "impound_payment_refs_intent_fkey (index)" },
  });
  const expected = { statusCode: 409, code: "ONLINE_PAYMENT_CONFLICT", reason: "provider_changed" };
  await assert.rejects(repositoryWith(intentFk).insertIntent(input), expected);
  await assert.rejects(repositoryWith(refFk).insertRef(ref), expected);
  await assert.rejects(repositoryWith(otherFk).insertRef(ref), (error) => error === otherFk);
});

// CA-03: a falha do banco (gatilho, rede) ao gravar a intenção ou a referência é do sistema, não de quem pediu.
test("CA-03 falha inesperada ao gravar a intenção ou a referência sobe como 500 genérico; a recusa tipada segue 409", async () => {
  const processId = randomUUID();
  let failure: unknown;
  const create = async () => { throw failure; };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ status: "RELEASE_IN_PROGRESS", yard_id: randomUUID(), tenant_id: TENANT_A }],
    impoundPaymentIntent: { create }, impoundPaymentRef: { create },
  };
  const client = { $transaction: (work: (scope: unknown) => Promise<unknown>) => work(tx) };
  const repository = new RlsPrismaImpoundPaymentRepository(client as never);
  const account = { scope: "organization" as const, connectionId: randomUUID() };
  const intentId = randomUUID();
  const writes = {
    intent: () => repository.withProcessLock(TENANT_A, processId, (scope) => scope.insertIntent({
      id: intentId, tenantId: TENANT_A, processId, amountCents: 35000, currency: "BRL", methods: ["pix"],
      payerName: "Pagador", payerDocument: "00000000000", provider: "stripe", account,
      occurredAt: new Date(), expiresAt: new Date(Date.now() + 60000),
    })),
    ref: () => repository.withProcessLock(TENANT_A, processId, (scope) =>
      scope.insertRef({ intentId, tenantId: TENANT_A, provider: "stripe", account, watch: "open" })),
  };
  for (const [name, write] of Object.entries(writes)) {
    failure = Object.assign(new Error("texto do banco"), { code: "P2010", meta: { code: "P0001" } });
    await assert.rejects(write(), { statusCode: 500, code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." }, name);
    failure = Object.assign(new Error("foreign key"), {
      code: "P2003", meta: { field_name: `impound_payment_${name}s_connection_fkey (index)` },
    });
    await assert.rejects(write(), { statusCode: 409, reason: "provider_changed" }, name);
  }
});

const money = (value: string) => ({ toFixed: () => value });

function intentRowOf(tenantId: string) {
  return {
    id: randomUUID(),
    tenant_id: tenantId,
    process_id: randomUUID(),
    status: "pending",
    cancel_reason: null,
    currency: "BRL",
    amount: money("350.00"),
    paid_amount: money("0.00"),
    applied_amount: money("0.00"),
    held_amount: money("0.00"),
    held_reason: null,
    refunded_amount: money("0.00"),
    methods: ["pix", "credit_card", "debit_card"],
    payer_name: "Maria",
    payer_document: "52998224725",
    provider: "asaas",
    payment_connection_id: randomUUID(),
    payment_group_id: null,
    payment_group_connection_id: null,
    external_charge_id: null,
    pay_url: null,
    pix_copy_paste: null,
    expires_at: new Date(),
    settled_charge_ids: [],
    settled_at: null,
    reversed_at: null,
    created_by: null,
    updated_by: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

// Executor falso: devolve a linha da organização B para qualquer consulta, como faria uma consulta sem o filtro de organização.
function leakingExecutor() {
  return {
    $queryRaw: async () => [{ id: randomUUID(), status: "RELEASE_IN_PROGRESS", tenant_id: TENANT_B }],
    impoundPaymentIntent: {
      findFirst: async () => intentRowOf(TENANT_B),
      findMany: async () => [intentRowOf(TENANT_B)],
    },
  } as never;
}

test("K2 · findById: linha de outra organização → TenantRowsLeakError (nunca a intenção alheia)", async () => {
  const repository = new PrismaImpoundPaymentRepository(leakingExecutor());
  await assert.rejects(repository.findById(TENANT_A, randomUUID()), TenantRowsLeakError, "findById devolveu a intenção de B");
});

test("K2 · findLiveByProcess: linha de outra organização → TenantRowsLeakError", async () => {
  const repository = new PrismaImpoundPaymentRepository(leakingExecutor());
  await assert.rejects(repository.findLiveByProcess(TENANT_A, randomUUID()), TenantRowsLeakError, "findLiveByProcess devolveu a intenção de B");
});

test("K2 · processExists: processo de outra organização → TenantRowsLeakError (nunca 'existe')", async () => {
  const repository = new PrismaImpoundPaymentRepository(leakingExecutor());
  await assert.rejects(repository.processExists(TENANT_A, randomUUID()), TenantRowsLeakError, "processExists confirmou o processo de B");
});

test("K2 · lockProcess: processo de outra organização → TenantRowsLeakError (nunca trava nem lê o estado alheio)", async () => {
  const repository = new PrismaImpoundPaymentRepository(leakingExecutor());
  await assert.rejects(repository.lockProcess(TENANT_A, randomUUID()), TenantRowsLeakError, "lockProcess travou o processo de B");
});
