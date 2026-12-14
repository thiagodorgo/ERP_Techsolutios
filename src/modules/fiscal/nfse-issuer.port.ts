// B-LEG-M07-02a — porta do emissor de NFS-e (plano §2): a chamada externa NUNCA acontece dentro da transação
// de reserva; o worker (nfse-dispatch.jobs.ts) chama esta porta com lease e chave estável. Nos testes a porta é
// um dublê; em produção o emissor padrão permanece FECHADO até regra/credencial aprovadas (M07-01 é DRAFT na
// main) e até a resposta de P3 (despacho parado). Nenhum segredo viaja em log: credentialSecretRef é referência
// opaca resolvida pelo emissor, nunca exposta em resposta pública.
import type { FiscalDocumentRecipient, FiscalDocumentServiceSnapshot } from "./fiscal-document.types.js";

export type NfseIssueRequest = {
  readonly stableKey: string;
  readonly issuer: {
    readonly document: string;
    readonly municipalityCode: string;
    readonly credentialSecretRef: string;
  };
  readonly recipient: FiscalDocumentRecipient;
  readonly service: FiscalDocumentServiceSnapshot;
};

export type NfseIssueOutcome =
  | { readonly kind: "accepted"; readonly externalId: string }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "unknown" };

export type NfseLookupResult =
  | { readonly found: true; readonly externalId?: string; readonly rejected?: boolean; readonly code?: string }
  | { readonly found: false };

export type NfsePdfRequest = {
  readonly tenantId: string;
  readonly externalId: string;
  readonly issuerSettingId: string;
  readonly yardId: string;
};

export type NfsePdfResult = { readonly bytes: Uint8Array };

export interface NfseIssuerPort {
  issue(request: NfseIssueRequest): Promise<NfseIssueOutcome>;
  lookup(stableKey: string): Promise<NfseLookupResult>;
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
  async issue(): Promise<NfseIssueOutcome> {
    throw new NfseDispatchClosedError();
  }
  async lookup(): Promise<NfseLookupResult> {
    throw new NfseDispatchClosedError();
  }
  async fetchPdf(): Promise<NfsePdfResult> {
    throw new NfseDispatchClosedError();
  }
}
