type ProviderDefinition = {
  readonly kind: "payment" | "invoice";
  readonly credentialKinds: readonly ("api_token" | "webhook_secret")[];
  readonly adapterAvailable: boolean;
  readonly supportedMethods: readonly string[];
  readonly apiTokenPattern: { readonly sandbox: RegExp; readonly production: RegExp } | null;
};
const invoice: ProviderDefinition = { kind: "invoice", credentialKinds: ["api_token", "webhook_secret"], adapterAvailable: false, supportedMethods: [], apiTokenPattern: null };
export const providerCatalog = {
  stripe: { kind: "payment", credentialKinds: ["api_token", "webhook_secret"], adapterAvailable: true, supportedMethods: ["pix", "credit_card"] as const, apiTokenPattern: { sandbox: /^(sk|rk)_test_[A-Za-z0-9]{16,}$/, production: /^(sk|rk)_live_[A-Za-z0-9]{16,}$/ } },
  asaas: { kind: "payment", credentialKinds: ["api_token", "webhook_secret"], adapterAvailable: false, supportedMethods: ["pix", "credit_card", "debit_card", "boleto"], apiTokenPattern: null },
  focusnfe: invoice, nfeio: invoice, plugnotas: invoice, webmaniabr: invoice, notagateway: invoice,
} satisfies Record<string, ProviderDefinition>;
export function isProviderAdapterAvailable(provider: string): boolean {
  return Object.hasOwn(providerCatalog, provider) &&
    providerCatalog[provider as keyof typeof providerCatalog].adapterAvailable;
}

export function matchesEnvironmentPattern(provider: keyof typeof providerCatalog, environment: "sandbox" | "production", plaintext: string): boolean {
  const pattern = providerCatalog[provider].apiTokenPattern;
  return pattern === null || pattern[environment].test(plaintext);
}
