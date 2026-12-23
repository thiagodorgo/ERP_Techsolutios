import { createHash } from "node:crypto";

import type { LegacyPromotionTarget } from "./legacy-archive-promotion.types.js";
import type { LegacyArchiveFilters } from "./legacy-archive.validators.js";

export function legacyArchiveSelectionHash(filters: LegacyArchiveFilters, recordIds: readonly string[]): string {
  const normalized = {
    screen: filters.screen,
    source_table: filters.sourceTable,
    record_class: filters.recordClass ?? null,
    period_state: filters.periodState ?? null,
    business_date_from: filters.businessDateFrom?.toISOString() ?? null,
    business_date_to: filters.businessDateTo?.toISOString() ?? null,
    without_business_date: filters.withoutBusinessDate ?? false,
    record_ids: [...recordIds].sort(),
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export function legacyArchiveAuditMetadata(filters: LegacyArchiveFilters, recordCount: number, result: string) {
  return {
    screen: filters.screen,
    source_table: filters.sourceTable,
    record_class: filters.recordClass ?? null,
    period_state: filters.periodState ?? null,
    business_date_from: filters.businessDateFrom?.toISOString() ?? null,
    business_date_to: filters.businessDateTo?.toISOString() ?? null,
    without_business_date: filters.withoutBusinessDate ?? false,
    record_count: recordCount,
    result,
  } as const;
}

// B-LEG-M14-03P — a aprovação da promoção é vinculada a origem + destino + motivo (contrato da ação,
// §5): o hash cobre o registro histórico, o motivo e TODOS os campos do processo novo. Qualquer
// diferença entre o pedido aprovado e a execução invalida a aprovação (mesmo padrão do export, cuja
// aprovação é vinculada ao hash da seleção).
export function legacyArchivePromotionHash(recordId: string, motivo: string, target: LegacyPromotionTarget): string {
  const normalized = {
    historical_record_id: recordId,
    motivo,
    target: {
      profile_id: target.profileId,
      yard_id: target.yardId ?? null,
      vehicle_plate: target.vehiclePlate ?? null,
      vehicle_chassis: target.vehicleChassis ?? null,
      vehicle_renavam: target.vehicleRenavam ?? null,
      vehicle_brand: target.vehicleBrand ?? null,
      vehicle_model: target.vehicleModel ?? null,
      vehicle_color: target.vehicleColor ?? null,
      vehicle_year: target.vehicleYear ?? null,
      vehicle_category: target.vehicleCategory ?? null,
      vehicle_type_id: target.vehicleTypeId ?? null,
      vehicle_unidentified: target.vehicleUnidentified,
      unidentified_reason: target.unidentifiedReason ?? null,
      removal_document_number: target.removalDocumentNumber ?? null,
      driver_name: target.driverName ?? null,
      owner_name: target.ownerName ?? null,
      origin_authority: target.originAuthority,
      origin_agent_name: target.originAgentName ?? null,
      authority_case_number: target.authorityCaseNumber ?? null,
      incident_report_number: target.incidentReportNumber ?? null,
      legal_basis: target.legalBasis ?? null,
    },
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

// Allowlist de metadados da promoção (§B2 item 8): sem payload pessoal, sem placa/CPF, sem token,
// path, bucket, storage key, base64 ou tenant_id externo. Só ids internos, a tabela de origem, a
// data efetiva aprovada e o resultado — o ato é de HOJE; a data do fato antigo fica no registro.
export function legacyArchivePromotionMetadata(input: {
  readonly sourceTable: string;
  readonly historicalRecordId: string;
  readonly approvalId: string | null;
  readonly targetEntityType: string;
  readonly targetEntityId: string | null;
  readonly effectiveFrom: Date;
  readonly result: string;
}) {
  return {
    screen: "yard",
    source_table: input.sourceTable,
    historical_record_id: input.historicalRecordId,
    approval_id: input.approvalId,
    target_entity_type: input.targetEntityType,
    target_entity_id: input.targetEntityId,
    effective_from: input.effectiveFrom.toISOString(),
    retroactive_effects: false,
    result: input.result,
  } as const;
}
