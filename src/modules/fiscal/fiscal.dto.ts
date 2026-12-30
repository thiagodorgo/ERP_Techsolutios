import { maskName } from "../parties/party.dto.js";
import type { FiscalConfiguration, FiscalServiceClassification, FiscalTaxRule, TenantFiscalSetting } from "./fiscal.types.js";

export function toFiscalConfigurationDto(configuration: FiscalConfiguration) {
  const serviceCounts = new Map<string, number>();
  const ruleCounts = new Map<string, number>();
  const serviceKey = (item: FiscalServiceClassification) => JSON.stringify([item.tenantId, item.serviceCode]);
  const ruleKey = (item: FiscalTaxRule) => JSON.stringify([item.tenantId, item.taxCode, item.scopeType, item.scopeType === "GROUP" ? item.economicGroupId : item.yardId]);
  for (const item of configuration.serviceClassifications) if (item.status !== "RETIRED") serviceCounts.set(serviceKey(item), (serviceCounts.get(serviceKey(item)) ?? 0) + 1);
  for (const item of configuration.taxRules) if (item.status !== "RETIRED") ruleCounts.set(ruleKey(item), (ruleCounts.get(ruleKey(item)) ?? 0) + 1);
  return {
    serviceClassifications: configuration.serviceClassifications.map((item) => ({ ...toServiceDto(item), ambiguous: item.status !== "RETIRED" && (serviceCounts.get(serviceKey(item)) ?? 0) > 1 })),
    taxRules: configuration.taxRules.map((item) => ({ ...toTaxRuleDto(item), ambiguous: item.status !== "RETIRED" && (ruleCounts.get(ruleKey(item)) ?? 0) > 1 })),
    issuerSettings: configuration.issuerSettings.map(toIssuerSettingDto),
  };
}

export function toServiceDto(item: FiscalServiceClassification) {
  return { id: item.id, branchId: item.branchId, allBranches: item.allBranches ?? !item.branchId, serviceCode: item.serviceCode, nationalServiceCode: item.nationalServiceCode, municipalServiceCode: item.municipalServiceCode, serviceMunicipalityCode: item.serviceMunicipalityCode ?? null, municipalSourceRef: item.municipalSourceRef ?? null, approvedBy: item.approvedBy, approvedAt: item.approvedAt?.toISOString(), cnaeCode: item.cnaeCode, description: item.description, isWithheld: item.isWithheld, isCte: item.isCte, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, needsCompletion: (item.legacyDuplicate === true && item.status !== "RETIRED") || !item.serviceCode || !item.description || !item.effectiveFrom, createdBy: item.createdBy, createdAt: item.createdAt.toISOString() };
}

export function toTaxRuleDto(item: FiscalTaxRule) {
  return { id: item.id, economicGroupId: item.economicGroupId, yardId: item.yardId, supersedesRuleId: item.supersedesRuleId, scopeType: item.scopeType, taxLevel: item.taxLevel, taxCode: item.taxCode, ratePercent: item.ratePercent, regime: item.regime, incidenceMunicipalityCode: item.incidenceMunicipalityCode, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, source: item.source, needsCompletion: (item.legacyDuplicate === true && item.status !== "RETIRED") || !item.effectiveFrom || !item.source || !item.taxCode || !item.ratePercent || !item.regime || (item.scopeType === "GROUP" ? !item.economicGroupId : !item.yardId), approvedBy: item.approvedBy, approvedAt: item.approvedAt?.toISOString(), createdBy: item.createdBy, createdAt: item.createdAt.toISOString() };
}

export function toIssuerSettingDto(item: TenantFiscalSetting) {
  return { providerFiscalProfile: item.providerFiscalProfile, providerCode: item.providerCode ?? "NATIONAL", providerEnvironment: item.providerEnvironment ?? "sandbox", providerEmitterId: item.providerEmitterId, providerContractVersion: item.providerContractVersion ?? "1.02", providerRoute: item.providerRoute ?? "national", id: item.id, economicGroupId: item.economicGroupId, supersedesSettingId: item.supersedesSettingId, scopeType: item.scopeType, issuerDocument: item.issuerDocument, ...(item.dpsSeries ? { dpsSeries: item.dpsSeries } : {}), issuerMunicipalityCode: item.issuerMunicipalityCode, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, needsCompletion: !item.effectiveFrom || !item.credentialSecretRef, createdBy: item.createdBy, createdAt: item.createdAt.toISOString(), credentialConfigured: true };
}

