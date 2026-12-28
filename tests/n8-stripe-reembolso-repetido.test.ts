import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ProviderUnavailableError, ProviderValidationError } from "../src/modules/subscription-billing/providers/http/billing-errors.js";
import { chargeId, fakeStripe, received } from "./helpers/n8-stripe-refund-server.js";

test("T-REFUND-DISPUTE disputa aberta confirmada recusa sem POST", async (t) => {
  const stripe = await fakeStripe(t);
  stripe.setDispute(true, "needs_response");
  const [result] = await Promise.allSettled([
    stripe.newAdapter().refund(chargeId, 3_000, { idempotencyKey: "open-dispute" }),
  ]);
  assert.equal(stripe.posts.length, 0, "A disputa aberta deve impedir o POST");
  assert.equal(result.status, "rejected");
  assert.ok(result.reason instanceof ProviderValidationError);
  assert.equal(result.reason.message, "The charge has an open Stripe dispute.");
  assert.ok(stripe.requests.includes("/disputes?charge=ch_refund"));
});

test("T-REFUND-DISPUTE-INCONCLUSIVA exige prova antes de enviar POST", async (t) => {
  const stripe = await fakeStripe(t);
  const opts = { idempotencyKey: "unknown-dispute" };
  for (const [flag, status] of [[undefined, undefined], [true, undefined], [true, "unknown"]] as const) {
    stripe.setDispute(flag, status);
    await assert.rejects(stripe.newAdapter().refund(chargeId, 3_000, opts), ProviderValidationError);
    assert.equal(stripe.posts.length, 0);
  }
});

test("T-REFUND-DISPUTE-ENCERRADA consulta o estado quando a cobrança segue marcada", async (t) => {
  const stripe = await fakeStripe(t);
  stripe.setDispute(true, "warning_closed");
  const receipt = await stripe.newAdapter().refund(chargeId, 3_000, { idempotencyKey: "closed-warning" });
  assert.deepEqual(receipt, { chargeId, status: "partially_refunded" });
  assert.deepEqual(stripe.requests.slice(-2), ["/disputes?charge=ch_refund", "/refunds"]);
  assert.equal(stripe.posts.length, 1);
});

test("T-REFUND-DISPUTE-REPLAY reaproveita recibo confirmado sem consultar a disputa", async (t) => {
  const stripe = await fakeStripe(t);
  const opts = { idempotencyKey: "confirmed-before-dispute" };
  const receipt = await stripe.newAdapter().refund(chargeId, 3_000, opts);
  assert.deepEqual(receipt, { chargeId, status: "partially_refunded" });
  stripe.forgetKeys();
  for (const [flag, status] of [[true, "needs_response"], [undefined, undefined]] as const) {
    stripe.setDispute(flag, status);
    assert.deepEqual(await stripe.newAdapter().refund(chargeId, 3_000, opts), receipt);
  }
  assert.equal(stripe.posts.length, 1);
  assert.ok(!stripe.requests.some((path) => path.startsWith("/disputes?")));
});

test("T-N9-G3-01 chave descartada pelo Stripe mantém uma devolução de 3000", async (t) => {
  const stripe = await fakeStripe(t);
  const opts = { idempotencyKey: "expired-key" };
  const first = await stripe.newAdapter().refund(chargeId, 3_000, opts);
  stripe.forgetKeys();
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 3_000, opts), first);
  assert.equal(stripe.refunded(), 3_000);
  assert.equal(stripe.posts.length, 1);
  const post = stripe.posts[0]!;
  assert.equal(post.key, "refund:request:expired-key");
  assert.equal(new URLSearchParams(post.body).get("metadata[refund_key_hash]"),
    createHash("sha256").update(post.key).digest("hex"));
  assert.ok(!post.body.includes(opts.idempotencyKey));
});

test("T-N9-G2-01 rejeita cobrança expandida divergente ou sem id", async (t) => {
  for (const scenario of ["other-charge", "missing-charge-id"] as const) {
    const stripe = await fakeStripe(t, scenario);
    await assert.rejects(stripe.newAdapter().refund(chargeId, 3_000, { idempotencyKey: scenario }),
      ProviderUnavailableError);
    assert.equal(stripe.posts.length, 1);
  }
});

