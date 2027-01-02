import type { AuctionReadinessCandidate } from "./auction.eligibility.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { ImpoundStatus, LegalRestrictionType } from "../impound/impound.types.js";
import type { ReleaseChargeBasis } from "../release/release.types.js";
import type { ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import type { SamePersonRequest } from "./auction.repository.js";

export type AuctionActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type AuctionDebtsSettledPort = (tenantId: string, processId: string) => Promise<boolean>;

export type AuctionEventRecord = {
  hasSentOutside?: boolean;
  id: string; tenantId: string; branchId: string | null; branchName?: string | null; name: string;
  auctionOn: Date; edictOn: Date | null; classification: AuctionClassification | null;
  legacyClassificationLabel: string | null; status: "DRAFT" | "PUBLISHED" | "CANCELLED";
  version: number; publishedAt: Date | null; cancelledAt: Date | null;
  cancelledBy: string | null; cancelledReason: string | null;
  createdBy: string; updatedBy: string; clientActionId: string;
  createdAt: Date; updatedAt: Date;
};

export type AuctionEventChangeRecord = {
  id: string; tenantId: string; eventId: string; version: number; actorId: string;
  reason: string | null; before: Record<string, unknown> | null;
  after: Record<string, unknown> | null; createdAt: Date;
};

export type AuctionLotRecord = {
  id: string; tenantId: string; eventId: string; processId: string;
  classification: AuctionClassification | null; legacyClassificationLabel: string | null;
status: "PLANNED" | "CANCELLED";
  // B-LEG-M06-04 — resultado e retirada
  lotNumber?: string; withdrawnAt?: Date; withdrawReason?: string; withdrawnBy?: string;
  closeReason?: "DESERTED"; closedAt?: Date;
  // B-LEG-M06-02 — fotografia do saldo na data do leilão (projection.balance do M03)
  balanceSnapshot: string | null; balanceAsOf: string | null; balanceAsOfSource: string | null;
  createdBy: string; updatedBy: string;
  createdAt: Date; updatedAt: Date;
};

// B-LEG-M06-02 — item de processo apto para o leilão (GET /auction-events/:eventId/eligible)
export type EligibleProcessItem = {
  readonly process_id: string;
  readonly vehicle_label: string | null;
  readonly plate: string | null;
  readonly brand_model: string | null;
  readonly entered_at: string | null; // ISO
  readonly days_in_yard: number;
  // balance fields: só presentes para quem tem charging:project (P-EM749 = A)
  readonly balance?: string;
  readonly balance_as_of?: string;
  readonly balance_snapshot?: string;
  readonly balance_restricted?: true;
  readonly restriction_alerts: readonly { type: string; label: string }[];
  readonly eligible: boolean;
  readonly eligible_from?: string;
  readonly reasons: readonly string[];
};

export type EligibleListQuery = {
  readonly situation?: "pending";
  readonly plate?: string;
  readonly vehicle_type_id?: string;
  readonly process_id?: string; // single-process mode (shows eligible=false)
  readonly offset: number;
  readonly limit: number;
};

export type AddLotsBody = {
  readonly process_ids: string[];
  readonly classification?: unknown;
  readonly legacy_classification_label?: unknown;
};

export type AuctionLotCreationFields = {
  readonly classification: AuctionLotRecord["classification"];
  readonly legacyLabel: string | null;
  readonly mode?: "batch";
};

export type PreviewLotsResult = {
  readonly count: number;
  readonly balance: string | null;
};

export type AddLotsResult = {
  readonly items: Array<{ lot: AuctionLotRecord; created: boolean }>;
  readonly created_count: number;
  readonly skipped_count: number;
};

export type AuctionEventFields = Pick<AuctionEventRecord, "branchId" | "name" | "auctionOn" | "edictOn" | "classification" | "legacyClassificationLabel">;

// Lista de eventos (A3): ordem pelos campos do cadastro antigo; desempate sempre por id ascendente.
export const AUCTION_EVENT_SORT_FIELDS = ["auction_on", "edict_on", "name", "classification", "status", "id"] as const;

export type AuctionEventListQuery = {
  search: string; sort: (typeof AUCTION_EVENT_SORT_FIELDS)[number]; order: "asc" | "desc";
  offset: number; limit: number; includeCancelled: boolean;
  today: string;
  situation?: AuctionEventSituation;
  window?: AuctionEventWindow;
  classification?: AuctionClassification | "none";
  branchId?: string;
  auctionOnFrom?: string;
  auctionOnTo?: string;
  onDate?: string;
};


export const AUCTION_EVENT_SITUATIONS = ["draft", "published", "passed", "cancelled"] as const;
export type AuctionEventSituation = (typeof AUCTION_EVENT_SITUATIONS)[number];
export const AUCTION_EVENT_WINDOWS = ["next_30"] as const;
export type AuctionEventWindow = (typeof AUCTION_EVENT_WINDOWS)[number];

export type AuctionLotProcessSnapshot = {
  readonly custodySeq?: number;
  readonly conduct?: string | null;
  readonly yardId: string | null;
  readonly profileId: string;
  readonly plate: string | null;
  readonly vehicleLabel: string | null;
  readonly vehicleTypeName: string | null;
  readonly enteredAt: Date | null;
  readonly restrictionAlerts: readonly { type: LegalRestrictionType; label: string }[];
  // B-LEG-M06-04 — estado do veículo no leilão (arrematado/retirado) e congelamento das diárias, derivados da
  // FSM do processo. `status` é o status FSM do ImpoundProcess (LOTTED/AUCTIONED/AUCTION_CLOSED/…); `frozenAt`
  // é o instante em que as diárias pararam de correr (arremate). Undefined no caminho em memória que não
  // preenche — o DTO emite null.
  readonly status?: string | null;
  readonly frozenAt?: Date | null;
};

export type AuctionLotListResult = {
  readonly items: Array<{ readonly lot: AuctionLotRecord; readonly process: AuctionLotProcessSnapshot | null; readonly process_restricted: boolean }>;
  readonly total: number;
};

export type AuctionEventSummary = {
  readonly today: string;
  readonly active: number;
  readonly cancelled: number;
  readonly draft: number;
  readonly published: number;
  readonly passed: number;
  readonly next_30: number;
  readonly next_7: number;
  readonly no_classification: number;
  readonly lots_upcoming: number;
  readonly last_upcoming_month: number;
  readonly created_last_30: number;
  readonly published_last_7: number;
  readonly by_month: { month: string; events: number; lots: number }[];
  readonly by_classification: { classification: AuctionClassification | null; events: number }[];
  readonly branches: { id: string | null; name: string | null; events: number }[];
  readonly calendar: { month: string; days: { date: string; auctions: number; edicts: number }[] };
  readonly next_event: {
    id: string; name: string; auction_on: string; edict_on: string | null; published_at: string | null;
    status: AuctionEventRecord["status"]; classification: AuctionClassification | null;
    lot_count: number; restriction_alert_count: number;
  } | null;
};
// Ω5P PR-12 — enums em INGLÊS validados na APP (SEM CHECK de enum no banco). Labels PT-BR ficam no DTO.
// DESERTED   = rodada de leilão SEM arremate (deserta) — o único outcome que PR-12 GRAVA (regra dos 2-strikes I8).
// SOLD       = arrematado (rodada com venda) — DECLARADO p/ o PR-13 USÁ-LO; PR-12 NÃO produz.
// NO_PAYMENT = arrematante inadimplente (volta à custódia, art. 42) — DECLARADO p/ o PR-13; PR-12 NÃO produz.
export const AUCTION_OUTCOMES = ["DESERTED", "SOLD", "NO_PAYMENT"] as const;
export type AuctionOutcome = (typeof AUCTION_OUTCOMES)[number];

// Ω5P PR-13a — classificação do bem no certame (app-validada; SEM CHECK de enum no banco). Labels PT-BR no DTO.
// CONSERVED     = conservado (segue para leilão de venda — 13b). SCRAP = sucata. UNRECOVERABLE = inservível
// (§§16-18). SCRAP/UNRECOVERABLE são os únicos que autorizam a reciclagem direta (I8, sucata irreversível).
export const AUCTION_CLASSIFICATIONS = ["CONSERVED", "SCRAP", "UNRECOVERABLE"] as const;
export type AuctionClassification = (typeof AUCTION_CLASSIFICATIONS)[number];
// Subconjunto que AUTORIZA a reciclagem por inservibilidade (ACTIVE_CUSTODY→DIRECT_RECYCLING).
export const RECYCLABLE_CLASSIFICATIONS: readonly AuctionClassification[] = ["SCRAP", "UNRECOVERABLE"];

// Status da designação do edital. DESIGNATED = certame designado; LOTTED = rodada ATIVA lotada (13b — a AMARRA
// probatória da venda: recordSale só arremata a rodada cujo edital está LOTTED, no máx. 1 por processo); CLOSED =
// certame encerrado.
export const AUCTION_EDICT_STATUSES = ["DESIGNATED", "LOTTED", "CLOSED"] as const;
export type AuctionEdictStatus = (typeof AUCTION_EDICT_STATUSES)[number];

// Ω5P PR-13a — DESIGNAÇÃO de leilão POR RODADA (projeção MUTÁVEL; a PROVA vive na cadeia). appraisal/min_bid =
// avaliação SIGILOSA art. 28 (NÃO povoados/expostos em 13a — só emergem em 13b sob auction:appraise). auctioneerRef/
// notes minimizados (§2.8: sem PII; NUNCA no payload da cadeia). Dinheiro como string (Decimal(12,2)).
export type AuctionEdict = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly eventId?: string;
  readonly roundNumber: number;
  readonly conduct?: string;
  readonly classification?: AuctionClassification;
  readonly appraisalAmount?: string;
  readonly minBidAmount?: string;
  readonly edictReference?: string;
  readonly edictPlatform?: string;
  readonly publishedAt?: Date;
  readonly auctioneerRef?: string;
  readonly pncpUrl?: string;
  readonly businessDays?: number;
  readonly status: AuctionEdictStatus;
  readonly notes?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Uma rodada de leilão registrada (APPEND-ONLY). round_number = ordinal 1-based (chave de idempotência do fecho de
// rodada). notes = texto de domínio (§2.8: sem PII; JAMAIS entra no payload da cadeia). Ω5P PR-13b: a linha SOLD
// carrega o RESULTADO do certame — winnerRef MINIMIZADO (§2.8: rótulo/máscara, NUNCA CPF/nome), soldAmount (valor
// arrematado, string Decimal(12,2), BASE de I7 no PR-14), saleNoteReference (ref da nota de leilão art. 34).
export type AuctionAttempt = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly outcome: AuctionOutcome;
  readonly notes?: string;
  readonly winnerRef?: string;
  readonly soldAmount?: string;
  readonly saleNoteReference?: string;
  // Ω5P PR-13b (MÉDIO-3) — só na linha NO_PAYMENT: a rodada da SOLD SUPERADA pela inadimplência (art. 42). Torna o
  // I7 base determinístico p/ o PR-14 (a SOLD efetiva = a que atinge AUCTION_CLOSED OU a que NÃO é referenciada por
  // nenhum NO_PAYMENT.defaultedSaleRound). A linha SOLD original permanece IMUTÁVEL (I2/append-only).
  readonly defaultedSaleRound?: number;
  // B-LEG-M06-04 — resultado do certame (origem, referência e fotografia da dívida no arremate)
  readonly lotNumber?: string;
  readonly origin?: string; // MANUAL|FILE_IMPORT|LEGACY_IMPORT
  readonly externalRef?: string;
  readonly debtSnapshotAmount?: string; // balance da dívida no instante do arremate (Decimal(12,2) string)
  readonly debtSnapshotAt?: Date;
  readonly auctionedOn?: string;
  readonly recordedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Projeção consultável (GET): as tentativas + o strikeCount DERIVADO (COUNT(DESERTED)) + o status atual do processo
// + o teto (AUCTION_MAX_ATTEMPTS) + os editais designados por rodada. O status permite à UI saber se já reciclou
// (DIRECT_RECYCLING).
export type AuctionView = {
  readonly saleWinner?: { readonly partyId: string; readonly blockedForReader: boolean };
  readonly pickupReplacementBlockedForReader?: boolean;
  readonly attempts: readonly AuctionAttempt[];
  readonly edicts: readonly AuctionEdict[];
  readonly strikeCount: number;
  readonly maxAttempts: number;
  readonly status: ImpoundStatus;
  readonly resalePending: boolean;
  readonly nextRoundNumber?: number;
  // B-GRV-LEILAO-SEGREGACAO — por que QUEM ESTÁ LENDO não pode confirmar o pagamento (só o GET calcula). Não diz quem registrou.
  readonly closeBlockedReason?: "self_confirmation_forbidden" | null;
  readonly samePersonExceptionAvailable?: boolean;
  readonly custodySeq?: number;
  // B-LEG-M12-07 — financeira do veículo financiado (enriquecida no GET; as mutações devolvem id/name null).
  readonly financialInstitutionId?: string;
  readonly financialInstitutionName?: string;
  // B-LEG-M06-05a — só o GET projeta a retirada (G-01); as demais rotas nunca recebem este campo.
  readonly pickupState?: AuctionPickupState;
};

// Estado bruto lido/aplicado pelo repositório (status do processo + tentativas + editais). O serviço deriva o
// strikeCount e sobrepõe o maxAttempts (constante federal) para montar a AuctionView.
export type AuctionStateSnapshot = {
  readonly status: ImpoundStatus;
  readonly attempts: readonly AuctionAttempt[];
  readonly edicts: readonly AuctionEdict[];
  readonly custodySeqHead?: number;
};

export type WithdrawSettledSnapshot = AuctionStateSnapshot & {
  readonly withdrawnLotIds: readonly string[];
};

// Subconjunto do JurisdictionProfile que o gate de elegibilidade lê (scope + os prazos t0-relativos). Injetado por DI
// (Prisma lê jurisdiction_profiles; InMemory injeta por teste). auctionEligibleDay é o prazo do perfil — o PISO
// (>= 60d) é aplicado no auction.eligibility, NUNCA aqui.
export type AuctionProfile = {
  readonly scope: ProfileScope;
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
  readonly auctionEligibleDay: number;
};

// ── Inputs de repositório ─────────────────────────────────────────────────────────────────────────────────────
// markEligibleAtomic: lock do processo (expectedFrom ACTIVE_CUSTODY) + re-verifica sob lock + transição→AUCTION_ELIGIBLE
// (setFrozenAt=false) + STATUS_CHANGE na cadeia — tudo numa operação. O gate (6 pré-condições) já foi resolvido pelo
// serviço via resolveTransition ANTES; aqui re-verifica o expectedFrom + a ausência de liberação em curso (anti-TOCTOU).
export type MarkEligibleInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // ACTIVE_CUSTODY (guarda de corrida sob lock)
  readonly actorId?: string;
  readonly occurredAt: Date;
  readonly readiness?: { readonly candidate: AuctionReadinessCandidate; readonly fromEntryEnabled: boolean };
};

// recordAttemptAtomic: 1 tx — (Ω5P PR-13a) PRÉ-CHECA o auction_edicts da round_number sob o lock (409
// auction_edict_missing se ausente — um strike só conta com certame REAL designado) + INSERT auction_attempts
// (round_number, outcome='DESERTED') + AUCTION_CLOSED na cadeia (payload ganha edictRef mascarado, amarra o strike ao
// edital) + COUNT(DESERTED) sob o lock. IDEMPOTENTE por round_number (partial-unique; pré-check sob lock). NÃO
// transiciona (a reciclagem a sucata é um ATO EXPLÍCITO — reclassifyScrapAtomic).
export type RecordAttemptInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTION_ELIGIBLE
  readonly roundNumber: number;
  readonly notes?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Ω5P PR-13a — REGISTRO do edital da rodada (INSERT auction_edicts + AUCTION_LOTTED na cadeia; appendEvent é PURO —
// NÃO muda o status do processo). IDEMPOTENTE por round_number (partial-unique; pré-check sob lock — 23505 NUNCA no
// catch, que abortaria a tx). Em 13a NÃO aceita appraisal/min_bid (sigilosos art. 28 — 13b sob auction:appraise).
export type RegisterEdictInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly eventId?: string;
  readonly roundNumber: number;
  readonly classification?: AuctionClassification;
  readonly edictReference?: string;
  readonly edictPlatform?: string;
  readonly publishedAt?: Date;
  readonly auctioneerRef?: string;
  readonly pncpUrl?: string;
  readonly businessDays?: number;
  readonly notes?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Resultado do registro do edital: o edital + se foi um registro NOVO (false quando a MESMA round_number já existia —
// idempotência: 2º registro é no-op, sem novo AUCTION_LOTTED na cadeia).
export type RegisterEdictResult = {
  readonly edict: AuctionEdict;
  readonly created: boolean;
};

// Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed (AUCTION_ELIGIBLE→DIRECT_RECYCLING, I8). Re-verifica sob FOR
// UPDATE: expectedFrom + COUNT(DESERTED)>=maxAttempts + cada rodada deserta com auction_edicts (prova de 2 certames
// REAIS). setFrozenAt=true (T_stop §5) + STATUS_CHANGE two_strikes_scrap — tudo na MESMA tx. IRREVERSÍVEL (sucata).
export type ReclassifyScrapInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTION_ELIGIBLE
  readonly maxAttempts: number;
  readonly chargeBasis: ReleaseChargeBasis;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE (ACTIVE_CUSTODY→DIRECT_RECYCLING, §§16-18). Re-verifica sob FOR UPDATE:
// expectedFrom + sem liberação em curso (hasActiveRelease). A classificação (SCRAP/UNRECOVERABLE) e o reason
// (fundamento) já foram validados no serviço (guarda PURA). setFrozenAt=true + STATUS_CHANGE unrecoverable_direct.
export type ReclassifyUnrecoverableInput = {
  readonly legalAct: import("./auction.recycling-term.js").RecyclingAct;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // ACTIVE_CUSTODY
  readonly chargeBasis?: ReleaseChargeBasis; // legado: a base vigente e relida na transacao
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Resultado do fecho de rodada: a tentativa + o strikeCount pós-registro + se foi um registro NOVO (false quando a
// MESMA round_number já existia — idempotência). reclassified é sempre false em PR-12 (a sucata é PR-13); status
// permanece AUCTION_ELIGIBLE. Ambos ficam no shape p/ o PR-13 setá-los.
export type RecordAttemptResult = {
  readonly attempt: AuctionAttempt;
  readonly strikeCount: number;
  readonly reclassified: boolean;
  readonly created: boolean;
  readonly status: ImpoundStatus;
};

// ── Ω5P PR-13b — máquina de VENDA (inputs de repositório) ─────────────────────────────────────────────────────
// Cada método atômico faz FOR UPDATE do processo (expectedFrom) + RE-VERIFICA a guarda PURA sob o lock (anti-TOCTOU,
// espelha reclassifyScrapAtomic) + aplica a transição (applyTransition, set-only) + encadeia o CustodyEvent
// (event-type EXISTENTE) na MESMA tx. Os valores SIGILOSOS (appraisal/min_bid) NUNCA entram na cadeia; só o
// soldAmount (resultado público, base de I7) entra no AUCTION_SOLD como STRING.

// prepareAuctionAtomic: AUCTION_ELIGIBLE→AUCTION_PREP (setFrozenAt=false). Guarda: classification=CONSERVED E
// appraisal_amount>0 (sigilosa art. 28). roundNumber identifica o edital da rodada.
export type PrepareAuctionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTION_ELIGIBLE
  readonly roundNumber: number;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// lotAuctionAtomic: AUCTION_PREP→LOTTED (setFrozenAt=false). Guarda: edital COMPLETO da rodada (ref+published_at+
// business_days>=15) E min_bid_amount>0 (sigiloso art. 28).
export type LotAuctionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTION_PREP
  readonly roundNumber: number;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// recordSaleAtomic: LOTTED→AUCTIONED (setFrozenAt=TRUE — T_stop §5 arrematação). Guarda RE-VERIFICADA sob FOR UPDATE
// A rodada tem de estar LOTADA. Na condução interna valem ainda classificação, edital, reserva, arrematante e nota.
// O repositório lê a condução e o edital sob a trava. GRAVA SOLD e AUCTION_SOLD (§2.8 {event,round,soldAmount
// (string),noteRef(masc),attemptId}). Idempotente por round_number.
// B-LEG-M06-04: seta frozen_at e debt_snapshot no arremate (não no fechamento).
export type RecordSaleInput = {
  readonly winner?: Pick<AuctionSaleWinner, "name" | "documentType" | "documentNumber">;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // LOTTED
  readonly allowExternalSale?: boolean; // Opt-in de servidor, independente do corpo da requisição.
  // B-GRV-LEILAO-SEGREGACAO — presente quando o resultado vem do evento: o lote ativo é relido sob a trava. A venda pela
  // tela do processo não o informa e segue como antes.
  readonly eventId?: string;
  readonly roundNumber: number;
  readonly winnerRef?: string;
  readonly soldAmount?: string; // string Decimal(12,2) canônica; undefined ⇒ trata como abaixo do mínimo
  readonly saleNoteReference?: string;
  // B-LEG-M06-04 — origem, referência e congelamento no arremate
  readonly lotNumber?: string;
  readonly externalRef?: string;
  readonly origin?: string; // MANUAL|FILE_IMPORT|LEGACY_IMPORT; default MANUAL
  readonly auctionOn?: string; // data informada; pode ser completada pelo evento
  readonly acceptAuctionDate?: boolean;
  readonly saleStopAt?: Date; // corte calculado no serviço e revalidado sob a trava
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type RecordSaleWinnerInput = Pick<RecordSaleInput,
  "tenantId" | "processId" | "roundNumber" | "eventId" | "winnerRef" | "soldAmount" | "saleNoteReference"
> & {
  readonly winner: NonNullable<RecordSaleInput["winner"]>;
  readonly actorId: string;
};

// Resultado da venda: a linha SOLD + created (false = idempotência por round_number).
export type RecordSaleResult = {
  readonly attempt: AuctionAttempt;
  readonly created: boolean;
  readonly status: ImpoundStatus;
  readonly frozenAt?: Date | null;
};

// closeAuctionAtomic: AUCTIONED→AUCTION_CLOSED (congela no encerramento). Guarda: pagamento confirmado (consumação ≤3d + nota).
// AUCTION_CLOSED na cadeia (payload {event,round,outcome:"SOLD"}).
export type CloseAuctionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTIONED
  readonly roundNumber: number;
  readonly chargeBasis: ReleaseChargeBasis;
  readonly actorId?: string;
  readonly occurredAt: Date;
  /** Relê, com o processo já preso, se quem pede ainda alcança o pátio do veículo. */
  readonly enforceActorYard?: boolean;
  readonly samePerson?: SamePersonRequest;
};

// defaultAuctionAtomic: AUCTIONED→ACTIVE_CUSTODY (inadimplência art. 42). Descongela o legado congelado (frozen_at vira período — a
// diária volta a contar a partir da volta; a pausa anterior é preservada). REGISTRA NO_PAYMENT (linha append-only nova
// p/ a rodada de reintegração; a linha SOLD original permanece imutável I2) + STATUS_CHANGE default_reintegrated.
export type DefaultAuctionInput = {
  readonly requestKey?: string;
  // Sem sequência enviada, a rodada é a única referência à leitura do cliente.
  readonly readingFromRound?: boolean;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // AUCTIONED
  readonly expectedCustodySeq: number;
  readonly roundNumber: number; // rodada da reintegração (append-only; distinta da rodada SOLD)
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Resultado da inadimplência: a linha NO_PAYMENT + created (idempotência por round_number).
export type DefaultAuctionResult = {
  readonly attempt: AuctionAttempt;
  readonly created: boolean;
  readonly status: ImpoundStatus;
};

// reclaimAtomic: LOTTED→ACTIVE_CUSTODY (reclamado art. 26 §1º, antes da consumação). setFrozenAt=false (nunca
// congelou). Guarda: reason (fundamento) obrigatório. Reabre a liberação (PR-10). STATUS_CHANGE reclaimed_before_sale
// (o reason CODIFICADO na cadeia; o fundamento livre vai ao audit, §2.8).
export type ReclaimAuctionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus; // LOTTED
  readonly expectedCustodySeq: number;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type DesertAfterLotInput = {
  readonly requestKey?: string;
  // Sem sequência enviada, a rodada é a única referência à leitura do cliente.
  readonly readingFromRound?: boolean;
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: ImpoundStatus;
  readonly roundNumber: number;
  readonly expectedCustodySeq: number;
  readonly notes?: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type WithdrawSettledInput = Omit<ReclaimAuctionInput, "expectedCustodySeq">;

export type RelotForResaleInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedFrom: "LOTTED";
  readonly roundNumber: number;
  readonly expectedCustodySeq: number;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// setAppraisalAtomic (auction:appraise, art. 28): UPDATE do edital da rodada com appraisal_amount + min_bid_amount
// (SIGILOSOS — NUNCA na cadeia; sem CustodyEvent). Exige o edital registrado (404 se ausente).
export type SetAppraisalInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly appraisalAmount?: string;
  readonly minBidAmount?: string;
  readonly actorId?: string;
};

// B-LEG-M06-04 — resultado em lote (§2.4): POST /auction-events/:eventId/results
export type BatchResultItem = {
  readonly lotId?: string;
  readonly processId?: string;
  readonly roundNumber: number;
  readonly outcome: "SOLD" | "DESERTED" | "NO_PAYMENT";
  readonly soldAmount?: string;
  readonly winnerRef?: string;
  readonly saleNoteReference?: string;
  readonly lotNumber?: string;
  readonly externalRef?: string;
};

export type RecordResultsInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly eventId: string;
  readonly results: readonly BatchResultItem[];
  readonly clientActionId?: string;
};

export type BatchResultRow = {
  readonly row: number;
  readonly lotId?: string;
  readonly processId?: string;
  readonly attempt?: AuctionAttempt;
  readonly created: boolean;
  readonly code?: string;
  readonly reason?: string;
};

export type RecordResultsResult = {
  readonly rows: readonly BatchResultRow[];
  readonly appliedCount: number;
  readonly failedCount: number;
};

// B-LEG-M06-04 — importação de arquivo CSV (§2.3): POST /auction-events/:eventId/result-import
export type ImportResultsInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly eventId: string;
  readonly fileContent: string; // conteúdo CSV UTF-8
  readonly fileName: string; // nome sem path
  readonly fileSha256: string; // sha256 hex do arquivo
};

export type ImportResultRow = {
  readonly row: number;
  readonly status: AuctionResultImportRowStatus; // PENDING|APPLIED|REPLAYED|REJECTED|INTERRUPTED
  readonly code?: string;
  readonly reason?: string; // PT-BR, sem PII
  readonly attempt_id?: string;
};

export type ImportResultsResult = {
  readonly importId: string;
  readonly fileSha256: string;
  readonly rowCount: number;
  readonly appliedCount: number;
  readonly replayedCount: number;
  readonly rejectedCount: number;
  readonly status: AuctionResultImportStatus;
  readonly rows: readonly ImportResultRow[];
  readonly created: boolean;
};

// B-LEG-M06-04 — retirada do lote (§2.5): POST /auction-events/:eventId/lots/:lotId/withdraw
export type WithdrawLotInput = {
  readonly tenantId: string;
  readonly actorId?: string;
  readonly eventId: string;
  readonly lotId: string;
  readonly reason: string;
  readonly custodySeq?: number;
};

export type WithdrawLotResult = {
  readonly lot: AuctionLotRecord;
  readonly processStatus?: ImpoundStatus;
};

// B-LEG-M06-04 — registro de import (R2-1886 G2; contagens derivadas dos recibos)
export type AuctionResultImportStatus = "PROCESSING" | "COMPLETE" | "PARTIAL" | "INTERRUPTED";
export type AuctionResultImportRowStatus = "PENDING" | "APPLIED" | "REPLAYED" | "REJECTED" | "INTERRUPTED";

export type AuctionResultImportRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly eventId: string;
  readonly fileSha256: string;
  readonly fileName: string;
  readonly rowCount: number;
  readonly appliedCount: number;
  readonly replayedCount: number;
  readonly rejectedCount: number;
  readonly status: AuctionResultImportStatus;
  readonly createdBy?: string;
  readonly createdAt: Date;
  readonly updatedAt?: Date;
};

export type AuctionResultImportHistoryItem = Pick<AuctionResultImportRecord,
  "id" | "rowCount" | "appliedCount" | "replayedCount" | "rejectedCount" | "status" | "createdAt">;

// Recibo por linha (espelha auction_result_import_rows; §2.8 sem PII)
export type AuctionResultImportRowRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly importId: string;
  readonly rowNumber: number;
  readonly outcome?: string;
  readonly externalRef?: string;
  readonly processId?: string;
  readonly attemptId?: string;
  readonly status: AuctionResultImportRowStatus;
  readonly errorCode?: string;
  readonly errorReason?: string;
  readonly createdAt: Date;
  readonly completedAt?: Date;
};

// B-LEILAO-ENVIO-E-RETORNO (V2) — diferença pendente entre o resultado gravado e o reenviado. Quem propôs não decide
// (409 self_confirmation_forbidden), salvo o gestor do grupo com motivo (E2.5, same_person_reason). O conjunto é
// decidido num ato só, com os processos travados em ordem de identificador: falhou uma, nenhuma muda (CA-E08).
export type AuctionResultDifferenceStatus = "PENDING" | "CONFIRMED" | "REJECTED";

export type AuctionResultDifferenceRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly eventId: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly importId?: string;
  readonly importRowNumber?: number;
  readonly savedOutcome: AuctionOutcome;
  readonly savedSoldAmount?: string;
  readonly savedWinnerRef?: string;
  readonly savedSaleNoteReference?: string;
  readonly proposedOutcome: AuctionOutcome;
  readonly proposedSoldAmount?: string;
  readonly proposedWinnerRef?: string;
  readonly proposedSaleNoteReference?: string;
  readonly changedFields: readonly string[];
  readonly status: AuctionResultDifferenceStatus;
  readonly proposedBy?: string;
  readonly proposedAt: Date;
  readonly decidedBy?: string;
  readonly decidedAt?: Date;
  readonly decisionReason?: string;
  readonly samePersonReason?: string;
};

export type AuctionResultDifferenceProposal = {
  readonly tenantId: string;
  readonly eventId: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly importId?: string;
  readonly importRowNumber?: number;
  readonly saved: { readonly outcome: AuctionOutcome; readonly soldAmount?: string; readonly winnerRef?: string; readonly saleNoteReference?: string };
  readonly proposed: { readonly outcome: AuctionOutcome; readonly soldAmount?: string; readonly winnerRef?: string; readonly saleNoteReference?: string };
  readonly changedFields: readonly string[];
  readonly proposedBy?: string;
  readonly proposedAt: Date;
};

export type AuctionResultDifferenceDecision = {
  readonly decision: "confirm" | "reject";
  readonly reason: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
  readonly samePersonReason?: string;
};

export interface AuctionResultDifferenceRepository {
  // Uma pendente por processo+rodada: havendo, devolve a existente sem duplicar.
  createPending(proposal: AuctionResultDifferenceProposal): Promise<AuctionResultDifferenceRecord>;
  listPendingByEvent(tenantId: string, eventId: string): Promise<readonly AuctionResultDifferenceRecord[]>;
  listByIds(tenantId: string, ids: readonly string[]): Promise<readonly AuctionResultDifferenceRecord[]>;
  hasPendingForProcess(tenantId: string, processId: string): Promise<boolean>;
  // Decide o conjunto num ato só (transação única, processos travados em ordem de identificador) e aplica a correção.
  decideAllTx(ordered: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision): Promise<void>;
}

export class AuctionError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    // Só nomes de campo (nunca o conteúdo): o que mudou num resultado reenviado.
    readonly changed?: readonly string[],
  ) {
    super(message);
    this.name = "AuctionError";
  }
}

