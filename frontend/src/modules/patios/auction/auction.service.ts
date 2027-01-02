import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest, type ApiErrorAuctionRejection } from "../../../services/api/client";
import {
  adaptAuctionEventDetail,
  adaptAuctionEventList,
  adaptAuctionEventSummary,
  adaptAuctionFunnel,
  adaptAuctionFunnelProcessList,
  adaptAuctionReleasedList,
  adaptAuctionLotList,
  adaptAuctionView,
  adaptEligibleList,
  auctionActionErrorMessage,
} from "./auction.adapter";
import type {
  AddLotsSummary,
  AppraisalInput,
  AuctionApiContext,
  AuctionClassification,
  AuctionEventDetail,
  AuctionEventFilters,
  AuctionEventListItem,
  AuctionEventSummary,
  AuctionFunnelProcessRow,
  AuctionReleasedRow,
  AuctionFunnelSummary,
  AuctionLotRow,
  EventLotResultInput,
  AuctionPickupAuthorizationInput,
  AuctionPickupReplacementInput,
  AuctionView,
  CancelAuctionEventInput,
  CreateAuctionEventInput,
  DesertedAfterLotInput,
  DesertedAttemptInput,
  EdictInput,
  EligibleVehicle,
  EligibleVehicles,
  PublishAuctionEventInput,
  SaleInput,
  UnrecoverableInput,
  UpdateAuctionEventInput,
} from "./auction.types";

// Ω5P PR-15a — cliente do Leilão administrativo. TODAS as chamadas passam pelo cliente HTTP COMPARTILHADO
// (`apiRequest`: base URL, Bearer, headers de mock, refresh-retry de 401 + limpeza de sessão) — MESMO caminho de
// transição/liberação/quitação. A UI NÃO reimplementa regra: a FSM de leilão, o gate I8, o sigilo art. 28 e a
// hash-chain vivem no backend. Os corpos vão em snake_case (contrato do auction.service.ts do backend).

// Erro tipado da ação de leilão — carrega o `reason` do corpo do backend (o cliente HTTP guarda `reason` no
// ApiError; aqui o embrulhamos numa mensagem PT-BR white-label, MESMO padrão de ReleaseActionError/TransitionError).
export class AuctionActionError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    readonly auctionRejections: readonly ApiErrorAuctionRejection[] = [],
    safeMessage?: string,
  ) {
    super(safeMessage ?? auctionActionErrorMessage(reason, status));
    this.name = "AuctionActionError";
  }
}

function auctionPath(processId: string, suffix = ""): string {
  return `/impound-processes/${encodeURIComponent(processId)}/auction${suffix}`;
}

// Traduz o ApiError do cliente HTTP no erro tipado da fatia (preserva o reason discriminador do backend).
function rethrow(error: unknown): never {
  if (error instanceof ApiError) throw new AuctionActionError(error.status, error.reason ?? null, error.auctionRejections);
  throw error;
}

export async function listWritableAuctionBranches(context: AuctionApiContext, signal: AbortSignal) {
  const result = await apiRequest<{ items: { id: string; name: string }[] }>("/auction-events/writable-branches", { ...context, signal });
  return result.items.map((item) => ({ ...item, events: 0 }));
}

export function missingAuctionTermMessage(message: string): string {
  const fields: Readonly<Record<string, string>> = {
    legalName: "razão social em cadastro da organização",
    matrixDocument: "documento da matriz em cadastro da organização",
    auctioneerName: "nome do leiloeiro e sua vinculação ao edital em Leiloeiros",
    "yard.state": "UF do endereço em Pátios",
    timeZone: "fuso horário em Pátios",
  };
  const missing = Object.entries(fields).filter(([key]) => message.split(/[:,.\s]+/).includes(key) || (key === "yard.state" && message.includes("yard.state"))).map(([, label]) => label);
  return missing.length ? `Preencha: ${missing.join("; ")}. Depois confirme a retirada novamente.` : auctionActionErrorMessage("term_snapshot_incomplete", 409);
}

