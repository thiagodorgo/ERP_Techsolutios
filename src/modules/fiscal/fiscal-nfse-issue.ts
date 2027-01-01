import type { ProcessPartyRole } from "../parties/process-party.types.js";
import { env } from "../../config/env.js";
import { assertPrivateNfseReservation, isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";
import { resolveLatestCteTransportRoute, type CTeTransportRouteReader, type CTeTransportRouteScope } from "./cte-transport-route.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import {
  isHistoricalFiscalCharge,
  resolveChargeFiscalEligibility,
  type FiscalLinkSession,
  type FiscalLinkYard,
  type HistoricalCharge,
} from "./fiscal-charge-link.js";
import { computePayloadDigest, type FiscalLedgerCharge, type ReserveFiscalDocumentInput } from "./fiscal-document.repository.js";
import { FISCAL_DOCUMENT_TYPE, FiscalDocumentError, type FiscalDocument, type FiscalRecipientRole } from "./fiscal-document.types.js";
import { buildRecipientFromRole } from "./fiscal-document.validators.js";
import type { FiscalActor, FiscalConfiguration, FiscalServiceClassification } from "./fiscal.types.js";
import { NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY } from "./providers/national/national-nfse.contract.js";
import {
  checkNationalNfseMunicipality,
  type NationalNfseMunicipalityParametersPort,
} from "./providers/national/national-nfse.municipality.js";

export type NfseIssueAttempt = {
  clientActionId: string;
  recipientRole: FiscalRecipientRole;
  reissue: boolean;
};

export type NationalMunicipalityEvidence = {
  /** Consulta a evidência local e vigente. A reserva não pode esperar pela rede do emissor. */
  readonly port: NationalNfseMunicipalityParametersPort;
  readonly requiredParameterNames: readonly string[];
};

export type ScopedNfseIssue = {
  isPrivateProviderReady?: (setting: import("./fiscal.types.js").TenantFiscalSetting) => Promise<boolean>;
  actor: FiscalActor;
  processId: string;
  chargeId: string;
  attempt?: NfseIssueAttempt;
  /** undefined preserva o canal fechado. null indica canal solicitado sem fonte aprovada. */
  nationalMunicipality?: NationalMunicipalityEvidence | null;
  assertYard: (yardId: string | null) => Promise<void>;
  findRecipient: (role: FiscalRecipientRole) => Promise<ProcessPartyRole | undefined>;
  resolveSettings: (yardId: string, now: Date, configuration?: FiscalConfiguration) => Promise<Pick<ReserveFiscalDocumentInput, "taxRule" | "issuerSetting">>;
};

export function mostRecentRecipient(roles: readonly ProcessPartyRole[]) {
  return [...roles].sort((left, right) => right.effectiveAt.getTime() - left.effectiveAt.getTime())[0];
}

export async function findIssueReplay(
  input: ScopedNfseIssue,
  document: FiscalDocument,
  recovery: boolean,
  loadCharge: () => Promise<Pick<FiscalLedgerCharge, "totalAmount" | "grossTotalAmount" | "currency" | "kind" | "fiscalOrigin"> | undefined>,
): Promise<FiscalDocument> {
  await input.assertYard(document.yardId);
  const attempt = input.attempt!;
  if (document.tenantId !== input.actor.tenantId || document.actorId !== input.actor.userId
    || document.clientActionId !== attempt.clientActionId || document.processId !== input.processId
    || document.chargeId !== input.chargeId || document.documentType !== FISCAL_DOCUMENT_TYPE
    || document.recipientRole !== attempt.recipientRole || document.recipientSnapshot?.role !== attempt.recipientRole) {
    throw issueIdentityConflict();
  }
  const recipient = await input.findRecipient(attempt.recipientRole);
  if (!recipient || document.recipientSnapshot.partyId !== recipient.partyId) throw issueIdentityConflict();

  if (document.dpsId) {
    const charge = await loadCharge();
    const snapshot = document.serviceSnapshot;
    // A nota antiga confirmada pode ter saído pelo bruto, antes da leitura líquida. Repetir só a devolve:
    // não muda o valor congelado, não cria outra nota e preserva todas as conferências da tentativa.
    const legacyGrossReplay = charge && document.status === "CONFIRMED"
      && document.totalAmount === charge.grossTotalAmount;
    if (!charge || document.currency !== charge.currency
      || (!legacyGrossReplay && document.totalAmount !== charge.totalAmount)
      || (snapshot.chargeKind !== undefined && snapshot.chargeKind !== charge.kind)
      || (snapshot.chargeServiceCatalogId !== undefined
        && snapshot.chargeServiceCatalogId !== (charge.fiscalOrigin?.serviceCatalogId ?? null))) {
      throw issueIdentityConflict();
    }
  }
  if (document.issueIdentityVersion === 2) {
    if (document.issueReissue !== attempt.reissue) throw issueIdentityConflict();
    return document;
  }
  if (document.issueIdentityVersion != null || document.payloadDigest !== computePayloadDigest({
    processId: document.processId,
    chargeId: document.chargeId,
    recipient: document.recipientSnapshot,
    classification: { id: document.classificationId },
    taxRule: { id: document.taxRuleId },
    issuerSetting: { id: document.issuerSettingId },
  })) throw issueIdentityConflict();

  if (!recovery && !document.dpsId) {
    throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "legacy_issue_intent_unknown",
      "Recupere o documento pela prévia da mesma cobrança com a chave e o papel do tomador da tentativa.");
  }
  return document;
}