// B-LEG-M07-02a — allowlist ESTRITA da resposta pública do documento fiscal (plano §2): id, status, valor e
// papel do tomador. Sem CPF/CNPJ, endereço, segredo, chave, URL de storage, path, bucket, pedido bruto ou
// tenant_id.
export function toFiscalDocumentDto(document: import("./fiscal-document.types.js").FiscalDocument) {
  return {
    id: document.id,
    status: document.status,
    totalAmount: document.totalAmount,
    currency: document.currency,
    recipientRole: document.recipientRole,
  };
}

export function toIssuedNfseDto(document: import("./fiscal-document.types.js").FiscalDocument) {
  const { serviceCode, municipalServiceCode, provisionMunicipalityCode } = document.serviceSnapshot;
  return { ...toFiscalDocumentDto(document), serviceCode, municipalServiceCode: municipalServiceCode ?? null, provisionMunicipalityCode };
}

export function toFiscalDocumentReadDto(
  document: import("./fiscal-document.types.js").FiscalDocument,
  capabilities = { canRefresh: false, canCancel: false, canArchive: false },
) {
  return {
    ...toFiscalDocumentDto(document),
    documentType: document.documentType,
    number: document.number ?? null,
    issuedAt: document.issuedAt?.toISOString() ?? null,
    confirmedAt: document.confirmedAt?.toISOString() ?? null,
    cancelledAt: document.cancelledAt?.toISOString() ?? null,
    rejectionMessage: document.rejectionMessage ?? null,
    cancelReason: document.cancelReason ?? null,
    failureCode: document.failureCode ?? null,
    archivedAt: document.archivedAt?.toISOString() ?? null,
    capabilities,
  };
}

export function toFiscalDocumentOriginDto(document: import("./fiscal-document.types.js").FiscalDocument) {
  const description = document.serviceSnapshot?.description;
  return {
    yardId: document.yardId,
    processId: document.processId,
    serviceDescription: typeof description === "string" ? description.trim() || null : null,
  };
}

export function toFiscalDocumentListDto(document: import("./fiscal-document.service.js").FiscalDocumentListItem) {
  return {
    id: document.id,
    chargeId: document.chargeId,
    documentType: document.documentType,
    status: document.status,
    canOpen: document.canOpen,
    issuedAt: document.issuedAt?.toISOString() ?? null,
  };
}

// Item da listagem GLOBAL (tela de documentos fiscais — F1). Allowlist ESTRITA de 14 chaves: id, processo,
// encargo, pátio, tipo, status, isStuck, valor, moeda, papel do tomador, número, data de emissão,
// placa e nome do tomador (abreviado em iniciais para quem não tem `parties:read_personal`). Sem
// CPF/CNPJ, snapshot de serviço/recibo, chave de acesso, external_id, classificação, regra, emissor,
// actor_id, client_action_id, digest, dispatch_state ou tenant_id — o vazamento de qualquer um é atacado
// no ensaio de bateria.
export function toFiscalDocumentPageItemDto(item: import("./fiscal-document.repository.js").FiscalDocumentListRow, personal = false) {
  return {
    id: item.id,
    processId: item.processId,
    chargeId: item.chargeId,
    yardId: item.yardId,
    documentType: item.documentType,
    status: item.status,
    isStuck: item.isStuck,
    totalAmount: item.totalAmount,
    currency: item.currency,
    recipientRole: item.recipientRole,
    number: item.number,
    issuedAt: item.issuedAt?.toISOString() ?? null,
    plate: item.plate,
    partyName: personal ? item.partyName : maskName(item.partyName ?? undefined),
  };
}
