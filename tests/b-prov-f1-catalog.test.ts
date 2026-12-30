import { test } from "node:test";
import assert from "node:assert/strict";
import { providerCatalog, matchesEnvironmentPattern } from "../src/modules/provider-connections/provider-connections.catalog.js";

test("F1 catálogo fechado identifica tipo e disponibilidade", () => {
  assert.deepEqual(Object.keys(providerCatalog).sort(), ["asaas", "focusnfe", "nfeio", "notagateway", "plugnotas", "stripe", "webmaniabr"]);
  assert.equal(providerCatalog.stripe.kind, "payment");
  assert.equal(providerCatalog.focusnfe.kind, "invoice");
  assert.deepEqual(Object.entries(providerCatalog).filter(([, provider]) => provider.adapterAvailable).map(([name]) => name), ["stripe"]);
  assert.deepEqual(providerCatalog.stripe.supportedMethods, ["pix", "credit_card"]);
});
test("F1 credencial Stripe respeita o ambiente", () => {
  assert.equal(matchesEnvironmentPattern("stripe", "sandbox", "sk_test_1234567890123456"), true);
  assert.equal(matchesEnvironmentPattern("stripe", "production", "sk_test_1234567890123456"), false);
  assert.equal(matchesEnvironmentPattern("stripe", "production", "rk_live_1234567890123456"), true);
  assert.equal(matchesEnvironmentPattern("asaas", "production", "unclassified"), true);
});
