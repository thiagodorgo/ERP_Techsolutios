import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { InMemoryPatioChargeRepository, type PatioChargeContext } from "../src/modules/impound-payments/patio-charge.repository.js";
import type { CreateChargeInput, PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";

// B-GRV-PAGAMENTOS-PLATAFORMA · CA-04 e CA-05 no despachante: o provedor é um dublê, nada sai para a rede.

const START = Date.parse("2027-01-10T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function fixture(patch: Partial<PatioChargeContext> = {}) {
  const repo = new InMemoryPatioChargeRepository();
  const context: PatioChargeContext = {
    tenantId: randomUUID(), intentId: randomUUID(), ledgerId: randomUUID(), provider: "stripe", method: "pix",
    amountCents: 10_350, platformMarginCents: 0, dueDate: "2027-01-11", externalReference: "pcl_teste",
    payerName: "Pessoa de Teste", payerDocument: "52998224725",
    expiresAt: new Date(START + 24 * HOUR), ...patch,
  };
  const row = repo.add(context, new Date(START));
  const customers: string[] = [];
  const created: CreateChargeInput[] = [];
  let failure: (Error & { code?: string }) | undefined;
  const port = {
    async ensureCustomer() {
      customers.push("cus_teste");
      return { customerId: "cus_teste" };
    },
    async createCharge(input: CreateChargeInput) {
      created.push(input);
      if (failure) throw failure;
      return { chargeId: "cs_teste", status: "pending" as const, payUrl: "https://checkout.stripe.com/teste" };
    },
  } as unknown as PaymentProviderPort;
  const run = (at: number) => runPatioChargeDispatch({ repo, ports: { stripe: port }, now: () => new Date(at) });
  const fail = (code: string | undefined) => { failure = code ? Object.assign(new Error(code), { code }) : undefined; };
  return { repo, row, customers, created, run, fail };
}

test("CA-04 · com a cobrança já gravada o despachante não cria outra", async () => {
  const { repo, row, customers, created, run } = fixture({ externalChargeId: "cs_gravada" });
  const result = await run(START);
  assert.equal(result.outcomes.sent, 1);
  assert.equal(repo.get(row.id)?.status, "DONE");
  assert.equal(repo.done.length, 0, "o link já gravado não pode ser regravado");
  assert.deepEqual([customers.length, created.length], [0, 0]);
});

test("CA-04 · 23 horas depois da primeira tentativa a linha para para revisão", async () => {
  for (const [elapsed, calls, code] of [
    [23 * HOUR - 1, 2, "provider_unavailable"],
    [23 * HOUR, 1, "idempotency_window_expired"],
  ] as const) {
    const { repo, row, created, customers, run, fail } = fixture({ expiresAt: new Date(START + 72 * HOUR) });
    fail("provider_unavailable");
    await run(START);
    await run(START + elapsed);
    assert.equal(created.length, calls, String(elapsed));
    assert.equal(customers.length, calls, String(elapsed));
    assert.equal(repo.get(row.id)?.lastErrorCode, code);
    assert.equal(repo.get(row.id)?.status, code === "idempotency_window_expired" ? "FAILED" : "PENDING");
  }
});

test("CA-04 · a repetição procura a sessão antes de criar e a referência ambígua para na hora", async () => {
  const { repo, row, created, run, fail } = fixture();
  fail("provider_unavailable");
  await run(START);
  assert.equal(created[0]?.recoverFromReference, undefined);
  fail("ambiguous_charge_reference");
  const result = await run(START + HOUR);
  assert.equal(created[1]?.recoverFromReference, true);
  assert.equal(result.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.status, "FAILED");
  assert.equal(repo.get(row.id)?.lastErrorCode, "ambiguous_charge_reference");
});

test("CA-05 · o vencimento da intenção vai para o provedor e a validade curta para na hora", async () => {
  const { repo, row, created, run, fail } = fixture();
  fail("checkout_window_too_short");
  const result = await run(START);
  assert.equal(created[0]?.expiresAt?.getTime(), START + 24 * HOUR);
  assert.equal(created[0]?.reconciliationReference, row.reference);
  assert.equal(result.outcomes.failed, 1);
  assert.equal(repo.get(row.id)?.lastErrorCode, "checkout_window_too_short");
});
