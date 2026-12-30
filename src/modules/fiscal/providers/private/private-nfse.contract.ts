import type { NfseIssuerPort } from "../../nfse-issuer.port.js";
import type { InvoiceTaxProfile } from "../../../subscription-billing/providers/invoice/invoice-provider.port.js";

export type PrivateNfseTaxProfile = Omit<InvoiceTaxProfile, "serieDps" | "nfseRoute"> & {
  readonly municipalRegistration?: string;
  readonly issTipoTributacao?: string;
  readonly issExigibilidade?: string;
};

export const PRIVATE_NFSE_CONTRACTS = Object.freeze({ FOCUSNFE: "focus-v2", NFEIO: "nfeio-v1", PLUGNOTAS: "2.4.2" } as const);
export const PRIVATE_NFSE_REJECTION_MESSAGE = "O provedor recusou a nota. Confira os dados fiscais com o contador.";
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
  taxProfile?: PrivateNfseTaxProfile;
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
  location?: string;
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
export type NfseWebhookRequest = Readonly<{ rawBody: Uint8Array; headers: Readonly<Record<string, string | undefined>>; providerSelection?: PrivateNfseBinding }>;
export type NfseWebhookResult = { readonly ok: false } | { readonly ok: true; readonly externalRef: string; readonly eventId: string; readonly cancelled?: true };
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

export function privateNfseRateFraction(percent: string): number {
  const match = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(percent);
  if (!match) throw new PrivateNfseFailure("private_fiscal_rate_invalid");
  const millionths = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (millionths > 100_000_000n) throw new PrivateNfseFailure("private_fiscal_rate_invalid");
  return Number(`${millionths / 100_000_000n}.${String(millionths % 100_000_000n).padStart(8, "0")}`);
}

export function privateNfseProfileReady(binding: PrivateNfseBinding): boolean {
  const p = binding.taxProfile;
  if (binding.providerCode === "PLUGNOTAS") return Boolean(p?.issTipoTributacao && p.issExigibilidade);
  if (binding.providerCode === "FOCUSNFE") return binding.route === "municipal" ? Boolean(p?.municipalRegistration)
    : Boolean(p?.regimeTributario && p.codigoOpcaoSimplesNacional && p.regimeEspecialTributacao && p.tributacaoIss);
  return true;
}
