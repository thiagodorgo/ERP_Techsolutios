import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { RemovalPartiesCheck } from "./impound.removal-parties.js";
import type { YardTransferView } from "./impound-yard-transfer.js";
import type { DailyCap, DailyModel, ProfileScope, ReleaseRequirement } from "../jurisdiction/jurisdiction.types.js";

export const REPAIR_DAILY_SUSPENSION = "REPAIR_EXIT";

export type ImpoundActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω5P PR-05 — enums em INGLÊS validados na APP (sem CHECK de enum no banco). Labels PT-BR ficam no DTO.
// Máquina de estados §4.2 (14 estados). Mapeamento PT→EN em impound.dto.ts.
export const IMPOUND_STATUSES = [
  "IN_REMOVAL",
  "RECEPTION",
  "ACTIVE_CUSTODY",
  "RELEASE_IN_PROGRESS",
  "RELEASED_FOR_REPAIR",
  "RELEASED",
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
  "AUCTIONED",
  "AUCTION_CLOSED",
  "DIRECT_RECYCLING",
  "JUDICIAL_HOLD",
  "TRANSFERRED_OUT",
  "RELEASED_BY_COURT",
  "CLOSED",
  "CANCELLED",
] as const;
export type ImpoundStatus = (typeof IMPOUND_STATUSES)[number];

// B-GRV-PROCESSO-ENTRADA-REENVIO — passagem ABERTA: o veículo ainda está (ou está chegando) sob a guarda. Fora dela:
// liberado, leilão encerrado (arrematado e retirado), transferido, saída judicial, encerrado e anulado. Situação nova
// nasce aberta de propósito: o aviso de placa repetida erra para o lado de avisar.
const CLOSED_PROCESS_STATUSES: readonly ImpoundStatus[] = [
  "RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED",
];
export const OPEN_PROCESS_STATUSES: ReadonlySet<ImpoundStatus> = new Set(
  IMPOUND_STATUSES.filter((status) => !CLOSED_PROCESS_STATUSES.includes(status)),
);

export type ImpoundVoidAction = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly reason: string;
  readonly occurredAt: Date;
  /** O processo que fica, quando o anulado é repetido dele. */
  readonly duplicateOfProcessId?: string;
};

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — distância máxima entre as duas aberturas para o segundo ser repetido do primeiro.
export const DUPLICATE_OPEN_WINDOW_MS = 24 * 60 * 60 * 1000;

/** O que impede anular um repetido. A tela escolhe a frase por aqui; `message` já diz qual é. */
export type DuplicateVoidEffect =
  | "stage" | "payment" | "fiscal_document" | "notification" | "exit" | "release" | "hold" | "restriction" | "auction" | "evidence" | "adjustment";

export type VoidProcessInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly yardId: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly reason: string;
  readonly occurredAt: Date;
  /** Só na anulação de repetido: o processo que fica. */
  readonly duplicateOfProcessId?: string;
  /** Recusa quem não pode zerar cobrança. O repositório chama sob a trava, com a conta relida. */
  readonly assertCanZeroCharges?: (hasChargeToZero: boolean) => void;
};
export type ImpoundVoidResult = { readonly process: ImpoundProcess; readonly voidAction: ImpoundVoidAction };

export const REENTRY_REASONS = ["ERROR_CORRECTION", "CUSTODY_EXTENSION", "NEW_REMOVAL"] as const;
export type ReentryReason = (typeof REENTRY_REASONS)[number];
export const REENTRY_ORIGIN_STATUSES = ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT"] as const;

export type ImpoundReentry = {
  readonly id: string;
  readonly tenantId: string;
  readonly originProcessId: string;
  readonly newProcessId: string;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly reason: ReentryReason;
  readonly originExitAt: Date;
  readonly declaredEnteredAt: Date;
  readonly occurredAt: Date;
};

export type ReenterProcessInput = {
  readonly tenantId: string;
  readonly originProcessId: string;
  readonly actorId: string;
  readonly yardId: string;
  readonly clientActionId: string;
  readonly requestHash: string;
  readonly reason: ReentryReason;
  readonly occurredAt: Date;
  /** Retorno por revogação da saída: ninguém sabe quando o veículo volta, então a entrada é a hora da recepção. */
  readonly entryOnArrival?: boolean;
};

export type ImpoundReentryResult = { readonly process: ImpoundProcess; readonly reentry: ImpoundReentry };

export type ImpoundHold = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly originStatus: ImpoundStatus;
  readonly foundation: string;
  readonly activatedAt: Date;
  readonly releasedAt?: Date;
  readonly releaseDocumentReference?: string;
  readonly releaseReason?: string;
  readonly createdBy: string;
  readonly releasedBy?: string;
};

export type HoldProcessInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly yardId: string;
  readonly foundation: string;
  readonly occurredAt: Date;
};

export type ReleaseHoldInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly yardId: string;
  readonly reason: string;
  readonly documentReference: string;
  readonly occurredAt: Date;
};

export type ImpoundHoldResult = { readonly process: ImpoundProcess; readonly hold: ImpoundHold };

