// B-LEG-M07-02a — NFS-e por item do pátio: tipos de domínio do documento fiscal, da reserva e do despacho.
// Privacidade: recipientSnapshot e serviceSnapshot são armazenamento PRIVADO — nunca em DTO público, log ou
// auditoria (allowlist do plano §2: id, status, valor e papel do tomador).
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";

export const FISCAL_DOCUMENT_TYPE = "NFSE" as const;
export type FiscalDocumentType = typeof FISCAL_DOCUMENT_TYPE;

export const FISCAL_DOCUMENT_STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "REJECTED", "CANCELLING", "CANCELLED"] as const;
export type FiscalDocumentStatus = (typeof FISCAL_DOCUMENT_STATUSES)[number];

export const FISCAL_DOCUMENT_LIVE_STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "CANCELLING"] as const;

export const FISCAL_DOCUMENT_DISPATCH_STATES = ["PENDING", "LEASED", "SENT", "UNKNOWN", "DONE", "REJECTED"] as const;
export type FiscalDocumentDispatchState = (typeof FISCAL_DOCUMENT_DISPATCH_STATES)[number];

export const FISCAL_RECIPIENT_ROLES = ["OWNER", "ATTORNEY", "DRIVER"] as const;
export type FiscalRecipientRole = (typeof FISCAL_RECIPIENT_ROLES)[number];

export type CTeMunicipality = { readonly city: string; readonly uf: string; readonly ibge: string };
export type CTeIssueInput = {
  readonly recipientRole: FiscalRecipientRole;
  readonly clientActionId: string;
  readonly origin: CTeMunicipality;
  readonly destination: CTeMunicipality;
  readonly stateRegistration?: string;
};

// Classifica apenas transporte com classificação CT-e ativa e trajeto confirmado.
export function classifyConfirmedCteTransportRoute(
  origin: CTeMunicipality,
  destination: CTeMunicipality,
): "NFSE" | "CTE" {
  return origin.ibge === destination.ibge ? "NFSE" : "CTE";
}

export type FiscalDocumentRecipient = {
  readonly role: FiscalRecipientRole;
  readonly partyId: string;
  readonly displayName: string;
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly street: string;
  readonly number: string;
  readonly complement?: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly postalCode: string;
  readonly ibgeCode: string;
};

export type FiscalDocumentServiceSnapshot = {
  readonly nationalServiceCode?: string;
  readonly isWithheld?: boolean;
  readonly serviceCode: string;
  readonly chargeKind?: string;
  readonly chargeServiceCatalogId?: string | null;
  readonly municipalServiceCode?: string | null;
  readonly description: string;
  readonly amountCents: string;
  readonly issCents: string;
  readonly ratePercent: string;
  readonly regime: string;
  readonly taxCode: string;
  readonly provisionMunicipalityCode: string;
  readonly issuerMunicipalityCode: string;
  readonly removalDocumentNumber?: string;
  readonly businessDate: string;
  readonly competence: string;
};

export type FiscalDocument = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly chargeId: string;
  readonly yardId: string;
  readonly documentType: FiscalDocumentType;
  readonly status: FiscalDocumentStatus;
  readonly number?: string | null;
  readonly accessKey?: string | null;
  readonly confirmedAt?: Date | null;
  readonly cancelledAt?: Date | null;
  readonly rejectionMessage?: string | null;
  readonly archivedAt?: Date | null;
  readonly cancelReason?: string | null;
  readonly totalAmount: string;
  readonly currency: string;
  readonly recipientRole: FiscalRecipientRole;
  readonly recipientSnapshot: FiscalDocumentRecipient;
  readonly classificationId: string;
  readonly taxRuleId: string;
  readonly providerCode?: string | null;
  readonly providerConnectionId?: string | null;
  readonly provider?: string | null;
  readonly providerSource?: "yard" | "organization_default" | null;
  readonly providerContractVersion?: string | null;
  readonly dpsId?: string | null;
  readonly dpsSeries?: string | null;
  readonly dpsNumber?: string | null;
  readonly issuerSettingId: string;
  readonly serviceSnapshot: FiscalDocumentServiceSnapshot;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly payloadDigest: string;
  readonly issueIdentityVersion?: number | null;
  readonly issueReissue?: boolean | null;
  readonly dispatchState: FiscalDocumentDispatchState;
  readonly dispatchLeaseUntil?: Date | null;
  readonly dispatchGeneration?: number;
  readonly refreshLeaseUntil?: Date | null;
  readonly refreshGeneration?: number;
  readonly nextRefreshAt?: Date | null;
  readonly cancelDispatchState?: string;
  readonly cancelLeaseUntil?: Date | null;
  readonly cancelGeneration?: number;
  readonly cancelActionId?: string | null;
  readonly cancelRequestedAt?: Date | null;
  readonly cancelFailureCode?: string | null;
  readonly externalId?: string | null;
  readonly issuedAt?: Date | null;
  readonly failureCode?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export const PRINTABLE_FISCAL_DOCUMENT_STATUSES = ["CONFIRMED", "CANCELLED"] as const;

export type FiscalDocumentProjection = {
  readonly processId: string;
  readonly currentYardId: string | null;
  readonly id: string;
  readonly chargeId: string;
  readonly documentType: FiscalDocumentType;
  readonly status: FiscalDocumentStatus;
  readonly externalId: string | null;
  readonly issuedAt: Date | null;
};

export type FiscalDocumentProcessContext = {
  readonly status: string;
  readonly yardId: string | null;
  readonly removalDocumentNumber: string | null;
};

export class FiscalDocumentError extends CoreSaasError {
  constructor(statusCode: number, code: string, reason: string, message: string) {
    super(statusCode, code, reason, message);
  }
}

export function readMunicipalServiceCode(snapshot: FiscalDocumentServiceSnapshot): string | undefined {
  const code = snapshot.municipalServiceCode;
  return typeof code === "string" && code.trim() ? code : undefined;
}

export function stableNfseDispatchKey(documentId: string): string {
  return `nfse-${documentId}`;
}

/** A confirmação nacional grava accessKey. Emissor legado usa o identificador da integração. */
export function fiscalStatusTarget(document: FiscalDocument) {
  const externalId = document.providerCode === "NATIONAL" ? document.accessKey : document.externalId;
  return externalId ? { externalId } as const : { stableKey: stableNfseDispatchKey(document.id) } as const;
}

export function stableNfseCancelKey(documentId: string): string {
  return `nfse-cancel-${documentId}`;
}
