// Ω5P PR-15a — Leilão administrativo (console do operador). Consome o módulo backend `auction` (PR-12/13a/13b)
// via /impound-processes/:id/auction/* e as transições da FSM de leilão. A UI NÃO reimplementa regra: a FSM de
// leilão, o gate I8 (2 strikes edict-backed), o sigilo art. 28 (avaliação SIGILOSA) e a hash-chain vivem no
// backend — a UI molda por can(...), exibe os gates como ESPELHO (hint) e delega ao 403/409. Neutralidade
// white-label: "leilão / edital / lote / arrematante / reciclagem / sucata / proprietário / autoridade
// solicitante", NUNCA "polícia" nem termo técnico ("tenant").
//
// §2.8/allowlist: tenant_id NUNCA é renderizado (resolvido pelo ator autenticado). appraisalAmount/minBidAmount
// são SIGILOSOS (art. 28) — só emergem no DTO de quem tem auction:appraise (o backend os OMITE aos demais); a UI
// NUNCA fabrica/infere um valor. winnerRef/auctioneerRef já vêm MASCARADOS do backend (renderiza a máscara, jamais
// CPF/nome cru); recordedBy é UUID de ator interno → SUPRIMIDO na UI (nunca renderizado).

import type { ImpoundStatus } from "../processes/processes.types";

// Enums em inglês (código/claims); rótulo PT-BR vem do backend em *Label (a UI reusa, não recria).
export type AuctionOutcome = "DESERTED" | "SOLD" | "NO_PAYMENT";
export type AuctionClassification = "CONSERVED" | "SCRAP" | "UNRECOVERABLE";
export type AuctionEdictStatus = "DESIGNATED" | "LOTTED" | "CLOSED";