async function auctionActionRequest<T>(path: string, options: Parameters<typeof apiRequest>[1]): Promise<T> {
  let detail: string | undefined;
  try {
    return await apiRequest<T>(path, { ...options, onErrorResponse: async (response) => {
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !("error" in payload)) return;
      const error = payload.error;
      if (!error || typeof error !== "object" || !("reason" in error)) return;
      if (error.reason === "term_snapshot_incomplete" && "message" in error && typeof error.message === "string") detail = missingAuctionTermMessage(error.message);
      if (error.reason === "auction_date_not_eligible" && "items" in error && Array.isArray(error.items)) {
        const plates = error.items.flatMap((item: unknown) => item && typeof item === "object" && "plate" in item && typeof item.plate === "string" && /^[A-Z0-9-]{5,10}$/.test(item.plate) ? [item.plate] : []);
        if (plates.length) detail = `A data não atende ao prazo legal: ${plates.join(", ")}. Corrija a data do leilão.`;
      }
    } });
  } catch (error) {
    if (error instanceof ApiError) throw new AuctionActionError(error.status, error.reason ?? null, error.auctionRejections, detail);
    throw error;
  }
}

// GET /impound-processes/:id/auction (impound:read). 404 process_not_found → null (EmptyState honesto). D-007:
// modo mock → null (nunca fabrica um leilão).
export async function getAuction(context: AuctionApiContext, processId: string): Promise<AuctionView | null> {
  if (isMockMode() || !processId) return null;
  try {
    const response = await apiRequest<unknown>(auctionPath(processId), context);
    return adaptAuctionView(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// POST .../auction/eligibility (impound:transition) — ACTIVE_CUSTODY→AUCTION_ELIGIBLE. 6 reasons 409 → PT-BR.
export async function markEligible(context: AuctionApiContext, processId: string): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/eligibility"), { ...context, method: "POST", body: {} });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/edicts (impound:transition) — registro do edital da rodada (idempotente por round_number).
export async function registerEdict(context: AuctionApiContext, processId: string, input: EdictInput): Promise<void> {
  try {
    const body: Record<string, unknown> = {
      round_number: input.roundNumber,
      edict_reference: input.edictReference.trim(),
    };
    body.classification = input.classification;
    if (input.edictPlatform?.trim()) body.edict_platform = input.edictPlatform.trim();
    if (input.publishedAt?.trim()) body.published_at = input.publishedAt.trim();
    if (input.auctioneerRef?.trim()) body.auctioneer_ref = input.auctioneerRef.trim();
    if (input.pncpUrl?.trim()) body.pncp_url = input.pncpUrl.trim();
    if (typeof input.businessDays === "number") body.business_days = input.businessDays;
    if (input.notes?.trim()) body.notes = input.notes.trim();
    await apiRequest<unknown>(auctionPath(processId, "/edicts"), { ...context, method: "POST", body });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/attempts (impound:transition) — fecho de rodada DESERTA (strike I8).
export async function recordDesertedAttempt(context: AuctionApiContext, processId: string, input: DesertedAttemptInput): Promise<void> {
  try {
    const body: Record<string, unknown> = { round_number: input.roundNumber };
    if (input.notes?.trim()) body.notes = input.notes.trim();
    await apiRequest<unknown>(auctionPath(processId, "/attempts"), { ...context, method: "POST", body });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/appraisal (auction:appraise, art. 28) — avaliação SIGILOSA (appraisal + min_bid).
export async function setAppraisal(context: AuctionApiContext, processId: string, input: AppraisalInput): Promise<void> {
  try {
    const body: Record<string, unknown> = { round_number: input.roundNumber };
    if (input.appraisalAmount?.trim()) body.appraisal_amount = input.appraisalAmount.trim();
    if (input.minBidAmount?.trim()) body.min_bid_amount = input.minBidAmount.trim();
    await apiRequest<unknown>(auctionPath(processId, "/appraisal"), { ...context, method: "POST", body });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/reclassify-scrap (impound:transition) — sucata IRREVERSÍVEL por 2 strikes edital-backed.
export async function reclassifyScrap(context: AuctionApiContext, processId: string): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/reclassify-scrap"), { ...context, method: "POST", body: {} });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/reclassify-unrecoverable (impound:transition, §§16-18) — SCRAP|UNRECOVERABLE + reason (req).
export async function reclassifyUnrecoverable(context: AuctionApiContext, processId: string, input: UnrecoverableInput): Promise<AuctionView | null> {
  try {
    const body: Record<string, unknown> = { classification: input.classification, reason: input.reason.trim(), legal_basis: input.legalBasis, authority_reference: input.authorityReference?.trim() };
    const response = await apiRequest<unknown>(auctionPath(processId, "/reclassify-unrecoverable"), { ...context, method: "POST", body });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/prep (impound:transition) — AUCTION_ELIGIBLE→AUCTION_PREP (CONSERVED + avaliação art. 28).
export async function prepareForAuction(context: AuctionApiContext, processId: string, roundNumber: number): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/prep"), { ...context, method: "POST", body: { round_number: roundNumber } });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/lot (impound:transition) — AUCTION_PREP→LOTTED (edital completo + min_bid).
export async function lotForAuction(context: AuctionApiContext, processId: string, roundNumber: number): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/lot"), { ...context, method: "POST", body: { round_number: roundNumber } });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/sale (impound:transition) — LOTTED→AUCTIONED (arremate: winner + sold>=min_bid + nota).
export async function recordSale(context: AuctionApiContext, processId: string, input: SaleInput): Promise<void> {
  try {
    const body: Record<string, unknown> = { round_number: input.roundNumber };
    if (input.winnerRef?.trim()) body.winner_ref = input.winnerRef.trim();
    if (input.soldAmount?.trim()) body.sold_amount = input.soldAmount.trim();
    if (input.saleNoteReference?.trim()) body.sale_note_reference = input.saleNoteReference.trim();
    await apiRequest<unknown>(auctionPath(processId, "/sale"), { ...context, method: "POST", body });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/close (impound:transition) — AUCTIONED→AUCTION_CLOSED (consumação: pagamento confirmado + nota).
export async function closeAuction(context: AuctionApiContext, processId: string, roundNumber: number): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/close"), {
      ...context,
      method: "POST",
      body: { round_number: roundNumber, payment_confirmed: true },
    });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/default (impound:transition, art. 42) — AUCTIONED→LOTTED (inadimplência; reintegra o lote).
export async function defaultAuction(context: AuctionApiContext, processId: string, roundNumber: number, custodySeq: number): Promise<void> {
  try {
    await apiRequest<unknown>(auctionPath(processId, "/default"), { ...context, method: "POST", body: { round_number: roundNumber, custody_seq: custodySeq } });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/reclaim (impound:transition, art. 26 §1º) — LOTTED→ACTIVE_CUSTODY (reclamado antes da venda).
export async function reclaimBeforeSale(context: AuctionApiContext, processId: string, reason: string, custodySeq: number): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/reclaim"), { ...context, method: "POST", body: { reason: reason.trim(), custody_seq: custodySeq } });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

export async function recordDesertedAfterLot(context: AuctionApiContext, processId: string, input: DesertedAfterLotInput): Promise<AuctionView | null> {
  try {
    const desertedAfterLotBody = buildDesertedAfterLotBody(input);
    const response = await apiRequest<unknown>(auctionPath(processId, "/deserted"), { ...context, method: "POST", body: desertedAfterLotBody });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

export function buildDesertedAfterLotBody(input: DesertedAfterLotInput) {
  const desertedAfterLotBody = { round_number: input.roundNumber, custody_seq: input.custodySeq, notes: input.notes };
  return desertedAfterLotBody;
}

export async function relotForResale(context: AuctionApiContext, processId: string, roundNumber: number, custodySeq: number): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/relot"), {
      ...context,
      method: "POST",
      body: { round_number: roundNumber, custody_seq: custodySeq },
    });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/withdraw-settled (impound:transition) — retira do rito quando o processo foi quitado antes do lote.
export async function withdrawSettled(context: AuctionApiContext, processId: string): Promise<AuctionView | null> {
  try {
    const response = await apiRequest<unknown>(auctionPath(processId, "/withdraw-settled"), { ...context, method: "POST", body: {} });
    return adaptAuctionView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /auction-events/:eventId/lots/:lotId/withdraw (tela de eventos + auction:manage + impound:transition) — tira o
// veículo do leilão a que está ligado. O motivo é obrigatório no servidor.
export async function withdrawAuctionLot(context: AuctionApiContext, eventId: string, lotId: string, reason: string): Promise<void> {
  try {
    await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/lots/${encodeURIComponent(lotId)}/withdraw`, { ...context, method: "POST", body: { reason } });
  } catch (error) {
    rethrow(error);
  }
}

// POST /auction-events/:eventId/results (tela de eventos + auction:record_result + impound:transition). O servidor
// responde 207 com uma linha por resultado: linha com `code` NÃO foi gravada, mesmo com a chamada respondendo bem.
export async function recordEventLotResult(context: AuctionApiContext, eventId: string, input: EventLotResultInput): Promise<void> {
  try {
    const result: Record<string, unknown> = { lot_id: input.lotId, round_number: input.roundNumber, outcome: input.outcome, custody_seq: input.custodySeq, client_action_id: input.clientActionId };
    if (input.outcome === "SOLD") {
      result.winner_ref = input.winnerRef;
      result.sold_amount = input.soldAmount;
      result.sale_note_reference = input.saleNoteReference;
    }
    const response = await apiRequest<{ data?: { rows?: readonly { code?: string }[] } }>(`/auction-events/${encodeURIComponent(eventId)}/results`, { ...context, method: "POST", body: { results: [result], client_action_id: input.clientActionId } });
    const row = response?.data?.rows?.[0];
    if (!row) throw new AuctionActionError(502, null);
    if (row.code) throw new AuctionActionError(409, row.code);
  } catch (error) {
    rethrow(error);
  }
}

// ── B-LEG-M06-05 (F2) — retirada pelo arrematante ─────────────────────────────────────────────────────────────
// Só os campos do contrato: organização, autor e hora são do servidor e nunca saem daqui.
function buildPickupAuthorizationBody(input: AuctionPickupAuthorizationInput): Record<string, unknown> {
  const body: Record<string, unknown> = { winner_party_id: input.winnerPartyId, collector_party_id: input.collectorPartyId };
  if (input.collectorRelationship?.trim()) body.collector_relationship = input.collectorRelationship.trim();
  if (input.authorizationDocumentReference?.trim()) body.authorization_document_reference = input.authorizationDocumentReference.trim();
  const transport: Record<string, string> = {};
  if (input.transportModality) transport.modality = input.transportModality;
  if (input.transportPlate?.trim()) transport.plate = input.transportPlate.trim();
  if (input.transportCarrierName?.trim()) transport.carrier_name = input.transportCarrierName.trim();
  if (Object.keys(transport).length > 0) body.transport = transport;
  if (input.observation?.trim()) body.observation = input.observation.trim();
  if (input.samePersonReason?.trim()) body.same_person_reason = input.samePersonReason.trim();
  return body;
}

// POST .../auction/pickup-authorization (auction:pickup + impound:transition). Reenvio idêntico devolve a mesma autorização.
export async function authorizeAuctionPickup(context: AuctionApiContext, processId: string, input: AuctionPickupAuthorizationInput): Promise<void> {
  try {
    await auctionActionRequest<unknown>(auctionPath(processId, "/pickup-authorization"), { ...context, method: "POST", body: buildPickupAuthorizationBody(input) });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/pickup-authorizations/:id/replace (+ auction:pickup_authorization_revoke). Cria a versão seguinte.
export async function correctAuctionWinner(context: AuctionApiContext, processId: string, partyId: string, reason: string): Promise<void> {
  try {
    await apiRequest<unknown>(auctionPath(processId, "/winner"), { ...context, method: "POST", body: { winner_party_id: partyId, reason: reason.trim() } });
  } catch (error) { rethrow(error); }
}

// POST .../auction/pickup-authorizations/:id/replace (+ auction:pickup_authorization_revoke). Cria a versão seguinte.
export async function replaceAuctionPickupAuthorization(
  context: AuctionApiContext,
  processId: string,
  authorizationId: string,
  input: AuctionPickupReplacementInput,
): Promise<void> {
  try {
    await apiRequest<unknown>(auctionPath(processId, `/pickup-authorizations/${encodeURIComponent(authorizationId)}/replace`), {
      ...context,
      method: "POST",
      body: { ...buildPickupAuthorizationBody(input), reason: input.reason.trim() },
    });
  } catch (error) {
    rethrow(error);
  }
}

// POST .../auction/pickup — a saída usa a autorização vigente; o único texto possível é o motivo de agir sozinho.
export async function recordAuctionPickup(context: AuctionApiContext, processId: string, samePersonReason?: string): Promise<void> {
  const reason = samePersonReason?.trim();
  try {
    await auctionActionRequest<unknown>(auctionPath(processId, "/pickup"), { ...context, method: "POST", body: reason ? { same_person_reason: reason } : {} });
  } catch (error) {
    rethrow(error);
  }
}

// ── B-LEG-M06-01 (01c) — cliente do leilão como OBJETO (tela /patios/leiloes) ─────────────────────────────────
// Consome o servidor 01c-0 (/auction-events*, /impound-processes/auction-funnel). As LEITURAS deixam o ApiError
// propagar (o hook classifica 403 → "acesso não permitido"); modo mock devolve lista e resumo VAZIOS e honestos
// (D-007). As AÇÕES embrulham o reason do backend numa mensagem PT-BR white-label (AuctionActionError).

// Montador da querystring da lista (D-007: só o que o filtro realmente pede vai à URL). A ordem e o nome dos
// parâmetros são o contrato do backend (parseEventSituation/parseEventWindow/parseEventClassificationFilter).
export function buildAuctionEventQuery(filters: AuctionEventFilters): string {
  const query = new URLSearchParams();
  if (filters.situation) query.set("situation", filters.situation);
  if (filters.window) query.set("window", filters.window);
  if (filters.classification) query.set("classification", filters.classification);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  if (filters.auctionOnFrom) query.set("auction_on_from", filters.auctionOnFrom);
  if (filters.auctionOnTo) query.set("auction_on_to", filters.auctionOnTo);
  if (filters.onDate) query.set("on_date", filters.onDate);
  if (filters.search?.trim()) query.set("search", filters.search.trim());
  if (filters.sort) query.set("sort", filters.sort);
  if (filters.order) query.set("order", filters.order);
  if (filters.includeCancelled) query.set("includeCancelled", "true");
  if (typeof filters.page === "number") query.set("page", String(filters.page));
  if (typeof filters.limit === "number") query.set("limit", String(filters.limit));
  const text = query.toString();
  return text ? `?${text}` : "";
}

// GET /auction-events (screen:patios.auctions + impound:read). Mock → vazio honesto; erro propaga (o hook classifica).
export async function listAuctionEvents(context: AuctionApiContext, filters: AuctionEventFilters = {}, signal?: AbortSignal): Promise<{ items: AuctionEventListItem[]; total: number }> {
  if (isMockMode()) return { items: [], total: 0 };
  const response = await apiRequest<unknown>(`/auction-events${buildAuctionEventQuery(filters)}`, { ...context, signal });
  return adaptAuctionEventList(response);
}

// GET /auction-events/summary — todos os indicadores. Mock → null (a tela mostra "—", nunca 0 inventado).
export async function getAuctionEventSummary(context: AuctionApiContext, signal?: AbortSignal): Promise<AuctionEventSummary | null> {
  if (isMockMode()) return null;
  const response = await apiRequest<unknown>("/auction-events/summary", { ...context, signal });
  return adaptAuctionEventSummary(response);
}

// GET /auction-events/:id — o detalhe + a trilha de alterações. Mock → null.
export async function getAuctionEvent(context: AuctionApiContext, eventId: string): Promise<AuctionEventDetail | null> {
  if (isMockMode() || !eventId) return null;
  const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}`, context);
  return adaptAuctionEventDetail(response);
}

// GET /auction-events/:id/lots — os veículos do leilão (lote), paginados no servidor (no máximo 100 por página).
export const AUCTION_LOTS_PAGE_SIZE = 100;

export async function listAuctionLots(context: AuctionApiContext, eventId: string, page = 1): Promise<{ items: AuctionLotRow[]; total: number }> {
  if (isMockMode() || !eventId) return { items: [], total: 0 };
  const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/lots?page=${page}&limit=${AUCTION_LOTS_PAGE_SIZE}`, context);
  return adaptAuctionLotList(response);
}

// POST /auction-events (screen:patios.auctions + auction:manage) — cadastra o leilão. Idempotente por client_action_id.
export async function createAuctionEvent(context: AuctionApiContext, input: CreateAuctionEventInput): Promise<AuctionEventListItem | null> {
  try {
    const body: Record<string, unknown> = { client_action_id: input.clientActionId, name: input.name.trim(), auction_on: input.auctionOn };
    if (input.edictOn) body.edict_on = input.edictOn;
    if (input.classification) body.classification = input.classification;
    if (input.branchId) body.branch_id = input.branchId;
    const response = await apiRequest<unknown>("/auction-events", { ...context, method: "POST", body });
    return adaptAuctionEventDetail(response);
  } catch (error) {
    rethrow(error);
  }
}

// PATCH /auction-events/:id (auction:manage) — corrige os dados. Depois de publicado, o motivo é obrigatório (servidor).
export async function updateAuctionEvent(context: AuctionApiContext, eventId: string, input: UpdateAuctionEventInput): Promise<AuctionEventListItem | null> {
  try {
    const body: Record<string, unknown> = { expectedVersion: input.expectedVersion };
    if (input.name !== undefined) body.name = input.name.trim();
    if (input.auctionOn !== undefined) body.auction_on = input.auctionOn;
    if (input.edictOn !== undefined) body.edict_on = input.edictOn;
    if (input.classification !== undefined) body.classification = input.classification;
    if (input.branchId !== undefined) body.branch_id = input.branchId;
    if (input.reason?.trim()) body.reason = input.reason.trim();
    const response = await auctionActionRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}`, { ...context, method: "PATCH", body });
    return adaptAuctionEventDetail(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /auction-events/:id/cancel (auction:manage) — cancela o leilão (motivo obrigatório; versão esperada).
export async function cancelAuctionEvent(context: AuctionApiContext, eventId: string, input: CancelAuctionEventInput): Promise<AuctionEventListItem | null> {
  try {
    const body = { expectedVersion: input.expectedVersion, reason: input.reason.trim() };
    const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/cancel`, { ...context, method: "POST", body });
    return adaptAuctionEventDetail(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /auction-events/:id/publish (auction:manage) — publica o edital (versão esperada + data do edital).
export async function publishAuctionEvent(context: AuctionApiContext, eventId: string, input: PublishAuctionEventInput): Promise<AuctionEventListItem | null> {
  try {
    const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/publish`, {
      ...context,
      method: "POST",
      body: { expectedVersion: input.expectedVersion, edict_on: input.edictOn },
    });
    return adaptAuctionEventDetail(response);
  } catch (error) {
    rethrow(error);
  }
}

// GET /impound-processes/auction-funnel (impound:read) — contagem por etapa + aptos sem leilão. Mock → vazio honesto.
export async function getAuctionFunnel(context: AuctionApiContext, signal?: AbortSignal): Promise<AuctionFunnelSummary> {
  if (isMockMode()) return { stages: [], total: null, eligibleWithoutLot: { total: null, byVehicleType: [] } };
  const response = await apiRequest<unknown>("/impound-processes/auction-funnel", { ...context, signal });
  return adaptAuctionFunnel(response);
}

// GET /impound-processes?queue=auction (impound:read) — a lista de veículos do funil, por etapa. Mock → vazio.
export async function listAuctionFunnelProcesses(
  context: AuctionApiContext,
  filters: { status?: string; withoutAuctionLot?: boolean } = {},
  signal?: AbortSignal,
): Promise<{ items: AuctionFunnelProcessRow[]; total: number }> {
  if (isMockMode()) return { items: [], total: 0 };
  const query = new URLSearchParams({ queue: "auction" });
  if (filters.status) query.set("status", filters.status);
  if (filters.withoutAuctionLot) query.set("without_auction_lot", "true");
  const response = await apiRequest<unknown>(`/impound-processes?${query.toString()}`, { ...context, signal });
  return adaptAuctionFunnelProcessList(response, Date.now());
}

// B-FECHA-PATIO-QR-LEILAO (06L) — GET /impound-processes?queue=auction&status=AUCTION_CLOSED (impound:read): os veículos
// "Liberados por leilão", paginados NO SERVIDOR (limit/offset), da entrada mais recente. Mock → vazio honesto (D-007).
export const AUCTION_RELEASED_PAGE_SIZE = 20;

export async function listAuctionReleasedProcesses(
  context: AuctionApiContext,
  filters: { page: number },
): Promise<{ items: AuctionReleasedRow[]; total: number }> {
  if (isMockMode()) return { items: [], total: 0 };
  const query = new URLSearchParams({ queue: "auction" });
  query.set("status", "AUCTION_CLOSED");
  query.set("limit", String(AUCTION_RELEASED_PAGE_SIZE));
  query.set("offset", String(Math.max(0, filters.page - 1) * AUCTION_RELEASED_PAGE_SIZE));
  query.set("sort_by", "entered_at");
  query.set("sort_dir", "desc");
  const response = await apiRequest<unknown>(`/impound-processes?${query.toString()}`, context);
  return adaptAuctionReleasedList(response, Date.now());
}

// Teto do servidor por inclusão (POST /auction-events/:id/lots).
export const AUCTION_LOTS_PER_REQUEST = 500;

async function listEligiblePages(context: AuctionApiContext, eventId: string, situation?: "pending"): Promise<EligibleVehicle[]> {
  const items: EligibleVehicle[] = [];
  for (;;) {
    const query = new URLSearchParams({ limit: "200", offset: String(items.length) });
    if (situation) query.set("situation", situation);
    const page = adaptEligibleList(await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/eligible?${query.toString()}`, context));
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= page.total) return items;
  }
}

async function listEventLots(context: AuctionApiContext, eventId: string): Promise<AuctionLotRow[]> {
  const items: AuctionLotRow[] = [];
  for (let page = 1; ; page += 1) {
    const lots = adaptAuctionLotList(await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/lots?page=${page}&limit=100`, context));
    items.push(...lots.items);
    if (lots.items.length === 0 || items.length >= lots.total) return items;
  }
}

// GET .../eligible (os que podem e os que não podem) + o lote atual, para não oferecer quem já está nele.
export async function listEligibleVehicles(context: AuctionApiContext, eventId: string): Promise<EligibleVehicles> {
  if (isMockMode()) return { eligible: [], pending: [], inEvent: [], withdrawn: [] };
  const eligible = await listEligiblePages(context, eventId);
  const pending = await listEligiblePages(context, eventId, "pending");
  const lots = await listEventLots(context, eventId);
  const inEvent = lots.filter((lot) => !lot.withdrawnAt).map((lot) => lot.processId);
  const withdrawn = lots.filter((lot) => lot.withdrawnAt && !inEvent.includes(lot.processId)).map((lot) => lot.processId);
  return { eligible, pending, inEvent, withdrawn };
}

// POST /auction-events/:id/lots (auction:manage) — tudo ou nada.
export async function addAuctionLots(
  context: AuctionApiContext, eventId: string, processIds: readonly string[], classification: AuctionClassification,
): Promise<AddLotsSummary> {
  try {
    const response = (await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/lots`, { ...context, method: "POST", body: { process_ids: processIds, classification } })) as { created_count?: unknown; skipped_count?: unknown } | null;
    return { created: Number(response?.created_count ?? 0), skipped: Number(response?.skipped_count ?? 0) };
  } catch (error) {
    rethrow(error);
  }
}

// POST /lots/preview é somente leitura. O servidor devolve o total autorizado da seleção.
export async function previewAuctionLots(context: AuctionApiContext, eventId: string, processIds: readonly string[], signal: AbortSignal): Promise<string | null> {
  const response = await apiRequest<{ balance: string | null }>(`/auction-events/${encodeURIComponent(eventId)}/lots/preview`, {
    ...context, method: "POST", body: { process_ids: processIds }, signal,
  });
  return response.balance;
}
