import assert from "node:assert/strict";
import test from "node:test";

import { getProviderCatalogEntry } from "../src/modules/subscription-billing/providers/provider.catalog.js";

test("T-CAT-01 · catálogo Stripe publica somente as pendências de homologação vigentes", () => {
  const stripe = getProviderCatalogEntry("stripe");
  assert.ok(stripe);
  assert.equal(stripe.pendingHomologation.includes("balance_transaction_refetch_for_fee"), false);
  assert.ok(stripe.pendingHomologation.includes("confirmation_event_delay"));
  assert.ok(stripe.pendingHomologation.includes("form_encoded_body"));
  assert.ok(stripe.pendingHomologation.includes("idempotency_key_header"));
});
