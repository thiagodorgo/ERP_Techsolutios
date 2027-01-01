import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { PayoutLedgerReach } from "../src/modules/payouts/payout-ledger.types.js";
import { toPayoutReconciliation, type PayoutReceiptFact, type PayoutReconciliationFacts } from "../src/modules/payouts/payout-reconciliation.service.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

test("T-30 · ingresso Stripe conserva só o digest e não propaga corpo ou assinatura no replay", async () => {
  const [{ withSignedF1Webhook }, { InMemoryWebhookEventRepository }] = await Promise.all([
    import("./helpers/m05-03-signed-webhook.js"),
    import("../src/modules/subscription-billing/webhooks/webhook-events.repository.js"),
  ]);
  const digests: string[] = [];
  for (const privacyCanary of ["private-stripe-body-one", "private-stripe-body-two"]) {
    const events = new InMemoryWebhookEventRepository();
    await withSignedF1Webhook({ events, resolveImpoundPaymentReference: async () => null }, {
      reference: "patio:00000000-0000-4000-8000-000000000001", resourceId: "pi_privacy", chargeId: "ch_privacy",
      ledgerReference: "pcl_privacy", paidAt: new Date("2026-12-28T12:00:00Z"),
      receivedAt: new Date("2026-12-28T12:01:00Z"), privacyCanary,
    }, async ({ post, drain, eventId, bodyDigest, signature, logs, responses }) => {
      assert.equal(await post(false), 401);
      assert.deepEqual(events.all(), []);
      assert.equal(await post(true), 200);
      assert.equal(await post(true), 200);
      assert.equal(events.all().length, 1);
      assert.equal((await events.find("stripe", eventId))?.bodyDigest, bodyDigest);
      assert.equal(await drain(), "pending_reconciliation", "sem consumidor financeiro, o aviso permanece pendente");
      assert.ok(logs.length >= responses.length);
      const persisted = JSON.stringify({ rows: events.all(), logs, responses });
      for (const value of [privacyCanary, signature]) assert.equal(persisted.includes(value), false);
      digests.push(bodyDigest);
    });
  }
  assert.equal(digests.length, 2);
  assert.notEqual(digests[0], digests[1], "corpos distintos produzem digests distintos");
});

const intentId = randomUUID(), payoutId = randomUUID();
const receipt = (changes: Partial<PayoutReceiptFact> = {}): PayoutReceiptFact => ({
  ownPayment: true, channel: "NEW", kind: "PRIMARY", expectedCents: 10_250n, accumulatedCents: 10_250n,
  confirmedAt: "2026-12-28T12:00:00Z", refundCase: null, ...changes,
});
const facts = (changes: Partial<PayoutReconciliationFacts> = {}): PayoutReconciliationFacts => ({
  intentId, payoutId, settled: true, paidAt: new Date("2026-12-28T12:00:00Z"), grossCents: 10_250n, hasBook: false,
  parts: { total: 2, settled: 2, amountCents: 10_000n, creditedCents: 10_000n }, retainedCents: 0n, receipts: [receipt()], ...changes,
});

test("F3 · estado da conferência: quitação sozinha não prova repasse e só fecha com todas as partes creditadas", () => {
  const cases: [Partial<PayoutReconciliationFacts>, string][] = [
    [{}, "reconciled"],
    [{ settled: false, paidAt: null, receipts: [] }, "not_settled"],
    [{ receipts: [] }, "awaiting_confirmation"],
    [{ parts: { total: 2, settled: 1, amountCents: 10_000n, creditedCents: 700n } }, "awaiting_credits"],
    [{ retainedCents: 1n }, "awaiting_credits"],
  ];
  for (const [changes, state] of cases) {
    const result = toPayoutReconciliation(facts(changes));
    assert.deepEqual([result.state, result.divergences], [state, []], state);
  }
});

test("F3 · divergência sai só dos fatos gravados e nunca deixa o pagamento conferido", () => {
  const duplicate = receipt({ ownPayment: false, channel: "LEGACY", kind: "DUPLICATE_HELD", refundCase: "RECOVERY_REQUIRED", accumulatedCents: 20_000n });
  const cases: [Partial<PayoutReconciliationFacts>, string[]][] = [
    [{ receipts: [receipt(), duplicate] }, ["duplicate_payment"]],
    [{ receipts: [receipt({ accumulatedCents: 10_251n })] }, ["paid_above_expected"]],
    [{ settled: false }, ["receipt_without_settled_payment"]],
    [{ dispatchNeedsReview: true }, ["payout_dispatch_needs_review"]],
    [{ settled: false, receipts: [receipt({ accumulatedCents: 10_300n }), duplicate] }, ["duplicate_payment", "paid_above_expected", "receipt_without_settled_payment"]],
  ];
  for (const [changes, divergences] of cases) {
    const result = toPayoutReconciliation(facts(changes));
    assert.deepEqual([result.state, result.divergences], ["needs_review", divergences]);
  }
});