// Tipos de evento de custódia (closed union). Os subtipos de leilão são declarados AGORA só p/ os PRs donos
// (PR-12/13) os USAREM — aditivo-friendly. Em PR-05 o serviço só EMITE STATUS_CHANGE (abertura + transição) e
// SPOT_ASSIGNED (via assignSpot). Correção retroativa = novo evento ADJUSTMENT (NUNCA UPDATE/DELETE — I2).
export const CUSTODY_EVENT_TYPES = [
  "RECEPTION",
  "INSPECTION",
  "SPOT_ASSIGNED",
  "SPOT_MOVED",
  "YARD_TRANSFER",
  "PHOTO_SET",
  "PHOTO_INVALIDATED",
  "CHARGE_ACCRUAL",
  "NOTIFICATION",
  "PRESENTATION",
  "STATUS_CHANGE",
  "SEAL",
  "RELEASE",
  // B-AUTORIZACAO-INTERNA-DESFAZER — a autorização dada por dentro caiu; o conteúdo leva só {releaseId, undoId}.
  "RELEASE_APPROVAL_UNDONE",
  // B-LEG-M02-04b-serv (E2.10) — o retirante da liberação mudou (pessoa, nome ou documento): a assinatura e a
  // ciência colhidas para a versão anterior ficam vencidas. O payload leva SÓ {releaseId} — sem nome nem
  // documento (§2.8). O `seq` do último evento destes é a versão do retirante usada pela prova de saída.
  "RELEASE_RECIPIENT_CHANGED",
  "REENTRY_LINKED",
  // Ω5P PR-10a — SETTLEMENT: registro do ATO DE QUITAÇÃO (settled_*) na cadeia hash (I2). type é TEXT livre no
  // banco; a union é a allowlist da APP. RELEASE já existia (consumação da liberação).
  "SETTLEMENT",
  // B-LEG-M03-08a — estorno do ato de quitação: as cobranças do recibo voltaram a ficar em aberto.
  "SETTLEMENT_REVERSAL",
  "AUCTION_PREP",
  "AUCTION_LOTTED",
  "AUCTION_SOLD",
  "LEGACY_IMPORT",
  "AUCTION_CLOSED",
  // Ω5P PR-14a — AUCTION_SETTLEMENT: registro da LIQUIDAÇÃO em cascata §6º (I7) na cadeia hash. type é TEXT livre
  // no banco; a union é a allowlist da APP. Aditivo (mesmo padrão dos AUCTION_* acima); PR-14a é o único que EMITE.
  "AUCTION_SETTLEMENT",
  // B-LEILAO-ENVIO-E-RETORNO (V2) — correção do resultado confirmada por outra pessoa: o valor antigo fica aqui.
  "AUCTION_RESULT_CORRECTED",
  "ADJUSTMENT",
  // B-LEG-M06-08 08g (conserto d16leofix) — regularização de venda importada em DOIS atos: o PEDIDO grava a
  // identidade de quem pediu (actor_id) e a ação/motivo; a APROVAÇÃO referencia o seq do pedido consumido.
  "LEGACY_SALE_REGULARIZATION_REQUESTED",
  "LEGACY_SALE_REGULARIZATION_APPROVED",
] as const;
export type CustodyEventType = (typeof CUSTODY_EVENT_TYPES)[number];

// Valor JSON canonicalizável (money/km = string, nunca number; number só inteiro finito — ver hashchain).
export type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

export type ProcessRegime = {
  readonly scope: ProfileScope;
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
  readonly auctionEligibleDay: number;
  readonly auctionEdictBusinessDays: number;
  readonly dailyModel: DailyModel;
  readonly dailyCap: DailyCap;
  readonly releaseRequirements: readonly ReleaseRequirement[];
  readonly dailyServiceCatalogId?: string;
  // B-LEG-M03-03a (R-6) — regras de data e termos da diária congelados na abertura (retrato). Processo
  // anterior à migração ⇒ regras false e termos ausentes (conta como hoje). Decimais como string canônica.
  readonly dailyDateMidnightRule?: boolean;
  readonly dailyDateOvernightRule?: boolean;
  readonly dailyFreeAllowance?: string;
  readonly dailyQuantityCap?: string;
  readonly entryCompositionRequired?: boolean;
};

export type ImpoundProcess = {
  readonly id: string;
  readonly tenantId: string;
  readonly vehiclePlate?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleYear?: number;
  readonly vehicleCategory?: string;
  readonly vehicleTypeId?: string;
  readonly removalDocumentNumber?: string;
  readonly sealNumber?: string;
  readonly engineNumber?: string;
  readonly removalCalledTime?: string;
  readonly removalArrivalTime?: string;
  readonly removalDistanceKm?: string;
  readonly removalOriginCity?: string;
  readonly removalDestinationCity?: string;
  readonly driverName?: string;
  readonly ownerName?: string;
  readonly ownerPostalCode?: string;
  readonly ownerStreet?: string;
  readonly ownerNumber?: string;
  readonly ownerComplement?: string;
  readonly ownerNeighborhood?: string;
  readonly ownerCity?: string;
  readonly ownerState?: string;
  readonly ownerIbge?: string;
  readonly vehicleUnidentified: boolean;
  readonly unidentifiedReason?: string;
  readonly yardId?: string;
  readonly profileId: string;
  readonly regime?: ProcessRegime;
  // B-LEG-M12-12 — setor/filial e UOP da entrada (vínculos aditivos; o órgão segue em originAuthority).
  readonly branchId?: string;
  readonly branchName?: string;
  // `authorityUnitId` é a unidade de Órgãos e unidades; `uopId`, a UOP de filial dos processos antigos.
  readonly uopId?: string;
  readonly authorityUnitId?: string;
  readonly uopName?: string;
  // B-LEG-M09-06 (G-CAMPOS) — prestador e guincheiro da remoção, e a credencial da autoridade que pediu.
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly authorityCredentialId?: string;
  readonly status: ImpoundStatus;
  readonly enteredAt?: Date;
  // B-LEG-M12-12C — data de entrada INFORMADA na criação (t4-07). NÃO é o t0 do motor de diárias nem do de
  // notificações (esses leem enteredAt): vira enteredAt na recepção (IN_REMOVAL → RECEPTION).
  readonly declaredEnteredAt?: Date;
  // B-CORRECAO-DEPOIS-DA-SAIDA — presa: a cobrança usa billingEnteredAt (que pode ser vazia), e não enteredAt.
  readonly billingEntryLockedAt?: Date;
  readonly billingEnteredAt?: Date;
  readonly frozenAt?: Date;
  readonly voidedAt?: Date;
  readonly originAuthority: string;
  readonly originAgentName?: string;
  readonly authorityCaseNumber?: string;
  readonly incidentReportNumber?: string;
  readonly legalBasis?: string;
  readonly serviceOrderId?: string;
  // B-LEG-M12-07 — financeira do veículo financiado (vínculo ao processo; o NOME é resolvido na leitura).
  readonly financialInstitutionId?: string;
  readonly financialInstitutionName?: string;
  // Identidade do veículo (third_party_vehicle_identities) — interna: agrupa as passagens ("Ent." e o Histórico de
  // Custódias do dossiê). NUNCA sai em DTO (§allowlist).
  readonly identityId?: string;
  // B-LEG-M01-01a — passagem anterior (saída para pátio do MESMO tenant reabre custódia ligada).
  readonly originProcessId?: string;
  readonly custodySeqHead: number;
  readonly custodyHashHead?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CustodyEvent = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly seq: number;
  readonly type: CustodyEventType;
  readonly payload: CanonicalValue;
  readonly occurredAt: Date;
  readonly actorId?: string;
  readonly prevHash: string;
  readonly hash: string;
  readonly createdAt: Date;
  /** Só na leitura da linha do tempo e só em RELEASE_APPROVAL_UNDONE. Fica fora da cadeia: a conferência lê `payload`. */
  readonly approvalUndo?: ApprovalUndoDetail;
};

