// B-LEG-M14-03P — promoção auditada de registro histórico a trabalho vivo (pergunta 12 do M14,
// decidida na recomendação — D-MIG-LOTE-DECISOES-NA-RECOMENDACAO): OUTRO administrador da organização
// aprova; nasce processo novo ligado ao histórico; os efeitos começam na data aprovada, sem recálculo
// retroativo automático. Contrato da ação: EXEC/decisoes-propostas/B-LEG-M14-03.md §5 (opção B).

export const LEGACY_PROMOTION_ENTITY_TYPE = "legacy_archive_promotion";

// Uso único + validade (mesma janela da exportação aprovada no bloco pai).
export const PROMOTION_APPROVAL_HOURS = 24;

// Vínculo histórico → domínio vivo: o alvo é SEMPRE um processo de custódia novo.
export const PROMOTION_TARGET_ENTITY_TYPE = "impound_process";
export const PROMOTION_LINK_RELATION = "promoted_to_work";

// Fail-closed: só o registro reconhecido como processo/veículo antigo (tabela `veiculos` do sistema
// velho — M01: veiculos → ImpoundProcess) pode ser promovido. Nenhuma outra tabela vira processo
// ("nunca a conversão genérica de qualquer tabela em processo", contrato da ação §5).
export const PROMOTABLE_LEGACY_SOURCES = ["veiculos"] as const;

// A promoção nasce na tela do arquivo de veículos e pátio; o backend exige as chaves de módulo
// (read + promote) E a chave da tela (read_yard) simultaneamente.
export const PROMOTION_SCREEN = "yard";

// Dados obrigatórios ATUAIS do domínio vivo, informados pelo solicitante na tela operacional. O
// histórico não é regravado: o processo novo referencia o registro pelo HistoricalLink.
export type LegacyPromotionTarget = {
  readonly profileId: string;
  readonly yardId?: string;
  readonly vehiclePlate?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleYear?: number;
  readonly vehicleCategory?: string;
  readonly vehicleTypeId?: string;
  readonly vehicleUnidentified: boolean;
  readonly unidentifiedReason?: string;
  readonly removalDocumentNumber?: string;
  readonly driverName?: string;
  readonly ownerName?: string;
  readonly originAuthority: string;
  readonly originAgentName?: string;
  readonly authorityCaseNumber?: string;
  readonly incidentReportNumber?: string;
  readonly legalBasis?: string;
};

export type LegacyPromotionRequest = {
  /** Ausente ou `closed_record` explícito: o corpo anterior à F6 não muda (plano :456 item 1). */
  readonly mode?: "closed_record";
  readonly motivo: string;
  readonly target: LegacyPromotionTarget;
};

export type LegacyIncludeInYardRequest = {
  readonly mode: "include_in_yard";
  readonly motivo: string;
  /** Data de entrada declarada no pátio, em YYYY-MM-DD. */
  readonly entryDate: string;
  readonly target: LegacyPromotionTarget & { readonly yardId: string };
};

export type OpenInclusionConflictDetails = {
  readonly yardName: string | null;
  readonly status: string;
  readonly enteredAt: Date | null;
};

export class IncludeInYardIdentityConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "LEGACY_ARCHIVE_INCLUSION_CONFLICT";
  readonly reason = "open_process_same_identity";

  constructor(readonly processId?: string, readonly details?: OpenInclusionConflictDetails) {
    super("Já existe um processo aberto com a mesma placa ou chassi.");
    this.name = "IncludeInYardIdentityConflictError";
  }
}

export class LegacyArchiveInclusionExecutionError extends Error {
  constructor(
    readonly statusCode: 404 | 409 | 422,
    readonly reason: "not_found" | "inclusion_pending_issue_changed" | "not_includable" | "invalid_profile_regime",
  ) {
    super(reason);
    this.name = "LegacyArchiveInclusionExecutionError";
  }
}

// Conflito de uso único por registro histórico. A classe mora neste módulo LIVRE de Prisma para que o
// serviço a importe estaticamente sem arrastar o cliente de banco para dentro do `createApp` — o censo
// B-SAN3-18 monta o app sem DATABASE_URL e qualquer import estático de `database/prisma.js` o derruba.
export class LegacyArchivePromotionConflictError extends Error {
  readonly statusCode = 409;
  readonly reason = "promotion_already_executed";
  constructor() {
    super("promotion_already_executed");
    this.name = "LegacyArchivePromotionConflictError";
  }
}