test("T-N9-G3-02 encontra a operação na segunda página sem POST", async (t) => {
  const stripe = await fakeStripe(t, "paged");
  const firstKey = { idempotencyKey: "first-page-target" };
  const first = await stripe.newAdapter().refund(chargeId, 3_000, firstKey);
  await stripe.newAdapter().refund(chargeId, 3_000, { idempotencyKey: "newer" });
  stripe.forgetKeys();
  const before = stripe.requests.length;
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 3_000, firstKey), first);
  const pages = stripe.requests.slice(before).filter((path) => path.startsWith("/refunds?"));
  assert.equal(pages.length, 2);
  assert.equal(new URL(pages[1]!, "http://stripe.test").searchParams.get("starting_after"), "re_2");
  assert.equal(stripe.posts.length, 2);
  assert.equal(stripe.refunded(), 6_000);
});

test("T-N9-G3-03 falha na listagem não envia POST", async (t) => {
  const stripe = await fakeStripe(t, "list-down");
  await assert.rejects(stripe.newAdapter().refund(chargeId, 3_000, { idempotencyKey: "list-down" }),
    ProviderUnavailableError);
  assert.equal(stripe.posts.length, 0);
  assert.equal(stripe.refunded(), 0);
});

test("T-N9-G3-04 rejeita a cobrança divergente na listagem sem POST", async (t) => {
  const stripe = await fakeStripe(t, "list-other-charge");
  const opts = { idempotencyKey: "list-mismatch" };
  await stripe.newAdapter().refund(chargeId, 3_000, opts);
  await assert.rejects(stripe.newAdapter().refund(chargeId, 3_000, opts), ProviderUnavailableError);
  assert.equal(stripe.posts.length, 1);
});

test("T-N9-G3-05 reembolso pendente ou falho encontrado não vira sucesso", async (t) => {
  for (const scenario of ["pending", "failed"] as const) {
    const stripe = await fakeStripe(t, scenario);
    const opts = { idempotencyKey: scenario };
    await stripe.newAdapter().refund(chargeId, 3_000, opts);
    stripe.forgetKeys();
    assert.deepEqual(await stripe.newAdapter().refund(chargeId, 3_000, opts), { chargeId, status: "unknown" });
    assert.equal(stripe.posts.length, 1);
  }
});

test("T-N8-01 mesmo parcial em outro adaptador devolve uma vez e repete a resposta", async (t) => {
  const stripe = await fakeStripe(t);
  const opts = { idempotencyKey: "partial-a" };
  const first = await stripe.newAdapter().refund(chargeId, 3_000, opts);
  const replay = await stripe.newAdapter().refund(chargeId, 3_000, opts);
  assert.equal(stripe.applied(), 1);
  assert.equal(stripe.refunded(), 3_000);
  assert.deepEqual(replay, first);
  assert.deepEqual(first, { chargeId, status: "partially_refunded" });
  assert.equal(stripe.posts.length, 1);
  assert.match(stripe.posts[0]!.key ?? "", /^refund:/);
});

test("T-N8-02 chaves distintas de mesmo valor devolvem duas vezes", async (t) => {
  const stripe = await fakeStripe(t);
  const adapter = stripe.newAdapter();
  await adapter.refund(chargeId, 3_000, { idempotencyKey: "first" });
  await adapter.refund(chargeId, 3_000, { idempotencyKey: "second" });
  assert.equal(stripe.applied(), 2);
  assert.equal(stripe.refunded(), 6_000);
  assert.notEqual(stripe.posts[0]?.key, stripe.posts[1]?.key);
});

test("T-N8-03 parcial sem chave ou com chave em branco recusa sem rede", async (t) => {
  const stripe = await fakeStripe(t);
  const adapter = stripe.newAdapter();
  await assert.rejects(adapter.refund(chargeId, 1_000), ProviderValidationError);
  await assert.rejects(adapter.refund("cs_local", 1_000, { idempotencyKey: " " }), ProviderValidationError);
  assert.deepEqual(stripe.requests, []);
});

