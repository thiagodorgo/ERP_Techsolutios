// B-LEG-M07-02a — porta do emissor de NFS-e (plano §2): a chamada externa NUNCA acontece dentro da transação
// de reserva; o worker (nfse-dispatch.jobs.ts) chama esta porta com lease e chave estável. Nos testes a porta é
// um dublê; em produção o emissor padrão permanece FECHADO até regra/credencial aprovadas (M07-01 é DRAFT na
// main) e até a resposta de P3 (despacho parado). Nenhum segredo viaja em log: credentialSecretRef é referência
// opaca resolvida pelo emissor, nunca exposta em resposta pública.
import type { FiscalDocument, FiscalDocumentRecipient, FiscalDocumentServiceSnapshot } from "./fiscal-document.types.js";

export type NfseProviderStamp = Readonly<{
  connectionId: string;
  provider: string;
  environment: "sandbox" | "production";
}>;

export type NfseIssueRequest = {
  readonly providerSelection?: import("./providers/private/private-nfse.contract.js").PrivateNfseBinding;
  readonly providerStamp?: NfseProviderStamp;
  readonly stableKey: string;
  readonly issuer: {
    readonly document: string;
    readonly municipalityCode: string;
    readonly credentialSecretRef: string;
  };
  readonly recipient: FiscalDocumentRecipient;
  readonly service: FiscalDocumentServiceSnapshot & { readonly municipalServiceCode: string };
};

export type NfseIssuerContext = NfseIssueRequest["issuer"] & { readonly issuerSettingId: string; readonly tenantId?: string; readonly providerStamp?: NfseProviderStamp; readonly providerSelection?: import("./providers/private/private-nfse.contract.js").PrivateNfseBinding };

export type NfseStatusTarget = { readonly externalId: string } | { readonly stableKey: string };

export type NfseStatusResult =
  | { readonly kind: "processing" }
  | { readonly kind: "confirmed"; readonly number: string; readonly accessKey?: string }
  | { readonly kind: "rejected"; readonly message: string; readonly code?: string }
  | { readonly kind: "cancelled"; readonly providerEventId?: string }
  | { readonly kind: "cancel_refused"; readonly code: string }
  | { readonly kind: "other"; readonly text: string };

export type NfseCancelRequest = {
  readonly issuer: NfseIssuerContext;
  readonly target: NfseStatusTarget;
  readonly stableKey: string;
  readonly reason: string;
  /** O transporte nacional sinaliza a abertura da conexão TLS. */
  readonly onConnected?: () => void;
};

export type NfseCancelOutcome =
  | { readonly kind: "accepted"; readonly providerEventId?: string }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "unknown" };

export type NfseCancelLookupResult =
  | { readonly found: true; readonly outcome: "accepted" | "rejected"; readonly code?: string; readonly providerEventId?: string }
  | { readonly found: false };

/** Confirmação cujo XML, dados fiscais e vínculo com a DPS foram validados pelo emissor nacional. */
export type NfseNationalConfirmation = {
  readonly kind: "confirmed";
  readonly dpsId: string;
  readonly accessKey: string;
  readonly number: string;
  readonly xml: string;
};

export type NfseIssueOutcome =
  | NfseNationalConfirmation
  | { readonly kind: "accepted"; readonly externalId: string }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "unknown" };

export type NfseLookupResult =
  | { readonly found: true; readonly externalId?: string; readonly rejected?: boolean; readonly code?: string }
  | { readonly found: false };

export type NfseNationalLookupResult =
  | NfseLookupResult
  | NfseNationalConfirmation
  | { readonly kind: "not_found"; readonly dpsId: string };

export type NfsePdfRequest = {
  readonly providerSelection?: import("./providers/private/private-nfse.contract.js").PrivateNfseBinding;
  readonly providerStamp?: NfseProviderStamp;
  readonly tenantId: string;
  readonly externalId: string;
  readonly issuerSettingId: string;
  readonly yardId: string;
};

export type NfsePdfResult = { readonly bytes: Uint8Array };

export type AssertNfseChannelOpen = () => Promise<void>;

export interface NfseIssuerPort {
  assertReady?(selection?: import("./providers/private/private-nfse.contract.js").PrivateNfseBinding): Promise<void>;
  capabilities?(): import("./providers/private/private-nfse.contract.js").NfseCapabilities;
  fetchXml?(request: NfsePdfRequest): Promise<NfsePdfResult>;
  verifyWebhook?(request: import("./providers/private/private-nfse.contract.js").NfseWebhookRequest): Promise<import("./providers/private/private-nfse.contract.js").NfseWebhookResult>;
  replace?(): Promise<{ readonly kind: "unsupported" }>;
  readonly cancelIdempotent?: boolean;
  issue(request: NfseIssueRequest, nationalDocument?: FiscalDocument, assertChannelOpen?: AssertNfseChannelOpen): Promise<NfseIssueOutcome>;
  lookup(stableKey: string, stamp?: NfseProviderStamp, selection?: import("./providers/private/private-nfse.contract.js").PrivateNfseBinding): Promise<NfseLookupResult>;
  // Só not_found confirma a ausência da DPS consultada e permite reenvio nacional.
  lookupNationalDps?(dpsId: string, document?: FiscalDocument, assertChannelOpen?: AssertNfseChannelOpen): Promise<NfseNationalLookupResult>;
  queryStatus?(context: NfseIssuerContext, target: NfseStatusTarget, assertChannelOpen?: AssertNfseChannelOpen): Promise<NfseStatusResult>;
  cancel?(request: NfseCancelRequest): Promise<NfseCancelOutcome>;
  lookupCancel?(context: NfseIssuerContext, stableKey: string, target?: NfseStatusTarget, assertChannelOpen?: AssertNfseChannelOpen): Promise<NfseCancelLookupResult>;
  fetchPdf(request: NfsePdfRequest): Promise<NfsePdfResult>;
}

export class NfseDispatchClosedError extends Error {
  readonly code = "nfse_dispatch_closed";
  constructor() {
    super("NFS-e dispatch is closed until fiscal rules and provider credentials are approved.");
    this.name = "NfseDispatchClosedError";
  }
}

export class ClosedNfseIssuer implements NfseIssuerPort {
  capabilities() { return { pdf: false, xml: false, cancel: false, replace: false, webhook: false }; }
  async fetchXml(): Promise<NfsePdfResult> { throw new NfseDispatchClosedError(); }
  async verifyWebhook(): Promise<{ readonly ok: false }> { return { ok: false }; }
  async replace(): Promise<{ readonly kind: "unsupported" }> { return { kind: "unsupported" }; }
  async issue(): Promise<NfseIssueOutcome> {
    throw new NfseDispatchClosedError();
  }
  async lookup(): Promise<NfseLookupResult> {
    throw new NfseDispatchClosedError();
  }
  async queryStatus(): Promise<NfseStatusResult> {
    throw new NfseDispatchClosedError();
  }
  async cancel(): Promise<NfseCancelOutcome> {
    throw new NfseDispatchClosedError();
  }
  async lookupCancel(): Promise<NfseCancelLookupResult> {
    throw new NfseDispatchClosedError();
  }
  async fetchPdf(): Promise<NfsePdfResult> {
    throw new NfseDispatchClosedError();
  }
}
