import type { BillingHttpClient } from "../../http/billing-http.client.js";
import type { ProviderEnvironment } from "../../../vault/vault.repository.js";
import type { VaultService } from "../../../vault/vault.service.js";
import { StripePaymentAdapter } from "./stripe.adapter.js";

export function createStripeAdapter(
  client: BillingHttpClient,
  vault: Pick<VaultService, "readSecretForProvider">,
): StripePaymentAdapter {
  const environment = client.environment as ProviderEnvironment;
  return new StripePaymentAdapter(client, async (kind) => {
    const secret = await vault.readSecretForProvider("stripe", environment, kind);
    return secret?.reveal() ?? null;
  }, undefined, undefined, environment === "production");
}

export { StripePaymentAdapter } from "./stripe.adapter.js";
