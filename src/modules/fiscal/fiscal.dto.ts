import type { FiscalConfiguration, FiscalServiceClassification, FiscalTaxRule, TenantFiscalSetting } from "./fiscal.types.js";

export function toFiscalConfigurationDto(configuration: FiscalConfiguration) {
  return {
    serviceClassifications: configuration.serviceClassifications.map(toServiceDto),
    taxRules: configuration.taxRules.map(toTaxRuleDto),
    issuerSettings: configuration.issuerSettings.map(toIssuerSettingDto),
  };
}

export function toServiceDto(item: FiscalServiceClassification) {
  return { id: item.id, branchId: item.branchId, serviceCode: item.serviceCode, nationalServiceCode: item.nationalServiceCode, municipalServiceCode: item.municipalServiceCode, cnaeCode: item.cnaeCode, description: item.description, isWithheld: item.isWithheld, isCte: item.isCte, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, createdBy: item.createdBy, createdAt: item.createdAt.toISOString() };
}

export function toTaxRuleDto(item: FiscalTaxRule) {
  return { id: item.id, economicGroupId: item.economicGroupId, yardId: item.yardId, supersedesRuleId: item.supersedesRuleId, scopeType: item.scopeType, taxLevel: item.taxLevel, taxCode: item.taxCode, ratePercent: item.ratePercent, regime: item.regime, incidenceMunicipalityCode: item.incidenceMunicipalityCode, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, source: item.source, approvedBy: item.approvedBy, approvedAt: item.approvedAt?.toISOString(), createdBy: item.createdBy, createdAt: item.createdAt.toISOString() };
}

export function toIssuerSettingDto(item: TenantFiscalSetting) {
  return { id: item.id, economicGroupId: item.economicGroupId, supersedesSettingId: item.supersedesSettingId, scopeType: item.scopeType, issuerDocument: item.issuerDocument, ...(item.dpsSeries ? { dpsSeries: item.dpsSeries } : {}), issuerMunicipalityCode: item.issuerMunicipalityCode, status: item.status, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo, createdBy: item.createdBy, createdAt: item.createdAt.toISOString(), credentialConfigured: true };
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

// Item da listagem GLOBAL (tela de documentos fiscais — F1). Allowlist ESTRITA de 12 chaves: id, processo,
// encargo, pátio, tipo, status, isStuck, valor, moeda, papel do tomador, número e data de emissão. Sem
// CPF/CNPJ, snapshot de serviço/recibo, chave de acesso, external_id, classificação, regra, emissor,
// actor_id, client_action_id, digest, dispatch_state ou tenant_id — o vazamento de qualquer um é atacado
// no ensaio de bateria.
export function toFiscalDocumentPageItemDto(item: import("./fiscal-document.repository.js").FiscalDocumentListRow) {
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
  };
}
