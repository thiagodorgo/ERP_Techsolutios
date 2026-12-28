import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import { assertChargeProcessInScopeInTx } from "../src/modules/charging/charge.process-access.js";
import { runPatioChargeDispatch } from "../src/modules/impound-payments/patio-charge.dispatch.js";
import { InMemoryPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.repository.js";
import { BillingHttpClient, type BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

const now = new Date("2027-02-01T01:45:00Z");
const minute = 60_000;
const at = (minutes: number) => new Date(+now + minutes * minute);
const client = () => new BillingHttpClient({
  provider: "stripe", environment: "sandbox", channelEnabled: false, allowLocalHosts: false, nodeEnv: "test",
});

test("J3-1 · guarda do E8 aceita concessão nominal e devolve 404 para outro pátio", async () => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const userId = "10000000-0000-4000-8000-000000000002";
  const otherUserId = "10000000-0000-4000-8000-000000000003";
  const yardId = "10000000-0000-4000-8000-000000000004";
  const otherYardId = "10000000-0000-4000-8000-000000000005";
  const accountId = "10000000-0000-4000-8000-000000000006";
  const profileId = "10000000-0000-4000-8000-000000000007";
  const grants = new Map([[otherUserId, otherYardId]]);
  const tx = {
    async $queryRaw(sql: TemplateStringsArray, organization: string, id: string) {
      assert.equal(organization, tenantId);
      if (sql[0].includes("FROM yards")) {
        assert.equal(id, yardId);
        return [{ id, financial_account_id: accountId }];
      }
      assert.match(sql[0], /FROM users/);
      assert.ok(id === userId || id === otherUserId);
      return [{ id }];
    },
    userAccessScope: {
      async findMany({ where }: { where: { tenant_id: string; user_id: string } }) {
        assert.equal(where.tenant_id, tenantId);
        const grantedYard = grants.get(where.user_id);
        return grantedYard ? [{ scope_type: "YARD", yard_id: grantedYard }] : [];
      },
    },
    user: { findFirst: async () => ({ branch_id: null }) },
  } as unknown as Prisma.TransactionClient;
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: [] };
  const process = { yard_id: yardId, profile_id: profileId };
  const notFound = { statusCode: 404, code: "CHARGE_PROCESS_NOT_FOUND" };

  await assert.rejects(() => assertChargeProcessInScopeInTx(tx, actor, process), notFound);
  await assert.rejects(() => assertChargeProcessInScopeInTx(tx, { ...actor, userId: otherUserId }, process), notFound);
  grants.set(userId, yardId);
  assert.deepEqual(await assertChargeProcessInScopeInTx(tx, actor, process), { yardFinancialAccountId: accountId });
});

test("T-1 F1a · despacho real, seleção vencida, A e B, rearme e espera crescente", async t => {
  const dispatch = new InMemoryPatioChargeRepository();
  const stripe = new StripePaymentAdapter(client(), async () => null);
  const row = dispatch.add({
    tenantId: "tenant", intentId: "intent", ledgerId: "ledger", provider: "stripe", method: "pix",
    amountCents: 1100, dueDate: "2027-02-01", externalReference: "pcl_test",
    payerName: "Teste", payerDocument: "00000000000",
  }, at(-60));
  t.mock.method(stripe, "ensureCustomer", async () => ({ customerId: "cus_test" }));
  t.mock.method(stripe, "createCharge", async () => ({ chargeId: "pi_real", status: "pending", payUrl: "https://checkout.stripe.com/test" }));
  assert.equal((await runPatioChargeDispatch({ repo: dispatch, ports: { stripe }, now: () => at(-60) })).outcomes.sent, 1);
  const chargeId = dispatch.done.find(result => result.ledgerId === row.ledgerId)?.done.providerChargeId;
  assert.equal(chargeId, "pi_real");

  const { recoveryCandidate, recoverySchedule } = await import("../src/modules/impound-payments/impound-payment.recovery.js");
  const open = {
    status: "pending", expiresAt: at(60), nextCheckAt: at(-1),
    intentChargeId: chargeId, refChargeId: null, ledgerChargeId: null,
  };
  assert.deepEqual(recoveryCandidate(open, now), { kind: "A", resourceId: "pi_real" });
  assert.equal(recoveryCandidate({ ...open, nextCheckAt: at(1) }, now), null);
  assert.equal(recoveryCandidate({ ...open, intentChargeId: null }, now), null);
  assert.deepEqual(recoveryCandidate({ ...open, status: "expired", nextCheckAt: null,
    intentChargeId: null, ledgerChargeId: chargeId }, now), { kind: "A", resourceId: "pi_real" });
  assert.equal(recoveryCandidate({ ...open, status: "expired", nextCheckAt: null, closedAt: at(-1) }, now), null);
  for (const settlementId of ["notice", "E8"]) {
    const repair = { settlementId, providerChargeId: "ch_original", providerIntentId: "pi_real", provedAt: at(-5) };
    assert.deepEqual(recoveryCandidate({ ...open, status: "settled", scanComplete: true, repair }, now),
      { kind: "B", resourceId: "pi_real", ...repair });
  }
  assert.equal(recoveryCandidate({ ...open, status: "settled", scanComplete: true }, now), null);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(attempts =>
    recoverySchedule({ kind: "retry" }, attempts, now, at(3000)).nextCheckAt),
  [15, 30, 60, 120, 240, 480, 1440, 1440].map(at));
  assert.equal(+recoverySchedule({ kind: "retry", retryAfterMs: 20 * minute }, 0, now, at(10)).nextCheckAt!, +at(20));
  assert.equal(recoverySchedule({ kind: "page", scan: { from: at(-60), through: now, cursor: "evt_cursor" } }, 4, now, at(100)).attempts, 4);
});