export type AuctionLotRejection = {
  readonly process_id: string;
  readonly reasons: readonly string[];
};

export class AuctionLotsNotEligibleError extends AuctionError {
  constructor(
    readonly items: readonly AuctionLotRejection[],
    statusCode = 422,
    code = "AUCTION_INVALID",
    reason = "process_not_eligible",
    message = "One or more processes are not eligible for lotting.",
  ) {
    super(statusCode, code, reason, message);
  }
}

// ── B-LEG-M06-05a — retirada física pelo arrematante (autorização imutável + ato de saída) ──
// Versão do termo fotografada nos dois atos. O impresso (F2) lê esta versão; nunca muda depois de gravada.
export const AUCTION_PICKUP_TERM_TEMPLATE_VERSION = "auction-pickup-v1";
export const AUCTION_PICKUP_TRANSPORT_MODALITIES = ["DRIVEN", "TOWED", "CARRIER"] as const;
export type AuctionPickupTransportModality = (typeof AUCTION_PICKUP_TRANSPORT_MODALITIES)[number];
// Transporte allowlisted (§3.1): modalidade, placa e nome do transportador. Nada de arquivo, base64 ou caminho.
export type AuctionPickupTransport = {
  readonly modality: AuctionPickupTransportModality | null;
  readonly plate: string | null;
  readonly carrierName: string | null;
};
// Corpo normalizado da autorização (e da correção). Hora, autor e organização vêm do servidor/sessão.
export type AuctionPickupAuthorizationFields = {
  readonly winnerPartyId: string;
  readonly collectorPartyId: string;
  readonly collectorRelationship: string | null;
  readonly authorizationDocumentReference: string | null;
  readonly transport: AuctionPickupTransport;
  readonly observation: string | null;
};
export type AuctionPickupRestrictionAlert = { readonly type: string; readonly label: string; readonly ref: string };
export type AuctionPickupAuthorizationRecord = AuctionPickupAuthorizationFields & {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly soldRound: number;
  readonly winnerRoleId: string;
  readonly collectorRoleId: string;
  readonly partySnapshot: unknown;
  readonly restrictionAlerts: readonly AuctionPickupRestrictionAlert[];
  readonly supersedesId: string | null;
  readonly authorizedAt: Date;
  readonly authorizedBy: string;
  readonly termTemplateVersion: string;
};
export type AuctionPickupRevocationRecord = {
  readonly id: string;
  readonly revokedAuthorizationId: string;
  readonly replacementAuthorizationId: string;
  readonly reason: string;
  readonly revokedBy: string;
  readonly revokedAt: Date;
};
export type AuctionPickupRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly authorizationId: string;
  readonly processExitId: string;
  readonly pickedUpByPartyId: string;
  readonly pickedUpAt: Date;
  readonly recordedBy: string;
  readonly termTemplateVersion: string;
};
// Escopo efetivo do ator já resolvido pelo serviço (memória) ou pelo leitor transacional (Prisma).
export type AuctionPickupActorScope = import("../core-saas/access-scope/user-access-scope.js").EffectiveUserAccessScope;
export type AuthorizeAuctionPickupInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly fields: AuctionPickupAuthorizationFields;
  readonly occurredAt: Date;
  readonly samePerson?: SamePersonRequest;
  readonly scope?: AuctionPickupActorScope;
};
export type AuthorizeAuctionPickupResult = { readonly authorization: AuctionPickupAuthorizationRecord; readonly created: boolean };
export type RecordAuctionPickupInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly occurredAt: Date;
  readonly samePerson?: SamePersonRequest;
  readonly scope?: AuctionPickupActorScope;
};
export type RecordAuctionPickupResult = { readonly pickup: AuctionPickupRecord; readonly created: boolean };
export type ReplacePickupAuthorizationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly authorizationId: string;
  readonly actorId: string;
  readonly reason: string;
  readonly fields: AuctionPickupAuthorizationFields;
  readonly occurredAt: Date;
  readonly samePerson?: SamePersonRequest;
  readonly scope?: AuctionPickupActorScope;
};
export type PickupReplacementResult = {
  readonly authorization: AuctionPickupAuthorizationRecord;
  readonly revocation: AuctionPickupRevocationRecord;
  readonly created: boolean;
};
// Projeção só do GET (G-01): a versão vigente e a saída, nunca o histórico inteiro nem a PII integral.
export type AuctionPickupState = {
  readonly authorization?: AuctionPickupAuthorizationRecord;
  readonly versionCount: number;
  readonly pickup?: AuctionPickupRecord;
};

export type AuctionSaleWinnerInput = {
  tenantId: string; saleId: string; name: string; documentType: string;
  documentNumber: string; recordedBy: string;
};
export type AuctionSaleWinner = AuctionSaleWinnerInput & { createdAt: Date };
