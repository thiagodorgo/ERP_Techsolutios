import type { NfseIssuerPort } from "../../nfse-issuer.port.js";

export const PRIVATE_NFSE_CONTRACTS = Object.freeze({ FOCUSNFE: "focus-v2", NFEIO: "nfeio-v1", PLUGNOTAS: "2.4.2" } as const);
export type PrivateNfseProvider = keyof typeof PRIVATE_NFSE_CONTRACTS;
/** Dados não secretos da versão fiscal. Nunca contém token ou certificado. */
export type PrivateNfseBinding = Readonly<{
  tenantId: string;
  issuerSettingId: string;
  providerCode: PrivateNfseProvider;
  environment: "sandbox" | "production";
  contractVersion: string;
  credentialSecretRef: string;
  emitterId?: string;
  active: boolean;
  route: "municipal" | "national";
}>;
export type PrivateNfseRequest = Readonly<{
  provider: PrivateNfseProvider;
  environment: "sandbox" | "production";
  method: "GET" | "POST" | "DELETE";
  path: string;
  headers: Readonly<Record<string, string>>;
  body?: unknown;
}>;
export type PrivateNfseResponse = Readonly<{
  status: number;
  body?: unknown;
  bytes?: Uint8Array;
  contentType?: string;
  retryAfterMs?: number;
}>;
export type PrivateNfseDependencies = Readonly<{
  enabled: boolean;
  binding: PrivateNfseBinding;
  /** Composição injeta o leitor do cofre existente. Não lê ambiente ou banco no adaptador. */
  readSecret: (reference: string, kind: "api_token" | "webhook_secret") => Promise<string | null>;
  transport: (request: PrivateNfseRequest) => Promise<PrivateNfseResponse>;
}>;
export type NfseCapabilities = Readonly<{ pdf: boolean; xml: boolean; cancel: boolean; replace: boolean; webhook: boolean }>;
export type NfseWebhookRequest = Readonly<{ rawBody: Uint8Array; headers: Readonly<Record<string, string | undefined>> }>;
export type NfseWebhookResult = { readonly ok: false } | { readonly ok: true; readonly externalRef: string; readonly eventId: string };
export type PrivateNfseIssuer = NfseIssuerPort & {
  capabilities(): NfseCapabilities;
  fetchXml: NonNullable<NfseIssuerPort["fetchXml"]>;
  verifyWebhook: NonNullable<NfseIssuerPort["verifyWebhook"]>;
};
export class PrivateNfseFailure extends Error {
  constructor(readonly code: string, readonly retryAfterMs?: number) {
    super(code === "private_provider_rate_limited"
      ? "O provedor pediu uma nova consulta mais tarde. A nota permanece pendente."
      : "Não foi possível confirmar a resposta do provedor. Consulte a situação antes de reenviar.");
    this.name = "PrivateNfseFailure";
  }
}

/** Centavos inteiros até o decimal exigido pelo contrato, sem passar por ponto flutuante. */
export function privateNfseDecimal(cents: string): string {
  if (!/^\d{1,15}$/.test(cents)) throw new PrivateNfseFailure("private_fiscal_amount_invalid");
  const value = BigInt(cents);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new PrivateNfseFailure("private_fiscal_amount_invalid");
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}