/** O que a história guarda da autorização desfeita. Os motivos são texto livre: quem os recebe é decisão do DTO. */
export type ApprovalUndoDetail = {
  readonly undoId: string;
  readonly approvedByName?: string;
  readonly approvedAt: Date;
  readonly authorityReference?: string;
  readonly documentType?: string;
  readonly documentUploadedAt?: Date;
  readonly samePersonReason?: string;
  readonly undoneByName?: string;
  readonly undoneAt: Date;
  readonly reason: string;
};

// Rascunho de evento (o que o serviço passa ao repositório; seq/prev_hash/hash são computados no append).
export type CustodyEventDraft = {
  readonly type: CustodyEventType;
  readonly payload: CanonicalValue;
  readonly occurredAt: Date;
  readonly actorId?: string;
};

// ── B-LEG-M01-01a — saída para outro destino (ato imutável ProcessExit) ─────────────────────────────────
// B-LEG-M06-05a — AUCTION_PICKUP: retirada física pelo arrematante (ato próprio do leilão, nunca pela saída genérica).
export const IMPOUND_EXIT_KINDS = ["OTHER_DESTINATION", "JUDICIAL", "AUCTION_PICKUP"] as const;
export type ImpoundExitKind = (typeof IMPOUND_EXIT_KINDS)[number];

export const IMPOUND_EXIT_DESTINATION_TYPES = [
  "AUTHORITY",
  "SAME_TENANT_YARD",
  "REPAIR",
  "THEFT_REPORT",
  "OTHER",
] as const;
export type ImpoundExitDestinationType = (typeof IMPOUND_EXIT_DESTINATION_TYPES)[number];
// B-LEG-M06-05a — destino exclusivo da retirada pelo arrematante. Fica FORA de IMPOUND_EXIT_DESTINATION_TYPES (a lista
// que a saída genérica aceita na entrada): o par AUCTION_PICKUP/AUCTION_WINNER só nasce pelo ato do leilão.
export const AUCTION_PICKUP_EXIT_DESTINATION_TYPE = "AUCTION_WINNER" as const;
export type ProcessExitDestinationType = ImpoundExitDestinationType | typeof AUCTION_PICKUP_EXIT_DESTINATION_TYPE;
export const AUCTION_PICKUP_EXIT_DESTINATION_LABEL = "Arrematante";

// Origens permitidas para a saída para outro destino (01a). Leilão ativo (AUCTION_ELIGIBLE/PREP/LOTTED/
// AUCTIONED) e liberação em curso ficam de fora por guardas próprias (A-12/A-13).
export const OTHER_DESTINATION_EXIT_ORIGINS = [
  "ACTIVE_CUSTODY",
  "JUDICIAL_HOLD",
  "RELEASED_FOR_REPAIR",
  "DIRECT_RECYCLING",
] as const;
export type OtherDestinationExitOrigin = (typeof OTHER_DESTINATION_EXIT_ORIGINS)[number];

export const IMPOUND_EXIT_DESTINATION_LABELS: Readonly<Record<ImpoundExitDestinationType, string>> = {
  AUTHORITY: "Órgão público",
  SAME_TENANT_YARD: "Pátio da mesma organização",
  REPAIR: "Reparo",
  THEFT_REPORT: "Comunicação de furto",
  OTHER: "Outro destino",
};

export function assertOtherDestinationExitOrigin(status: ImpoundStatus): void {
  if (status === "AUCTION_ELIGIBLE" || status === "AUCTION_PREP" || status === "LOTTED" || status === "AUCTIONED") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_blocked_by_active_auction", "Saída bloqueada: processo em leilão ativo.");
  }
  if (status === "RELEASE_IN_PROGRESS") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_blocked_by_active_release", "Saída bloqueada: liberação em curso.");
  }
  // B-LEG-M06-05a — o vendido consumado só sai pela retirada do arrematante (autorização + ato próprio do leilão).
  if (status === "AUCTION_CLOSED") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_requires_auction_pickup", "Veículo arrematado: a saída exige a retirada pelo arrematante.");
  }
  if (!(OTHER_DESTINATION_EXIT_ORIGINS as readonly string[]).includes(status)) {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_origin_not_allowed", "Origem não permite saída para outro destino.");
  }
}

// B-LEG-M01-01b — saída judicial. Origem SOMENTE custódia ativa (P1=A: o bloqueio judicial é retenção, não
// entrega; JUDICIAL_HOLD exige levantamento formal ANTES, pela transição existente JUDICIAL_HOLD→ACTIVE_CUSTODY).
// Leilão ativo e liberação em curso bloqueiam com os MESMOS reasons da saída para outro destino (A-14/A-15).
export const JUDICIAL_EXIT_ORIGINS = ["ACTIVE_CUSTODY"] as const;
export type JudicialExitOrigin = (typeof JUDICIAL_EXIT_ORIGINS)[number];