test("F3 · GR-03: o esperado é o total do livro da cobrança, não o recibo histórico", () => {
  // Livro R$ 105,00; recibo histórico R$ 102,50. O veredito olha o livro, não o recibo.
  const received = (accumulatedCents: bigint) => receipt({ expectedCents: 10_250n, accumulatedCents });
  const book = { grossCents: 10_500n, hasBook: true };
  const exact = toPayoutReconciliation(facts({ ...book, receipts: [received(10_500n)] }));
  assert.deepEqual([exact.state, exact.divergences], ["reconciled", []], "receber exatamente o total do livro fecha sem divergência");
  const lesser = toPayoutReconciliation(facts({ ...book, receipts: [received(10_499n)] }));
  assert.deepEqual([lesser.state, lesser.divergences], ["reconciled", []], "um centavo a menos não é pagamento a maior");
  const greater = toPayoutReconciliation(facts({ ...book, receipts: [received(10_501n)] }));
  assert.deepEqual([greater.state, greater.divergences], ["needs_review", ["paid_above_expected"]], "um centavo a mais continua acusado");
});

test("F3 · GR-03: sem livro a conferência mantém o comportamento atual (recibo do próprio pagamento)", () => {
  const legacy = toPayoutReconciliation(facts({
    grossCents: 10_500n, hasBook: false,
    receipts: [receipt({ expectedCents: 10_250n, accumulatedCents: 10_500n })],
  }));
  assert.deepEqual([legacy.state, legacy.divergences], ["needs_review", ["paid_above_expected"]],
    "sem livro, receber 105,00 frente a recibo histórico de 102,50 continua a maior");
});

type Scope = { scopeType: "ORGANIZATION" } | { scopeType: "YARD"; resourceId: string };