test("T-2 F1a · páginas Stripe e releitura pelo evt_ real da cobrança histórica", async t => {
  const transport = client();
  const stripe = new StripePaymentAdapter(transport, async () => "sandbox", () => now, undefined, false);
  const requests: BillingHttpRequest[] = [];
  let mode: "normal" | "repeat" | "missing" = "normal";
  const second = Math.floor(+at(-10) / 1000);
  const externalReference = "patio:intent";
  const charge = (id: string) => ({
    id, payment_intent: "pi_real", currency: "brl", amount_captured: 1100, captured: true, paid: true,
  });
  const event = (id: string, ch: string, extra = {}, previous?: number) => ({
    id, type: previous === undefined ? "charge.captured" : "charge.updated", created: second, livemode: false, ...extra,
    data: {
      object: { ...charge(ch), amount_captured: previous === undefined ? 1100 : 900 },
      ...(previous === undefined ? {} : { previous_attributes: { amount_captured: previous } }),
    },
  });
  const newest = event("evt_newest", "ch_original", {}, 400);
  const first = event("evt_first", "ch_original");
  t.mock.method(transport, "request", async (request: BillingHttpRequest) => {
    requests.push(request);
    const url = new URL(request.path, "https://example.invalid");
    let body: unknown;
    if (mode === "missing" && url.pathname === "/events/evt_newest") {
      return { status: 404, headers: {}, json: async () => ({}), text: async () => "" };
    }
    if (mode === "repeat" && url.pathname === "/events") {
      body = { has_more: true, data: [event("evt_connect", "ch_original")] };
    } else if (url.pathname === "/events") {
      body = url.searchParams.has("starting_after")
        ? { has_more: false, data: [first, event("evt_same_second", "ch_original"), event("evt_no_increment", "ch_original", {}, 900)] }
        : { has_more: true, data: [newest, event("evt_other_charge", "ch_other"),
          event("evt_live", "ch_original", { livemode: true }), event("evt_connect", "ch_original", { account: "acct_other" })] };
    } else if (url.pathname === "/events/evt_newest") body = newest;
    else if (url.pathname === "/checkout/sessions/cs_real") {
      body = { id: "cs_real", currency: "brl", amount_total: 1100, payment_intent: "pi_real",
        metadata: { external_reference: externalReference } };
    } else if (url.pathname === "/payment_intents/pi_real") {
      body = { id: "pi_real", currency: "brl", amount: 1100, latest_charge: "ch_other",
        metadata: { external_reference: externalReference } };
    } else if (url.pathname === "/charges/ch_original") body = charge("ch_original");
    else assert.fail("Caminho Stripe inesperado " + url.pathname);
    return { status: 200, headers: {}, json: async () => body, text: async () => JSON.stringify(body) };
  });
  const target = { resourceId: "cs_real", externalReference, providerChargeId: "ch_original", providerIntentId: "pi_real" };
  const window = { from: new Date(second * 1000 + 777), through: now };
  const page = await stripe.listPatioEvents({ ...target, ...window });
  assert.deepEqual(page.events.map(row => row.eventId), ["evt_newest"]);
  assert.equal(page.nextCursor, "evt_connect");
  const following = await stripe.listPatioEvents({ ...target, ...window, cursor: page.nextCursor });
  assert.deepEqual(following.events.map(row => row.eventId), ["evt_first", "evt_same_second"]);
  assert.equal(following.nextCursor, undefined);
  const reread = await stripe.readPatioEvent(target, "evt_newest");
  assert.deepEqual(reread, {
    eventId: "evt_newest", kind: "charge.updated", occurredAt: new Date(second * 1000).toISOString(),
    externalReference, chargeId: "cs_real", providerChargeId: "ch_original", providerIntentId: "pi_real",
  });
  const pages = requests.filter(request => request.path.startsWith("/events?"))
    .map(request => new URL(request.path, "https://example.invalid").searchParams);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]?.get("limit"), "100");
  assert.equal(pages[0]?.get("created[gte]"), String(second));
  assert.equal(pages[0]?.get("created[lte]"), String(Math.floor(+window.through / 1000)));
  assert.equal(pages[0]?.getAll("types[]").length, 10);
  assert.equal(pages[1]?.get("starting_after"), "evt_connect");
  mode = "repeat";
  await assert.rejects(stripe.listPatioEvents({ ...target, ...window, cursor: "evt_connect" }), /Invalid event in Stripe page/);
  mode = "missing";
  assert.equal(await stripe.readPatioEvent(target, "evt_newest"), null);
  assert.ok(requests.every(request => request.method === "GET" && request.headers?.Authorization === "Bearer sandbox"));
});