export function assertJudicialExitOrigin(status: ImpoundStatus): void {
  if (status === "AUCTION_ELIGIBLE" || status === "AUCTION_PREP" || status === "LOTTED" || status === "AUCTIONED") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_blocked_by_active_auction", "Saída judicial bloqueada: processo em leilão ativo.");
  }
  if (status === "RELEASE_IN_PROGRESS") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_blocked_by_active_release", "Saída judicial bloqueada: liberação em curso.");
  }
  if (!(JUDICIAL_EXIT_ORIGINS as readonly string[]).includes(status)) {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "exit_origin_not_allowed", "Origem não permite saída judicial; levante o bloqueio formalmente antes.");
  }
}


export type ProcessExit = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: ImpoundExitKind;
  readonly destinationType: ProcessExitDestinationType;
  readonly destinationRef?: string;
  readonly destinationLabel: string;
  readonly destinationYardId?: string;
  readonly exitAt: Date;
  readonly recordedAt: Date;
  readonly reason?: string;
  readonly courtCaseNumber?: string;
  readonly courtName?: string;
  readonly officerName?: string;
  readonly orderReference?: string;
  // B-SAIDA-JUDICIAL-MANDADO — o mandado que sustenta a saída judicial; ausente = ato antigo ("sem mandado anexado").
  readonly orderDocumentId?: string;
  readonly debtOpenAmount?: string;
  readonly debtSnapshot?: CanonicalValue | null;
  readonly authorization?: ExitAuthorization;
  readonly createdBy?: string;
  readonly createdAt: Date;
};

/** O que o documento que autoriza a saída é, declarado por quem a registra. */
export type ExitDocumentKind = "RELEASE_DOCUMENT" | "WRITTEN_ORDER" | "POLICE_REPORT";

/** `issuerBody`: o órgão que mandou, na ordem escrita; a delegacia, no boletim. */
export type ExitAuthorization = {
  readonly documentId: string;
  readonly kind: ExitDocumentKind;
  readonly reference: string;
  readonly issuerName?: string;
  readonly issuerBody?: string;
  readonly samePersonReason?: string;
};

export type RefusedExitDebtInput = {
  readonly includeRemoval: boolean;
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type OtherDestinationExitInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly destinationType: ImpoundExitDestinationType;
  readonly destinationRef?: string;
  readonly exitAt: Date;
  readonly reason: string;
  readonly authorization: ExitAuthorization;
  // Valor que a pessoa viu e confirmou; se o apurado for outro, nada sai.
  readonly confirmedDebtAmount?: string;
  readonly actorId: string;
  readonly recordedAt: Date;
};

// B-LEG-M01-01b — entrada da saída judicial. O débito é apurado pelo servidor (chargeState), nunca pelo corpo.
// debtOpenAmount = saldo devedor apurado (string decimal exata); debtSnapshot = retrato reduzido do ledger.
export type JudicialExitInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly courtCaseNumber: string;
  readonly courtName: string;
  readonly officerName: string;
  readonly officerFunctionalId: string;
  readonly orderReference: string;
  // B-SAIDA-JUDICIAL-MANDADO — id do mandado (custody_document, guardado, desta passagem). Obrigatório.
  readonly orderDocumentId: string;
  readonly exitAt: Date;
  readonly debtOpenAmount: string;
  readonly debtSnapshot: CanonicalValue;
  readonly confirmedDebtAmount?: string;
  readonly actorId: string;
  readonly recordedAt: Date;
};

export type ImpoundProcessExitResult = {
  readonly process: ImpoundProcess;
  readonly exit: ProcessExit;
  // B-LEG-M01-01b — termo de liberação judicial emitido na saída (mecanismo versionado M01-07).
  readonly termDocumentId?: string;
};

// B-LEG-M01-01b — resumo do ato de saída para a linha da lista (filas R/O). O campo judicial (courtCaseNumber)
// só desce ao DTO para quem tem impound:read_judicial_removals E em item judicial (A-10/A-11); furto é
// protegido na lista ("Destino restrito", EM-2a). O dado completo vive no detalhe autorizado.
export type ImpoundProcessExitSummary = {
  readonly kind: ImpoundExitKind;
  readonly destinationType: ProcessExitDestinationType;
  readonly destinationLabel: string;
  readonly exitAt: Date;
  readonly reason?: string;
  readonly courtCaseNumber?: string;
  readonly termIssued: boolean;
  // Só a leitura da ficha (quem já vê a saída) usa os campos abaixo; lista e fila não os expõem.
  readonly courtName?: string;
  readonly officerName?: string;
  readonly orderReference?: string;
  readonly orderDocumentId?: string;
  readonly authorizationDocumentId?: string;
  readonly debtOpenAmount?: string;
};

/** Documento guardado desta passagem que a saída aceita: nome, tipo, data e quem enviou. Nunca o conteúdo. */
export type ExitDocumentEntry = {
  readonly id: string;
  readonly documentType: "oficio" | "mandado";
  readonly fileName?: string;
  readonly uploadedAt: Date;
  readonly uploadedBy?: string;
};
// B-GRV-PROCESSO-ENTRADA-REENVIO — a chave do envio da abertura (única por organização) e a impressão do pedido.
export type ImpoundOpenAction = { readonly openActionId: string; readonly openRequestHash: string };