// EdictDto — espelha src/modules/auction/auction.dto.ts toAuctionEdictDto (NÃO inventar campo). appraisalAmount/
// minBidAmount SÓ existem no payload quando o ator tem auction:appraise (SIGILO art. 28); a flag canSeeAppraisal
// registra se o DTO os carregou. auctioneerRef já vem MASCARADO (…sufixo) do backend.
export type AuctionEdictDto = {
  readonly conduct?: string | null;
  readonly id: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly classification: AuctionClassification | null;
  readonly classificationLabel: string | null;
  readonly edictReference: string | null;
  readonly edictPlatform: string | null;
  readonly publishedAt: string | null;
  readonly auctioneerRef: string | null; // já mascarado pelo backend (§2.8)
  readonly pncpUrl: string | null;
  readonly businessDays: number | null;
  // SIGILO art. 28 — só presentes quando o DTO os trouxe (ator com auction:appraise). null = registrado ainda não.
  readonly canSeeAppraisal: boolean; // o DTO carregou as chaves de avaliação (ator tem a permissão)
  readonly appraisalAmount: string | null;
  readonly minBidAmount: string | null;
  readonly status: AuctionEdictStatus;
  readonly statusLabel: string;
  readonly notes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

// AttemptDto — espelha toAuctionAttemptDto. winnerRef MASCARADO; soldAmount é o valor PÚBLICO arrematado (base de
// I7); recordedBy é UUID interno → a UI NUNCA o renderiza (suprimido).
export type AuctionAttemptDto = {
  readonly id: string;
  readonly processId: string;
  readonly roundNumber: number;
  readonly outcome: AuctionOutcome;
  readonly outcomeLabel: string;
  readonly notes: string | null;
  readonly winnerRef: string | null; // já mascarado pelo backend (§2.8)
  readonly soldAmount: string | null;
  readonly saleOrigin?: string | null;
  readonly saleNoteReference: string | null;
  readonly defaultedSaleRound: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

// GET /impound-processes/:id/auction → { data:{strikeCount,maxAttempts,status,strikesRemaining}, attempts[], edicts[] }.
export type AuctionView = {
  readonly internalConductEnabled?: boolean;
  readonly saleWinner?: { readonly partyId?: string; readonly blockedForReader: boolean } | null;
  readonly strikeCount: number;
  readonly maxAttempts: number;
  readonly strikesRemaining: number;
  readonly status: ImpoundStatus;
  readonly resalePending: boolean;
  readonly nextRoundNumber?: number;
  readonly nextEdictRoundNumber?: number;
  readonly custodySeq: number;
  // Por que quem está lendo não pode confirmar o pagamento (hoje, só por ter registrado o arremate). null = pode.
  readonly closeBlockedReason: string | null;
  // A reciclagem direta só aparece com `true`; ausente é desligada.
  readonly directRecyclingEnabled?: boolean;
  // Só o gestor do grupo que registrou o arremate pode agir sozinho, e com motivo. O servidor decide.
  readonly samePersonExceptionAvailable?: boolean;
  readonly pickupReplacementBlockedForReader?: boolean;
  readonly attempts: readonly AuctionAttemptDto[];
  readonly edicts: readonly AuctionEdictDto[];
  readonly pickupAuthorization?: AuctionPickupAuthorization | null;
  readonly pickup?: AuctionPickup | null;
};

// ── B-LEG-M06-05 (F2) — retirada pelo arrematante. Espelha toAuctionPickupProjectionDto: a placa do transporte já vem
// mascarada, e o documento e a transportadora vêm só como "há/não há". Nomes não vêm aqui (ficam nas pessoas do processo).
export type AuctionPickupModality = "DRIVEN" | "TOWED" | "CARRIER";

export type AuctionPickupAuthorization = {
  readonly id: string;
  readonly soldRound: number;
  readonly version: number;
  readonly collectorIsWinner: boolean;
  readonly collectorRelationship: string | null;
  readonly hasAuthorizationDocument: boolean;
  readonly transport: { readonly modality: AuctionPickupModality | null; readonly plate: string | null; readonly hasCarrier: boolean };
  readonly restrictionLabels: readonly string[];
  readonly authorizedAt: string;
};

export type AuctionPickup = { readonly id: string; readonly authorizationId: string; readonly pickedUpAt: string };

export type AuctionPickupAuthorizationInput = {
  readonly winnerPartyId: string;
  readonly collectorPartyId: string;
  readonly collectorRelationship?: string;
  readonly authorizationDocumentReference?: string;
  readonly transportModality?: AuctionPickupModality;
  readonly transportPlate?: string;
  readonly transportCarrierName?: string;
  readonly observation?: string;
  readonly samePersonReason?: string;
};

export type AuctionPickupReplacementInput = AuctionPickupAuthorizationInput & { readonly reason: string };

// ── Inputs das ações (corpo REST em snake_case — contrato do auction.service.ts) ──────────────────────────────
// Registro do edital da rodada (impound:transition). edictReference OBRIGATÓRIA (piso de designação REAL).
export type EdictInput = {
  readonly roundNumber: number;
  readonly classification: AuctionClassification;
  readonly edictReference: string;
  readonly edictPlatform?: string;
  readonly publishedAt?: string;
  readonly auctioneerRef?: string;
  readonly pncpUrl?: string;
  readonly businessDays?: number;
  readonly notes?: string;
};

// Rodada deserta (strike, impound:transition). Exige edital registrado p/ a rodada (auction_edict_missing 409).
export type DesertedAttemptInput = {
  readonly roundNumber: number;
  readonly notes?: string;
};

export type DesertedAfterLotInput = DesertedAttemptInput & {
  readonly custodySeq: number;
};

// Avaliação SIGILOSA (auction:appraise, art. 28) — appraisal_amount + min_bid_amount na designação da rodada.
export type AppraisalInput = {
  readonly roundNumber: number;
  readonly appraisalAmount?: string;
  readonly minBidAmount?: string;
};

// Reciclagem por inservibilidade (impound:transition, §§16-18) — SCRAP|UNRECOVERABLE + reason (fundamento) req.
export type UnrecoverableInput = {
  readonly legalBasis: "OVER_ONE_YEAR" | "UNRECOVERABLE";
  readonly authorityReference?: string;
  readonly classification: Extract<AuctionClassification, "SCRAP" | "UNRECOVERABLE">;
  readonly reason: string;
};

// Arremate (impound:transition) — winner + sold_amount + sale_note_reference (art. 34).
export type SaleInput = {
  readonly roundNumber: number;
  readonly winnerRef?: string;
  readonly soldAmount?: string;
  readonly saleNoteReference?: string;
};

export type AuctionApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// ── Gate de sucata (ESPELHO client-side de evaluateScrapEdictGate + isEdictComplete) ─────────────────────────
// As 3 pré-condições DERIVÁVEIS de attempts+edicts (2 strikes DESERTED sequenciais 1..maxAttempts + edital presente
// por rodada + edital completo ref/published_at/business_days>=15). A cadeia I2 (chainBroken) NÃO é derivável aqui
// (o painel de leilão não busca a verificação) — é RE-VERIFICADA no servidor (a UI a expõe como nota, não bloqueia).
export type ScrapGatePrecondition = {
  readonly key: "strikes_insufficient" | "edict_missing" | "edict_incomplete";
  readonly label: string;
  readonly detail: string;
  readonly satisfied: boolean;
};

// ── B-LEG-M06-01 (01c) — Leilão administrativo como OBJETO (tela /patios/leiloes, 3 aparências) ───────────────
// Espelha os DTOs do servidor 01c-0 (src/modules/auction: toAuctionEventDto, toAuctionEventChangeDto,
// toAuctionLotWithProcessDto, AuctionEventSummary) e o funil (impound: AuctionFunnelResult). A UI NÃO reimplementa
// regra: todo número vem do resumo/funil do servidor; a tela só molda, filtra (no servidor) e mostra "—" sem dado.

// Situação do leilão NA TELA (texto + cor): o servidor conhece DRAFT/PUBLISHED/CANCELLED; "Data já passou" é
// derivada na tela (PUBLISHED com data do leilão antes de hoje, fuso de São Paulo).
export type AuctionEventStatus = "DRAFT" | "PUBLISHED" | "CANCELLED";
export type AuctionEventSituation = "draft" | "published" | "passed" | "cancelled";
export type AuctionEventWindow = "next_30";
// Filtro de classificação da lista: uma das 3 classes ou "none" (sem classificação).
export type AuctionEventClassificationFilter = AuctionClassification | "none";

// Linha da lista (GET /auction-events → items[]). classificationPending = classe antiga sem correspondência aprovada.
export type AuctionEventListItem = {
  readonly hasSentOutside?: boolean;
  readonly id: string;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly name: string;
  readonly auctionOn: string; // yyyy-mm-dd
  readonly edictOn: string | null; // yyyy-mm-dd
  readonly classification: AuctionClassification | null;
  readonly classificationLabel: string | null;
  readonly legacyClassificationLabel: string | null;
  readonly classificationPending: boolean;
  readonly status: AuctionEventStatus;
  readonly version: number;
  readonly publishedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancelledReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lotCount: number | null;
};

// Uma alteração da trilha do leilão (GET /auction-events/:id → changes[]). actorId é id interno → NUNCA renderizado.
export type AuctionEventChange = {
  readonly id: string;
  readonly version: number;
  readonly reason: string | null;
  readonly createdAt: string;
};

// Detalhe do leilão (lista + histórico de alterações).
export type AuctionEventDetail = AuctionEventListItem & {
  readonly changes: readonly AuctionEventChange[];
};

// Linha do lote do leilão (GET /auction-events/:id/lots → items[]). process ausente/restrito → sem placa (recorte).
export type AuctionLotRow = {
  readonly custodySeq?: number | null;
  readonly conduct?: string | null;
  readonly id: string;
  readonly processId: string;
  readonly classification: AuctionClassification | null;
  readonly classificationLabel: string | null;
  readonly status: string;
  readonly processRestricted: boolean;
  readonly plate: string | null;
  readonly vehicleLabel: string | null;
  readonly vehicleTypeName: string | null;
  readonly enteredAt: string | null;
  readonly restrictionAlerts: readonly string[];
  // B-LEI-RETIRADA-QUITADO — retirado do lote (null = ativo).
  readonly withdrawnAt: string | null;
  readonly withdrawReason: string | null;
  readonly closeReason?: string | null;
  readonly closedAt?: string | null;
};

// Um resultado registrado pela tela do leilão (POST /auction-events/:eventId/results).
export type EventLotResultInput = {
  readonly custodySeq?: number | null;
  readonly lotId: string;
  readonly roundNumber?: number;
  readonly outcome: AuctionOutcome;
  readonly winnerRef?: string;
  readonly soldAmount?: string;
  readonly saleNoteReference?: string;
  readonly clientActionId: string;
};

// Resumo do servidor (GET /auction-events/summary). Espelha AuctionEventSummary; null em qualquer número = "—".
export type AuctionEventSummary = {
  readonly today: string;
  readonly active: number | null;
  readonly cancelled: number | null;
  readonly draft: number | null;
  readonly published: number | null;
  readonly passed: number | null;
  readonly next30: number | null;
  readonly next7: number | null;
  readonly noClassification: number | null;
  readonly lotsUpcoming: number | null;
  readonly createdLast30: number | null;
  readonly publishedLast7: number | null;
  readonly byMonth: readonly { readonly month: string; readonly events: number; readonly lots: number }[];
  readonly byClassification: readonly { readonly classification: AuctionClassification | null; readonly events: number }[];
  readonly branches: readonly { readonly id: string | null; readonly name: string | null; readonly events: number }[];
  readonly calendar: { readonly month: string; readonly days: readonly { readonly date: string; readonly auctions: number; readonly edicts: number }[] };
  readonly nextEvent:
    | {
        readonly id: string;
        readonly name: string;
        readonly auctionOn: string;
        readonly edictOn: string | null;
        readonly publishedAt: string | null;
        readonly status: AuctionEventStatus;
        readonly classification: AuctionClassification | null;
        readonly lotCount: number | null;
        readonly restrictionAlertCount: number | null;
      }
    | null;
};

// Funil dos veículos (GET /impound-processes/auction-funnel). stages na ordem do rito; count null = "—".
export type AuctionFunnelSummary = {
  readonly stages: readonly { readonly status: ImpoundStatus; readonly count: number | null }[];
  readonly total: number | null;
  readonly eligibleWithoutLot: {
    readonly total: number | null;
    readonly byVehicleType: readonly { readonly vehicleTypeId: string | null; readonly name: string | null; readonly count: number }[];
  };
};

// Linha da aba "Veículos no funil" (GET /impound-processes?queue=auction). activeAuctionEvent vem do DTO do impound.
export type AuctionFunnelProcessRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly vehicleLabel: string;
  readonly vehicleTypeName: string | null;
  readonly status: ImpoundStatus;
  readonly statusLabel: string;
  readonly auctionEventName: string | null;
  readonly enteredAt: string | null;
  readonly daysInYard: number | null;
  readonly originAuthority: string;
};

// B-FECHA-PATIO-QR-LEILAO (06L) — a linha da aba "Liberados por leilão" (processos AUCTION_CLOSED). Sem proprietário
// (dado pessoal fica no dossiê) e sem "saída": `releasedAt` só existe depois da entrega ao arrematante (M06-05).
export type AuctionReleasedRow = {
  readonly id: string;
  readonly plate: string | null;
  readonly sealNumber: string | null;
  readonly vehicleLabel: string;
  readonly auctionEventName: string | null;
  readonly enteredAt: string | null;
  readonly daysInYard: number | null;
  readonly originAuthority: string;
  readonly statusLabel: string;
  readonly sectorUop: string | null;
};

// Filtros da lista (viram querystring do GET /auction-events). page/limit do paginador.
export type AuctionEventFilters = {
  readonly situation?: AuctionEventSituation;
  readonly window?: AuctionEventWindow;
  readonly classification?: AuctionEventClassificationFilter;
  readonly branchId?: string;
  readonly auctionOnFrom?: string;
  readonly auctionOnTo?: string;
  readonly onDate?: string;
  readonly search?: string;
  readonly sort?: string;
  readonly order?: "asc" | "desc";
  readonly includeCancelled?: boolean;
  readonly page?: number;
  readonly limit?: number;
};

// Corpos das ações (snake_case montado no service). client_action_id dá idempotência à criação.
export type CreateAuctionEventInput = {
  readonly name: string;
  readonly auctionOn: string;
  readonly edictOn?: string | null;
  readonly classification?: AuctionClassification | null;
  readonly branchId?: string | null;
  readonly clientActionId: string;
};

export type UpdateAuctionEventInput = {
  readonly expectedVersion: number;
  readonly name?: string;
  readonly auctionOn?: string;
  readonly edictOn?: string | null;
  readonly classification?: AuctionClassification | null;
  readonly branchId?: string | null;
  readonly reason?: string;
};

export type CancelAuctionEventInput = {
  readonly expectedVersion: number;
  readonly reason: string;
};

export type PublishAuctionEventInput = {
  readonly expectedVersion: number;
  readonly edictOn?: string | null;
};

// Estágio do painel (PURO) — orquestra a UI por process.status (espelha resolveReleaseStage).
export type AuctionStage =
  | "custody" // ACTIVE_CUSTODY: marcar elegível + reciclar por inservibilidade
  | "eligible" // AUCTION_ELIGIBLE: edital + avaliação + rodada deserta + gate de sucata + preparar
  | "prep" // AUCTION_PREP: lotear
  | "lotted" // LOTTED: registrar arremate + reclamar
  | "auctioned" // AUCTIONED: consumar + inadimplência
  | "closed" // AUCTION_CLOSED: encerrado (liquidação na seção abaixo — 15b)
  | "recycling" // DIRECT_RECYCLING: terminal (sucata — baixa no Renavam)
  | "unavailable"; // demais estados (não há ato de leilão disponível)

// Janela "Incluir veículos" (GET /auction-events/:id/eligible). `balance` só vem para quem pode ver o valor.
export type EligibleVehicle = {
  readonly processId: string;
  readonly label: string | null;
  readonly plate: string | null;
  readonly enteredAt: string | null;
  readonly daysInYard: number;
  readonly alerts: readonly { readonly type: string; readonly label: string }[];
  readonly eligible: boolean;
  readonly reasons: readonly string[];
  readonly balance: string | null;
};

export type EligibleVehicles = {
  readonly eligible: readonly EligibleVehicle[];
  readonly pending: readonly EligibleVehicle[];
  /** Processos já no lote deste leilão e os retirados dele: aparecem com o nome, sem seleção. */
  readonly inEvent: readonly string[];
  readonly withdrawn: readonly string[];
};

export type AddLotsSummary = { readonly created: number; readonly skipped: number };