async function setup(scopes: Scope[], found: PayoutReconciliationFacts | null, resolveAuthorization?: PersistentAuthorizationResolver) {
  const [{ default: express }, { createPayoutRouter }, { PayoutReconciliationService }, { getMemoryUserAccessScopeStoreForTests }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/payouts/payout-reconciliation.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"), import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  if (scopes.length > 0) await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: scopes as never });
  const reads: { reach: PayoutLedgerReach; intentId: string }[] = [];
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(undefined, undefined, resolveAuthorization, async () => new PayoutReconciliationService({
    find: async (reach, id) => { reads.push({ reach, intentId: id }); return found; },
  })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/reconciliation`;
  return {
    tenantId, reads,
    get: async (role: Role, path = `/${intentId}`) => {
      const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "conferencia@example.invalid", roles: [role] });
      const response = await fetch(`${url}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      return { status: response.status, body: await response.json() as Record<string, any> };
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("F3 · a rota devolve só os campos da allowlist e recorta pela sessão", async () => {
  const yardId = randomUUID();
  for (const [scopes, yardIds] of [[[{ scopeType: "YARD", resourceId: yardId }], [yardId]], [[{ scopeType: "ORGANIZATION" }], undefined], [[], []]] as [Scope[], string[] | undefined][]) {
    const h = await setup(scopes, facts({ receipts: [{ ...receipt(), payment_ref: "ch_secreto", evidence_ref: "evidencia" } as PayoutReceiptFact] }));
    try {
      const { status, body } = await h.get("finance");
      assert.equal(status, 200);
      assert.deepEqual(body, {
        intentId, payoutId, state: "reconciled", paidAt: "2026-12-28T12:00:00.000Z", expectedAmount: "102.50",
        credits: { parts: 2, settledParts: 2, amount: "100.00", creditedAmount: "100.00", retainedAmount: "0.00" },
        receipts: [{ ownPayment: true, channel: "NEW", kind: "PRIMARY", expectedAmount: "102.50", receivedAmount: "102.50", confirmedAt: "2026-12-28T12:00:00Z", refundCase: null }],
        divergences: [],
      });
      assert.deepEqual(h.reads.map(({ reach, intentId: id }) => [reach.tenantId, reach.yardIds, id]), [[h.tenantId, yardIds, intentId]]);
    } finally { await h.close(); }
  }
});

test("F3 · inexistente, fora do alcance e identificador inválido respondem o mesmo 404; consulta desconhecida é 422", async () => {
  const h = await setup([{ scopeType: "ORGANIZATION" }], null);
  try {
    const missing = await h.get("finance"), invalid = await h.get("finance", "/nao-e-um-id");
    assert.deepEqual([missing.status, invalid.status], [404, 404]);
    assert.deepEqual([invalid.body.error.code, invalid.body.error.message], [missing.body.error.code, missing.body.error.message]);
    assert.equal((await h.get("finance", `/${intentId}?tenantId=${randomUUID()}`)).status, 422);
    assert.equal(h.reads.length, 1);
  } finally { await h.close(); }
});

test("G1 · conferência do pagamento mostra despacho pendente após o limite", async () => {
  const h = await setup([{ scopeType: "ORGANIZATION" }], facts({ dispatchNeedsReview: true }));
  try {
    const { status, body } = await h.get("finance");
    assert.equal(status, 200);
    assert.deepEqual([body.state, body.divergences], ["needs_review", ["payout_dispatch_needs_review"]]);
  } finally { await h.close(); }
});

test("F3 · exige operação e tela, e recusa a plataforma antes de ler", async () => {
  const read: Permission = "payouts:read", screen: Permission = "screen:finance.payouts";
  let role: Role = "finance";
  let permissions: Permission[] = [];
  const h = await setup([{ scopeType: "ORGANIZATION" }], facts(), async () => ({ source: "persistent_rbac", roles: [role], permissions }));
  try {
    for (const [granted, status] of [[[read], 403], [[screen], 403], [[read, screen], 200]] as [Permission[], number][]) {
      permissions = granted;
      assert.equal((await h.get(role)).status, status, granted.join("+"));
    }
    for (role of ["super_admin", "platform_admin"] as const) {
      const refused = await h.get(role);
      assert.deepEqual([refused.status, refused.body.error?.reason], [403, "platform_identity_forbidden"], role);
    }
    assert.equal(h.reads.length, 1);
  } finally { await h.close(); }
});

test("CA-13 · conferência usa o livro do pagamento recebido e não escolhe entre livros sem vínculo", async (t) => {
  const { RlsPrismaPayoutReconciliationReader } = await import("../src/modules/payouts/payout-reconciliation-prisma.repository.js");
  const { PayoutError } = await import("../src/modules/payouts/payout.types.js");
  type Book = { paymentRef: string | null; amountCents: string };
  const first = { paymentRef: "ch_boleto", amountCents: "10100" };
  const paid = { paymentRef: "ch_pix", amountCents: "10300" };
  const run = async (books: Book[], paymentRef: string | null = "ch_pix") => {
    let query = 0;
    const tx = {
      $executeRaw: async () => 0,
      $queryRaw: async () => ++query === 1 ? [{
        id: payoutId, process_id: randomUUID(), settled: true, settled_at: new Date("2026-12-28T12:00:00Z"),
        gross_cents: 10_000n, has_book: books.length > 0, books, payment_ref: paymentRef,
        parts: 1, settled_parts: 1, amount_cents: 10_000n, credited_cents: 10_000n, retained_cents: 0n,
        dispatch_needs_review: false,
      }] : [],
    } as unknown as Prisma.TransactionClient;
    const client = { $transaction: async (work: (unit: Prisma.TransactionClient) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
    return new RlsPrismaPayoutReconciliationReader(client).find({ tenantId: randomUUID() }, intentId);
  };
  for (const books of [[first, paid], [paid, first]]) {
    await t.test(`livro pago na posição ${books.indexOf(paid) + 1}`, async () => {
      const result = await run(books);
      assert.equal(result?.grossCents, 10_300n);
      assert.equal(result?.hasBook, true);
    });
  }
  await t.test("sem livro mantém o bruto; único retrato ainda não enviado mantém o total congelado", async () => {
    assert.equal((await run([]))?.grossCents, 10_000n);
    assert.equal((await run([{ ...paid, paymentRef: null }], null))?.grossCents, 10_300n);
  });
  for (const books of [[first, { ...paid, paymentRef: null }], [first], [paid, { ...paid }]]) {
    await t.test("vínculo ausente, incompatível ou ambíguo exige conferência", async () => {
      await assert.rejects(run(books), (error: unknown) =>
        error instanceof PayoutError && error.statusCode === 409 && error.code === "CONFLICT" &&
        error.reason === "payout_book_unresolved");
    });
  }
});