export type CreateImpoundProcessInput = {
  readonly simplePreentry?: boolean;
  readonly id?: string;
  readonly tenantId: string;
  readonly vehiclePlate?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleYear?: number;
  readonly vehicleCategory?: string;
  readonly vehicleTypeId?: string;
  readonly removalDocumentNumber?: string;
  readonly sealNumber?: string;
  readonly engineNumber?: string;
  readonly removalCalledTime?: string;
  readonly removalArrivalTime?: string;
  readonly removalDistanceKm?: string;
  readonly removalOriginCity?: string;
  readonly removalDestinationCity?: string;
  readonly driverName?: string;
  readonly ownerName?: string;
  readonly ownerPostalCode?: string;
  readonly ownerStreet?: string;
  readonly ownerNumber?: string;
  readonly ownerComplement?: string;
  readonly ownerNeighborhood?: string;
  readonly ownerCity?: string;
  readonly ownerState?: string;
  readonly ownerIbge?: string;
  readonly vehicleUnidentified: boolean;
  readonly unidentifiedReason?: string;
  readonly yardId?: string;
  readonly profileId: string;
  readonly originAuthority: string;
  // B-LEG-M12-12 — setor/filial e UOP informados ou herdados do recorte do usuário na entrada manual.
  readonly branchId?: string;
  readonly uopId?: string;
  readonly authorityUnitId?: string;
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly authorityCredentialId?: string;
  readonly originAgentName?: string;
  readonly authorityCaseNumber?: string;
  readonly incidentReportNumber?: string;
  readonly legalBasis?: string;
  readonly serviceOrderId?: string;
  // B-LEG-M12-07 — financeira escolhida no lançamento do veículo financiado (id + nome já resolvido pelo serviço).
  readonly financialInstitutionId?: string;
  readonly financialInstitutionName?: string;
  readonly identityId?: string;
  readonly originProcessId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  // B-LEG-M12-12C — data de entrada declarada na criação (coluna declared_entered_at; nunca entered_at aqui).
  readonly declaredEnteredAt?: Date;
  // B-GRV-PROCESSO-ENTRADA-REENVIO — chave do envio e impressão digital do pedido; ausente nas portas sem chave.
  readonly openAction?: ImpoundOpenAction;
  readonly checkRemovalParties?: RemovalPartiesCheck;
  // Evento de abertura (STATUS_CHANGE null→IN_REMOVAL) computado na MESMA tx do INSERT do processo.
  readonly openingEvent: CustodyEventDraft;
  // B-LEG-M12-12C — itens de cobrança da entrada (t4-13), gravados na MESMA tx/unidade do processo, na ordem
  // recebida, cada um com o seu evento CHARGE_ACCRUAL encadeado depois da abertura. O preço é o da tarifa,
  // resolvido pelo serviço e reconferido sob a tx pelo repositório (nunca um valor vindo do cliente).
  readonly charges?: readonly EntryChargeDraft[];
};

// B-LEG-M12-12C — encargo da entrada já resolvido pelo serviço. `unitAmount`/`currency` são os da tarifa NO
// momento da resolução; o repositório relê a tarifa dentro da transação e recusa (422 entry_charge_preview_stale)
// se ela mudou entre a resolução e a gravação. Dinheiro em string canônica "0.00".
export type EntryChargeDraft = {
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly tariffId: string;
  readonly serviceCatalogId: string;
  readonly description?: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly totalAmount: string;
  readonly currency: string;
};

// B-LEG-M12-12C — o que a prévia e a criação precisam saber para resolver a tarifa com as MESMAS entradas do motor
// de diárias (loadAccrualContext): escopo do perfil, catálogo da diária do perfil e a filial do PÁTIO.
export type EntryPricingContext = {
  readonly profileScope?: "PUBLIC_AGREEMENT" | "PRIVATE_CONTRACT";
  readonly dailyServiceCatalogId?: string;
  readonly dailyServiceCatalogName?: string;
  readonly yardBranchId?: string;
};

// B-LEG-M12-12C — catálogo de serviço ATIVO ligado ao perfil por custody_profile_id ("sugerido pelo perfil").
export type EntryCatalogRef = {
  readonly id: string;
  readonly name: string;
  readonly createdAt: Date;
};

export type UpdateImpoundProcessInput = {
  readonly tenantId: string;
  readonly processId: string;
  // Metadado do bem/origem — NUNCA status/seq/head (a FSM é o único caminho de status).
  readonly vehiclePlate?: string | null;
  readonly vehicleChassis?: string | null;
  readonly vehicleRenavam?: string | null;
  readonly vehicleBrand?: string | null;
  readonly vehicleModel?: string | null;
  readonly vehicleColor?: string | null;
  readonly vehicleYear?: number | null;
  readonly vehicleCategory?: string | null;
  readonly vehicleTypeId?: string | null;
  readonly removalDocumentNumber?: string | null;
  readonly driverName?: string | null;
  readonly ownerName?: string | null;
  readonly ownerPostalCode?: string | null;
  readonly ownerStreet?: string | null;
  readonly ownerNumber?: string | null;
  readonly ownerComplement?: string | null;
  readonly ownerNeighborhood?: string | null;
  readonly ownerCity?: string | null;
  readonly ownerState?: string | null;
  readonly ownerIbge?: string | null;
  readonly enteredAt?: Date;
  readonly originAgentName?: string | null;
  readonly authorityCaseNumber?: string | null;
  readonly incidentReportNumber?: string | null;
  readonly legalBasis?: string | null;
  // B-LEG-M12-07 — vínculo da financeira (id + nome resolvido).
  readonly financialInstitutionId?: string | null;
  readonly financialInstitutionName?: string | null;
  readonly supplierId?: string | null;
  readonly towDriverId?: string | null;
  readonly authorityCredentialId?: string | null;
  readonly checkRemovalParties?: RemovalPartiesCheck;
  // Prende a data da cobrança; `null` solta; ausente não mexe. Só a correção da entrada usa.
  readonly billingEntryLock?: { readonly lockedAt: Date; readonly enteredAt: Date | null } | null;
  readonly updatedBy?: string;
  // Correção e evento ADJUSTMENT são persistidos na mesma operação/tx.
  readonly event: CustodyEventDraft;
};

// B-LEG-M01-02 — filas da tela principal do velho (mesma grade, conjuntos de estados distintos). A fila
// "em pátio" = custódia ativa + recepção + bloqueio + leilão (equivalente ao modo A do velho); "liberados"
// = liberado (modo B). As filas R/O (outro destino/oficial de justiça) nascem no B-LEG-M01-01.
// B-LEG-M01-01b — filas R (outros destinos) e O (retirados por oficial de justiça). O ⊂ R: a saída judicial
// aparece nas duas; a fila R agrega TRANSFERRED_OUT + RELEASED_BY_COURT, a O só RELEASED_BY_COURT.
// B-APP-PONTA-A-PONTA FP-5a — "Chegou, aguardando recebimento": a OS que trouxe o veículo foi concluída e o operador do
// pátio ainda não terminou de recebê-lo (em remoção ou na recepção).
export const IMPOUND_QUEUES = ["in_yard", "released", "auction", "other_destinations", "judicial", "awaiting_receipt"] as const;
export type ImpoundQueue = (typeof IMPOUND_QUEUES)[number];