test("T-N8-04 saldo zerado permite repetir a operação que o zerou e o parcial anterior", async (t) => {
  const stripe = await fakeStripe(t);
  const adapter = stripe.newAdapter();
  const firstKey = { idempotencyKey: "first" };
  const lastKey = { idempotencyKey: "last" };
  const first = await adapter.refund(chargeId, 4_000, firstKey);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 4_000, firstKey), first);
  const last = await adapter.refund(chargeId, 6_000, lastKey);
  assert.equal(stripe.refunded(), received);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 6_000, lastKey), last);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 4_000, firstKey), last);
  assert.equal(first.status, "partially_refunded");
  assert.equal(last.status, "refunded");
  assert.equal(stripe.applied(), 2);
  assert.equal(stripe.posts.length, 2);
});

test("T-N8-05 resposta de valor diferente não confirma reembolso", async (t) => {
  const stripe = await fakeStripe(t, "amount");
  await assert.rejects(stripe.newAdapter().refund(chargeId, 1_000, { idempotencyKey: "amount" }), ProviderUnavailableError);
});

test("T-N8-06 resposta de outra cobrança não confirma reembolso", async (t) => {
  const stripe = await fakeStripe(t, "payment");
  await assert.rejects(stripe.newAdapter().refund(chargeId, 1_000, { idempotencyKey: "payment" }), ProviderUnavailableError);
});

test("T-N8-07 resposta perdida é erro e repetir com a mesma chave confirma sem devolver de novo", async (t) => {
  const stripe = await fakeStripe(t, "lost");
  const opts = { idempotencyKey: "lost" };
  await assert.rejects(stripe.newAdapter().refund(chargeId, received, opts));
  assert.equal(stripe.applied(), 1);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, received, opts), { chargeId, status: "refunded" });
  assert.equal(stripe.applied(), 1);
  assert.equal(stripe.posts.length, 1);
});

test("T-N8-08 5xx é erro e permite tentar a mesma operação novamente", async (t) => {
  const stripe = await fakeStripe(t, "5xx");
  const opts = { idempotencyKey: "retry" };
  await assert.rejects(stripe.newAdapter().refund(chargeId, 5_000, opts), ProviderUnavailableError);
  assert.equal(stripe.applied(), 0);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 5_000, opts), { chargeId, status: "partially_refunded" });
  assert.equal(stripe.applied(), 1);
  assert.deepEqual(stripe.posts[1], stripe.posts[0]);
});

test("T-N8-09 total sem chave usa chave da cobrança e repete após zerar saldo", async (t) => {
  const stripe = await fakeStripe(t);
  const first = await stripe.newAdapter().refund(chargeId);
  assert.deepEqual(first, { chargeId, status: "refunded" });
  assert.deepEqual(await stripe.newAdapter().refund(chargeId), first);
  assert.equal(stripe.applied(), 1);
  assert.match(stripe.posts[0]!.key ?? "", /^refund:/);
  assert.equal(stripe.posts.length, 1);
  assert.equal(new URLSearchParams(stripe.posts[0]!.body).has("amount"), false);
});

test("T-N8-10 resposta pendente continua desconhecida", async (t) => {
  const stripe = await fakeStripe(t, "pending");
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 1_000, { idempotencyKey: "pending" }), {
    chargeId, status: "unknown",
  });
});

test("T-N8-11 reutilizar chave com outro valor dá erro e mantém uma devolução", async (t) => {
  const stripe = await fakeStripe(t);
  const opts = { idempotencyKey: "same" };
  await stripe.newAdapter().refund(chargeId, 1_000, opts);
  await assert.rejects(stripe.newAdapter().refund(chargeId, 2_000, opts), ProviderUnavailableError);
  await assert.rejects(stripe.newAdapter().refund(chargeId, undefined, opts), ProviderUnavailableError);
  assert.equal(stripe.applied(), 1);
  assert.equal(stripe.refunded(), 1_000);
  assert.equal(stripe.posts.length, 1);
});

test("T-N8-12 500 gravado pelo Stripe só vira sucesso com confirmação da listagem", async (t) => {
  const stripe = await fakeStripe(t, "cached-5xx");
  const opts = { idempotencyKey: "cached-failure" };
  await assert.rejects(stripe.newAdapter().refund(chargeId, 5_000, opts), ProviderUnavailableError);
  assert.deepEqual(await stripe.newAdapter().refund(chargeId, 5_000, opts), { chargeId, status: "partially_refunded" });
  assert.equal(stripe.applied(), 1);
  assert.equal(stripe.posts.length, 1);
});