export function issueIdentityConflict() {
  return new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "idempotency_conflict",
    "The client action id was already used with a different payload.");
}

type IssueTransport = { repository: CTeTransportRouteReader; scope: CTeTransportRouteScope };

export async function resolveIssueClassification(
  session: FiscalLinkSession,
  yard: FiscalLinkYard,
  charge: HistoricalCharge | undefined,
  lock: boolean,
  options?: {
    now?: Date;
    onClassification?: (classification: FiscalServiceClassification) => void;
    transport?: IssueTransport;
  },
) {
  if (!charge) throw missingFiscalChargeService();
  const key = { kind: charge.kind, serviceCatalogId: charge.serviceCatalogId };
  const link = await session.link(yard.id, key, lock);
  const classification = link ? await session.classification(link.classificationId, lock) : undefined;
  const billable = isHistoricalFiscalCharge(charge)
    && (charge.serviceCatalogId === null || await session.hasCatalogItem(charge.serviceCatalogId));
  if (!classification) throw missingFiscalChargeService();
  options?.onClassification?.(classification);
  const reason = resolveChargeFiscalEligibility(yard, key, {
    classification,
    billableKeys: billable ? [key] : [],
  }, todayBusinessDate(options?.now ?? new Date()));
  if (reason) {
    if (reason === "classification_cte") {
      if (options?.transport) {
        const { repository, scope } = options.transport;
        const { documentType } = await resolveLatestCteTransportRoute(repository, scope);
        // Mesmo no trajeto municipal, a classificação CT-e não admite evidência municipal aprovada.
        if (documentType === "NFSE") throw missingFiscalChargeService();
      }
      throw missingFiscalChargeService("cte_document_not_supported");
    }
    if ((lock || options?.onClassification) && (reason === "classification_not_active" || reason === "classification_not_effective")) {
      throw missingFiscalChargeService("fiscal_classification_missing");
    }
    throw missingFiscalChargeService();
  }
  return classification;
}

function missingFiscalChargeService(reason = "fiscal_charge_service_required") {
  return new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", reason,
    "Escolha o serviço fiscal desta cobrança antes de emitir.");
}

export async function resolveNewIssue(
  input: ScopedNfseIssue,
  yard: FiscalLinkYard,
  session: FiscalLinkSession,
  charge: HistoricalCharge | undefined,
  lock: boolean,
  transport: IssueTransport,
): Promise<ReserveFiscalDocumentInput | undefined> {
  const classification = await resolveIssueClassification(session, yard, charge, lock, { transport });
  const attempt = input.attempt;
  if (!attempt) return undefined;

  const role = await input.findRecipient(attempt.recipientRole);
  if (!role) {
    throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_MISSING", "recipient_missing",
      `No active ${attempt.recipientRole} party is registered on this process.`);
  }
  const recipient = buildRecipientFromRole(role);
  const now = new Date();
  const settings = await input.resolveSettings(yard.id, now);
  if (isPrivateNfseProvider(settings.issuerSetting.providerCode)) {
    assertPrivateNfseReservation(settings.issuerSetting, input.actor.tenantId, env.NFSE_PRIVATE_PROVIDERS_ENABLED, true, classification.nationalServiceCode);
  }
  const privateCredentialVerified = isPrivateNfseProvider(settings.issuerSetting.providerCode)
    && env.NFSE_PRIVATE_PROVIDERS_ENABLED && await input.isPrivateProviderReady?.(settings.issuerSetting) === true;
  assertPrivateNfseReservation(settings.issuerSetting, input.actor.tenantId, env.NFSE_PRIVATE_PROVIDERS_ENABLED, privateCredentialVerified, classification.nationalServiceCode);
  return {
    tenantId: input.actor.tenantId,
    actorId: input.actor.userId,
    processId: input.processId,
    chargeId: input.chargeId,
    clientActionId: attempt.clientActionId,
    reissue: attempt.reissue,
    recipient,
    classification,
    ...settings,
    ...(privateCredentialVerified ? { privateCredentialVerified: true } : {}),
    now,
  };
}

export async function assertIssueMunicipality(
  evidence: ScopedNfseIssue["nationalMunicipality"],
  { classification, issuerSetting }: Pick<ReserveFiscalDocumentInput, "classification" | "issuerSetting">,
): Promise<void> {
  if (evidence === undefined) return;
  const { nationalServiceCode: nationalTaxCode } = classification;
  const { issuerMunicipalityCode: municipalityCode } = issuerSetting;
  if (evidence && /^[0-9]{7}$/.test(municipalityCode) && nationalTaxCode && /^[0-9]{6}$/.test(nationalTaxCode)) {
    const result = await checkNationalNfseMunicipality(evidence.port, {
      municipalityCode, nationalTaxCode, requiredParameterNames: evidence.requiredParameterNames,
    });
    if (result.kind === "eligible") return;
  }

  throw new FiscalDocumentError(
    422, "FISCAL_SETTING_PENDING", NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY,
    "A adesão e os parâmetros do município para este serviço precisam ser confirmados antes de reservar a DPS.",
  );
}