// B-LEG-M06-01c0 — funil de leilão: os 6 estados na ordem do rito (mesma ordem do adapter da tela).
export const AUCTION_FUNNEL_STATUSES = [
  "AUCTION_ELIGIBLE",
  "AUCTION_PREP",
  "LOTTED",
  "AUCTIONED",
  "AUCTION_CLOSED",
  "DIRECT_RECYCLING",
] as const satisfies readonly ImpoundStatus[];

export type AuctionFunnelResult = {
  readonly stages: { readonly status: ImpoundStatus; readonly count: number }[];
  readonly total: number;
  readonly eligible_without_lot: {
    readonly total: number;
    readonly by_vehicle_type: { readonly vehicle_type_id: string | null; readonly name: string | null; readonly count: number }[];
  };
};

// B-LEG-M01-02 — ordenação de servidor. Campos ordenáveis = colunas que mapeiam direto para impound_processes
// (allowlist: nada fora desta lista chega ao ORDER BY). Desempate sempre por id, para a página não oscilar.
export const IMPOUND_SORT_FIELDS = [
  "entered_at",
  "vehicle_plate",
  "vehicle_brand",
  "vehicle_model",
  "vehicle_color",
  "status",
  "origin_authority",
  "created_at",
] as const;
export type ImpoundSortField = (typeof IMPOUND_SORT_FIELDS)[number];
export type ImpoundSortDir = "asc" | "desc";

// Filtro de período: "entry" usa a data de entrada (default, filas de pátio); "exit" usa a data de saída
// (impound_releases.released_at). As datas são DIAS DE NEGÓCIO de São Paulo (src/config/business-time.ts).
export const IMPOUND_PERIOD_FIELDS = ["entry", "exit"] as const;
export type ImpoundPeriodField = (typeof IMPOUND_PERIOD_FIELDS)[number];

export type ListImpoundProcessInput = {
  readonly tenantId: string;
  readonly processIds?: readonly string[];
  // Conjunto de estados expandido: vem do parâmetro `status` (1 estado) OU `queue` (conjunto de fila).
  readonly statuses?: readonly ImpoundStatus[];
  readonly yardId?: string;
  readonly unassignedYard?: boolean;
  readonly profileId?: string;
  readonly branchId?: string;
  // Casa a unidade nova ou a UOP de filial do processo antigo.
  readonly uopId?: string;
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly vehicleTypeId?: string;
  readonly financialInstitutionId?: string;
  readonly financed?: boolean;
  readonly restrictionType?: LegalRestrictionType | "ANY";
  readonly includeQueueTotals?: boolean;
  readonly withoutActiveAuctionLot?: boolean;
  // B-LEG-M08-03b — lacuna de pessoa (Sem proprietário / Proprietário sem endereço).
  readonly personGap?: PersonGap;
  // B-APP-PONTA-A-PONTA FP-5a — só processo cuja OS vinculada está concluída (a entrega foi feita).
  readonly delivered?: boolean;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly allowedProfileIds?: readonly string[];
  readonly plate?: string;
  // Busca de servidor multi-campo (placa normalizada, chassi, RENAVAM, fabricante, modelo, cor).
  readonly search?: string;
  readonly releaseQueueSearch?: { readonly term: string; readonly personalDataRead: boolean };
  readonly releaseOwnerOrder?: { readonly descending: boolean; readonly personalDataRead: boolean };
  // Filtro de período. periodStart/periodEnd inclusive (periodEnd = fim do dia).
  readonly periodStart?: Date;
  readonly periodEnd?: Date;
  readonly periodField?: ImpoundPeriodField;
  // B-LEG-M01-01b2 — filtros autoritativos do ato de saída. Dias são completos entre entrada e saída.
  readonly exitKinds?: readonly ImpoundExitKind[];
  readonly destinationType?: ImpoundExitDestinationType;
  readonly yardDaysMin?: number;
  readonly yardDaysMax?: number;
  /** Saída judicial cujo termo de liberação ainda não foi impresso nenhuma vez. */
  readonly termPending?: boolean;
  // Filtro por autoridade solicitante.
  readonly authority?: string;
  readonly exactAuthority?: string;
  // Dossiê fotográfico: somente processos cuja ENTRADA ainda não cobre todos os conjuntos obrigatórios válidos.
  readonly missingRequiredEntryPhotos?: boolean;
  // Ordenação de servidor (B-LEG-M01-02): campo permitido + direção. Ausente = created_at desc (default).
  readonly sortBy?: ImpoundSortField;
  readonly sortDir?: ImpoundSortDir;
  // B-LEG-M01-02 — colunas da grade que não estão no processo: "Saída" (última released_at) e "Ent." (passagens
  // do veículo na organização). Só a lista da tela pede; as varreduras internas (painel, aprovação) não pagam isso.
  readonly includeListColumns?: boolean;
  readonly limit: number;
  readonly offset: number;
};

// Situação fiscal da linha, declarada aqui para que os tipos do pátio não dependam do módulo fiscal: a carga do sistema
// antigo os importa e não pode alcançá-lo, nem por tipo. Quem monta o valor é o serviço, na atribuição que o tsc confere.
type ImpoundNfseSituation = "rejected" | "stuck" | "unknown" | "to_issue" | "processing" | "confirmed" | "cancelled";
export type ImpoundProcessNfseRow = {
  readonly worst: ImpoundNfseSituation | null;
  readonly withNote: number;
  readonly confirmed: number;
  readonly withNoteAmount: string;
  readonly stuckDays: number | null;
  readonly noNoteReason: "no_eligible_charges" | "no_settled_charges" | null;
  readonly rejectionReason: string | null;
  readonly lines: ReadonlyArray<{
    readonly chargeId: string;
    readonly description: string | null;
    readonly amount: string;
    readonly situation: ImpoundNfseSituation | "none";
    readonly number: string | null;
    readonly daysInProcessing: number | null;
  }>;
};

// Linha da lista: o processo + as colunas derivadas pedidas por includeListColumns. "Ent." conta os processos da
// MESMA organização com a MESMA identidade de veículo (identity_id) — a mesma ligação do Histórico de Custódias do
// dossiê, então a linha e o dossiê dizem o mesmo número. Sem identidade resolvida, a passagem é só a própria (1).
export type ImpoundProcessListRow = ImpoundProcess & {
  readonly releasedAt?: Date;
  readonly nfse?: ImpoundProcessNfseRow | null;
  readonly entryCount?: number;
  // B-LEG-M01-04a (A4) — motivos EM TEXTO das restrições ATIVAS do processo. Vetor vazio = nenhuma restrição
  // registrada; nunca significa "consultado e sem restrição" (T-03). case_number NUNCA entra aqui (A9).
  readonly restrictionAlerts?: readonly LegalRestrictionAlert[];
  // B-LEG-M01-01b — resumo do ato de saída (filas R/O). O DTO mascara furto ("Destino restrito") e o número da
  // ordem só desce para quem tem impound:read_judicial_removals em item judicial (A-10/A-11).
  readonly exit?: ImpoundProcessExitSummary;
  readonly termIssued?: boolean;
  readonly vehicleTypeName?: string | null;
  readonly yardName?: string | null;
  readonly delivery?: ImpoundProcessDelivery;
  readonly receptionPending?: ReceptionPending | null;
  readonly activeAuctionEvent?: { readonly id: string; readonly name: string } | null;
};

// B-APP-PONTA-A-PONTA FP-5a — a entrega no pátio, lida da OS vinculada (completed_at/completed_by): não há cópia no
// processo. Não é a entrada: a diária continua começando em `enteredAt`. Sem `deliveredBy` = concluída antes da coluna.
export type ImpoundProcessDelivery = {
  readonly deliveredAt?: Date;
  readonly deliveredBy?: string;
};

export type ReceptionPending = {
  readonly reason: string;
  readonly recordedAt: Date;
  readonly actorId?: string;
  readonly actorName?: string | null;
};

// Alerta textual da lista: tipo + motivo. Sem número de processo judicial, sem tenant, sem autor.
export type LegalRestrictionAlert = {
  readonly type: LegalRestrictionType;
  readonly reason: string;
};

export type ActiveAuctionLot = { readonly id: string; readonly name: string; readonly lotId: string };

/** Onde o veículo está, para quem lê a ficha sem ler o cadastro de Pátios. `currentSpot: null` = lida e sem vaga. */
export type ImpoundProcessPlace = {
  readonly yardName: string | null;
  readonly vehicleTypeName: string | null;
  readonly currentSpot: { readonly id: string; readonly code: string } | null;
};

// Dossiê (GET /impound-processes/:processId): processo + restrições + perfil operacional (A5).
export type ImpoundProcessDetail = {
  readonly process: ImpoundProcess;
  readonly place: ImpoundProcessPlace;
  readonly activeAuctionEvent: ActiveAuctionLot | null;
  readonly legalRestrictions: readonly ProcessLegalRestriction[];
  readonly operationalProfile?: ProcessOperationalProfile;
  /** Ausente = quem lê não registra saída (ou o veículo não está no pátio). */
  readonly exitDocuments?: readonly ExitDocumentEntry[];
  /** Ato de saída, só para quem já o vê. */
  readonly exitAct?: ImpoundProcessExitSummary & { readonly document?: ExitDocumentEntry };
  /** Troca de pátio em andamento: o veículo está em trajeto. */
  readonly yardTransfer?: YardTransferView;
  /** Só em recepção: quem lê pode registrar a pendência do recebimento (permissão e não ter feito a entrega). */
  readonly canConfirmReceptionDocuments?: boolean;
  readonly canRegisterReceptionPending?: boolean;
  readonly canReceiveVehicle?: boolean;
};

// Cabeçalho textual usado em impressos do processo. branchId permanece interno para vincular o
// logotipo; o DTO público expõe somente a allowlist cadastral aprovada.
export type IssuingLetterhead = {
  readonly source: "BRANCH";
  readonly branchId: string;
  readonly displayName: string;
  readonly cnpj: string | null;
  readonly phone: string | null;
  readonly companyEmail: string | null;
  readonly address: {
    readonly postalCode: string | null;
    readonly street: string | null;
    readonly number: string | null;
    readonly district: string | null;
    readonly city: string | null;
    readonly state: string | null;
  };
};

export const LEGAL_RESTRICTION_TYPES = ["RENAJUD", "FINANCING", "THEFT", "BLOCK", "JUDICIAL_CASE"] as const;
export type LegalRestrictionType = (typeof LEGAL_RESTRICTION_TYPES)[number];
export const LEGAL_RESTRICTION_ORIGINS = ["MANUAL", "OFFICIAL_DOCUMENT", "EXTERNAL_LOOKUP"] as const;
export type LegalRestrictionOrigin = (typeof LEGAL_RESTRICTION_ORIGINS)[number];

export type ProcessLegalRestriction = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly type: LegalRestrictionType;
  readonly reason: string;
  readonly origin: LegalRestrictionOrigin;
  readonly validFrom: Date;
  readonly validTo?: Date;
  readonly caseNumber?: string;
  readonly legacyBlockCode?: string;
  readonly closureReason?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ProcessOperationalProfile = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly removalKm?: string;
  readonly removalPlatformType?: string;
  readonly declaredVehicleValue?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CreateLegalRestrictionInput = Pick<ProcessLegalRestriction,
  "tenantId" | "processId" | "type" | "reason" | "origin" | "validFrom" | "caseNumber" | "legacyBlockCode" | "createdBy">;
// PATCH de restrição (§1.2): encerramento (validTo + closureReason) e/ou correção de motivo. Nunca delete
// físico; `origin` é imutável pela API pública (E4 — EXTERNAL_LOOKUP só pelo adaptador interno do bloco 13).
export type UpdateLegalRestrictionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly restrictionId: string;
  readonly reason?: string;
  readonly validTo?: Date;
  readonly closureReason?: string;
  readonly updatedBy: string;
};
export type UpsertOperationalProfileInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly removalKm?: string;
  readonly removalPlatformType?: string;
  readonly updatedBy: string;
};

export const PERSON_GAPS = ["missing_owner", "owner_missing_address"] as const;
export type PersonGap = (typeof PERSON_GAPS)[number];

// Resumo de processo para contagens escopadas da fatia 03b-a (insights). Sem PII.
export type ImpoundProcessSummary = {
  readonly id: string;
  readonly yardId?: string;
  readonly profileId: string;
  readonly branchId?: string;
  readonly createdAt: Date;
};

export type ReleaseQueueStatusTotal = {
  readonly status: string;
  readonly total: number;
  readonly withRestriction: number;
  readonly byYard: readonly { readonly yardId: string | null; readonly count: number }[];
  readonly byAuthority: readonly { readonly originAuthority: string; readonly count: number }[];
};

export type ListImpoundProcessResult = {
  readonly items: readonly ImpoundProcessListRow[];
  readonly queueTotals?: readonly ReleaseQueueStatusTotal[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type ImpoundExitAggregateBucket = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
};

export type ImpoundExitMonthlyPoint = {
  readonly month: string;
  readonly otherDestinations: number;
  readonly judicial: number;
};

export type ImpoundExitAggregates = {
  readonly total: number;
  readonly monthlySeries: readonly ImpoundExitMonthlyPoint[];
  readonly byDestination: readonly ImpoundExitAggregateBucket[];
  readonly byYardDays: readonly ImpoundExitAggregateBucket[];
  readonly byCourt: readonly ImpoundExitAggregateBucket[];
  readonly byYard: readonly ImpoundExitAggregateBucket[];
  readonly trend: {
    readonly current: number;
    readonly previous: number;
    readonly delta: number;
    readonly direction: "up" | "down" | "stable";
  };
  readonly periodStart: Date;
  readonly periodEnd: Date;
};

export type ImpoundExitAggregateQuery = {
  readonly tenantId: string;
  readonly exitKinds: readonly ImpoundExitKind[];
  readonly destinationType?: ImpoundExitDestinationType;
  readonly yardDaysMin?: number;
  readonly yardDaysMax?: number;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly asOf: Date;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly allowedProfileIds?: readonly string[];
};

// Transição atômica: o serviço decide legalidade+guarda (impound.transitions.ts) e passa o expectedFrom +
// efeitos; o repositório aplica sob lock (FOR UPDATE) numa só tx com o append do STATUS_CHANGE.
export type ApplyTransitionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus;
  readonly expectedCustodySeq?: number;
  readonly to: ImpoundStatus;
  readonly setEnteredAt: boolean;
  readonly setFrozenAt: boolean;
  readonly freezeAt?: Date;
  readonly event: CustodyEventDraft;
  readonly sealNumber?: string;
};

export type AppendEventInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly event: CustodyEventDraft;
};

// Ω5P PR-06 (F-1) — abertura de custódia pelo SWEEP em UMA ÚNICA tx: INSERT do processo (IN_REMOVAL) + evento de
// abertura + âncora. A chegada é CONFIRMADA depois (FSM IN_REMOVAL→RECEPTION); o processo fica Em remoção até lá.
// occurredAt do evento de abertura = completedAt (referência t0 da OS, art. 21 §1º).
export type OpenFromRemovalInput = {
  readonly tenantId: string;
  readonly serviceOrderId: string;
  readonly profileId: string;
  readonly originAuthority: string;
  readonly unidentifiedReason: string;
  readonly completedAt: Date;
  readonly actorId?: string;
  // B-CADASTROS-COMPLETOS F2 — pátio da OS de origem (a varredura o traz; a abertura direta exige). A filial
  // (branch) NÃO é campo de entrada: é lida de yards.branch_id dentro da abertura atômica no Postgres.
  readonly yardId?: string;
  // Ω-VID PR-05 — hints do veículo vindos de WorkOrder.service_details (todos OPCIONAIS — não quebram os ~15
  // test-callers). SEMEIAM a identidade AGREGADORA (ThirdPartyVehicleIdentity) na MESMA tx da abertura; o
  // PROCESSO segue vehicle_unidentified=true (a identidade dele é confirmada pela vistoria — D-Ω5P-REC-10).
  readonly vehiclePlate?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly removalDocumentNumber?: string;
  readonly driverName?: string;
  // Proprietário completado na triagem do pedido do órgão; vem do pedido, nunca de service_details.
  readonly ownerName?: string;
};

export type LateEntryGrant = {
  readonly id: string;
  readonly tenantId: string;
  readonly requesterUserId: string;
  readonly approverUserId: string;
  readonly scope: "impound_entry";
  readonly reason: string;
  readonly validOn: string;
  readonly createdAt: Date;
};

export type CreateLateEntryGrantInput = Omit<LateEntryGrant, "id" | "createdAt">;

// Ω5P PR-06 (I1 real) — alocação/vacância/movimentação ATÔMICA cross-módulo (yard+impound) numa ÚNICA tx:
// compõe a ocupação da vaga + o UPDATE de yard_id + o append do CustodyEvent. Falha de qualquer passo → rollback
// de tudo (elimina o vacate compensatório do PR-05). occurredAt = instante do evento na cadeia.
export type AssignSpotAtomicInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly spotId: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type VacateSpotAtomicInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly spotId: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type MoveSpotAtomicInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly fromSpotId: string;
  readonly toSpotId: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type AppendEventResult = {
  readonly process: ImpoundProcess;
  readonly event: CustodyEvent;
};

export class ImpoundError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
    // Só o que a tela precisa para o próximo passo (ids e situação); quem o serializa é a rota que o declara.
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "ImpoundError";
  }
}
