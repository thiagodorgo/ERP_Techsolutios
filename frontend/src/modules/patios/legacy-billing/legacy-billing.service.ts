import { isMockMode } from "../../../config/env";
import { ApiError, apiBlobRequest, apiRequest, type ApiErrorMixedCharge } from "../../../services/api/client";
import {
  EMPTY_LEGACY_QUEUE,
  type LegacyBillingApiContext,
  type LegacyBatchCandidate,
  type LegacyBatchResult,
  type LegacyBatchResultItem,
  type LegacyCheckBody,
  type LegacyCheckRecord,
  type LegacyCheckResult,
  type LegacyCheckStatus,
  type LegacyEffect,
  type LegacyErpCharge,
  type LegacyEvidence,
  type LegacyEvidenceItem,
  type LegacyEvidenceSignal,
  type LegacyGate,
  type LegacyOtherChargesAnswer,
  type LegacyPaidStop,
  type LegacyQueueData,
  type LegacyQueueQuery,
  type LegacyQueueRow,
  type LegacyReview,
} from "./legacy-billing.types";

// B-LEG-M03-CONFERENCIA-PERIODO (F3) — camada de dados (UI → hook → service). Leitura FAIL-CLOSED: corpo fora do
// contrato vira erro (nunca "nada cobrado" nem zero inventado). O modo demonstração devolve a fila vazia (D-007).

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
/** Dia civil: os 10 primeiros caracteres, sem passar por fuso. */
const day = (value: unknown): string | null => {
  const raw = text(value)?.slice(0, 10) ?? "";
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
};
const money = (value: unknown): string | null => (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? value : null);
const STATUSES: readonly LegacyCheckStatus[] = ["pending", "divergent", "confirmed", "promoted"];

export class LegacyBillingError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    /** A resposta não chegou ou o servidor falhou no meio: não se sabe se gravou. */
    readonly outcomeUnknown: boolean,
    /** A cobrança digitada a confirmar como outro serviço. */
    readonly mixedCharge?: ApiErrorMixedCharge,
  ) {
    super(legacyBillingErrorMessage(reason, status));
    this.name = "LegacyBillingError";
  }
}

export function legacyBillingErrorMessage(reason: string | null, status: number): string {
  switch (reason) {
    case "legacy_billed_period_changed":
      return "Outra pessoa registrou esta conferência agora. Veja o que foi registrado antes de continuar.";
    case "legacy_billed_period_evidence_changed":
      return "O resumo do sistema antigo mudou. Confira os dados atuais antes de confirmar.";
    case "legacy_billed_period_not_applicable":
      return "Este veículo não veio do sistema antigo. Não há o que conferir.";
    case "legacy_billed_period_release_active":
      return "Este veículo já está em liberação ou já saiu. Estorne a liberação no dossiê antes de mudar a conferência.";
    case "legacy_billed_period_days_settled":
      return "Há dia neste período que já foi pago também no ERP. Faça a devolução pelo financeiro e registre. A conferência atual continua valendo.";
    case "legacy_billed_period_promoted_undecided":
      return "Este veículo veio do arquivo antigo e ainda aguarda a decisão sobre a conferência. Por enquanto não dá para registrar.";
    case "legacy_billed_period_entry_missing":
      return "Este veículo está sem data de entrada. Corrija a entrada no dossiê e volte aqui.";
    case "legacy_mixed_charge_repeated":
      return "Este serviço já aparece como cobrança digitada ou do catálogo. Corrija a quantidade do serviço e tire a cobrança repetida.";
    case "legacy_mixed_charge_needs_confirmation":
      return "Confirme se a cobrança digitada é de outro serviço.";
    case "legacy_other_charges_still_open":
      return "Ainda há cobrança lançada na conferência anterior. Estorne essa cobrança na guia de débitos antes de responder que não ficou nenhuma.";
    case "removal_already_charged":
      return "Já existe reboque lançado neste veículo. Marque o reboque na lista. Se ele foi estornado, lance como Outra cobrança, com a descrição Reboque.";
    case "legacy_other_charge_already_posted":
      return "Esta cobrança já está lançada neste veículo. Marque-a na lista das já lançadas. Se for outra, use uma descrição diferente.";
    case "existing_charge_invalid":
      return "Uma das cobranças marcadas não vale mais. Confira a lista atual e marque de novo.";
    case "billed_through_before_entry":
      return "O último dia cobrado não pode ser antes da entrada do veículo. Confira o dia.";
    case "billed_through_after_cap":
      return "Este dia passa do limite de diárias do veículo. Confira o dia no recibo.";
    case "billed_through_in_future":
      return "O último dia está no futuro. Se o pagamento foi adiantado, escreva o motivo.";
    case "other_charges_repeated":
      return "Há cobranças novas com a mesma descrição. Descreva cada uma de um jeito.";
    case "charge_permission_required":
      return "Seu perfil não lança cobrança nova. Marque uma já lançada ou chame o gestor.";
    case "organization_scope_required":
      return "Lançar cobrança nova com valor digitado exige acesso à organização inteira. Marque uma cobrança já lançada ou peça a quem vê a empresa inteira.";
    default:
      break;
  }
  if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (status === 403) return "Acesso não permitido. Peça a conferência ao gestor ou ao administrador.";
  if (status === 404) return "Veículo não encontrado. Ele pode ter mudado de pátio.";
  if (status === 409) return "A situação deste veículo mudou. Veja os dados atuais antes de continuar.";
  if (status === 422 || status === 400) return "Algum dado não foi aceito. Confira o dia, o motivo e os valores.";
  return "Não foi possível falar com o sistema. Verifique a conexão e tente de novo.";
}

function rethrow(error: unknown): never {
  if (error instanceof LegacyBillingError) throw error;
  if (error instanceof ApiError) {
    throw new LegacyBillingError(error.status, error.reason ?? null, error.status >= 500 || error.status === 408, error.mixedCharge);
  }
  // Queda de rede, tempo esgotado ou resposta ilegível: a mensagem técnica do navegador nunca chega à tela.
  throw new LegacyBillingError(0, null, true);
}

const invalidContract = () => new LegacyBillingError(502, "contract_invalid", true);

export function adaptQueueRow(value: unknown): LegacyQueueRow | null {
  if (!isRecord(value)) return null;
  const processId = text(value.processId);
  const status = STATUSES.find((candidate) => candidate === value.status);
  if (!processId || !status) return null;
  return {
    processId,
    vehiclePlate: text(value.plate),
    vehicleModel: text(value.vehicle),
    yardId: text(value.yardId),
    yardName: text(value.yardName),
    enteredAt: text(value.enteredAt),
    paidOn: day(value.legacyPaidOn),
    status,
    billedThrough: day(value.legacyBilledThrough),
  };
}

export function adaptQueue(response: unknown): LegacyQueueData {
  if (!isRecord(response) || !Array.isArray(response.data) || !isRecord(response.meta) || !isRecord(response.meta.counts)) throw invalidContract();
  const { meta } = response;
  const summary = response.meta.counts;
  const items = response.data.map(adaptQueueRow).filter((row): row is LegacyQueueRow => row !== null);
  const batchCandidates = meta.batchCandidates === undefined ? [] : adaptBatchCandidates(meta.batchCandidates, items);
  const batchCount = meta.batchCount;
  if (batchCount !== undefined && (typeof batchCount !== "number" || !Number.isSafeInteger(batchCount) || batchCount < 0)) throw invalidContract();
  return {
    items,
    batchCount: batchCount ?? null,
    batchCandidates,
    summary: { pending: count(summary.pending), divergent: count(summary.divergent), confirmed: count(summary.confirmed), promoted: count(summary.promoted) },
    byYard: (Array.isArray(meta.pendingByYard) ? meta.pendingByYard : []).filter(isRecord).map((slice) => ({
      yardId: text(slice.yardId),
      yardName: text(slice.yardName),
      pending: count(slice.count),
    })),
    total: count(meta.total),
    offset: count(meta.offset),
  };
}

function adaptBatchCandidates(value: unknown, rows: readonly LegacyQueueRow[]): LegacyBatchCandidate[] {
  if (!Array.isArray(value) || value.length !== rows.length) throw invalidContract();
  return value.map((item, index) => {
    const row = rows[index];
    if (!isRecord(item) || !row || item.processId !== row.processId
      || typeof item.evidenceHash !== "string" || !/^[a-f0-9]{64}$/.test(item.evidenceHash)
      || (item.verdict !== "nothing_billed" && item.verdict !== "billed_and_received")) throw invalidContract();
    const billedThrough = day(item.billedThrough);
    if (item.verdict === "billed_and_received" && billedThrough === null) throw invalidContract();
    return {
      processId: row.processId, plate: row.vehiclePlate, vehicle: row.vehicleModel,
      yardName: row.yardName, enteredAt: row.enteredAt,
      evidenceHash: item.evidenceHash, verdict: item.verdict, billedThrough,
    };
  });
}

function adaptRecord(value: unknown): LegacyCheckRecord | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (!id || (value.status !== "confirmed" && value.status !== "divergent")) return null;
  return {
    id,
    status: value.status,
    billedThrough: day(value.legacyBilledThrough),
    otherCharges: value.otherCharges === "none" || value.otherCharges === "posted" ? value.otherCharges : null,
    note: text(value.note),
    checkedAt: text(value.checkedAt),
    checkedByName: text(value.checkedBy),
  };
}

function adaptPaidStop(value: Json): LegacyPaidStop {
  return { paidStopDay: day(value.paidStopDay), stopBlockedByOpenCharges: value.paidStopBlockedBy === "erp_charges_open", openAmount: money(value.openAmount) };
}

function adaptEffect(value: unknown): LegacyEffect | null {
  if (!isRecord(value)) return null;
  return {
    ...adaptPaidStop(value),
    firstErpDay: day(value.firstErpDay),
    dailies: count(value.dailyCount),
    reversedDailies: count(value.reversedDailies),
    settledDays: (Array.isArray(value.settledDays) ? value.settledDays : []).map(day).filter((entry): entry is string => entry !== null),
    unitAmount: money(value.unitAmount),
    total: money(value.total),
    capRemaining: typeof value.remainingCapDays === "number" ? count(value.remainingCapDays) : null,
    blocked: value.blocked !== null,
  };
}

function adaptCharge(value: unknown): LegacyErpCharge | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const netAmount = money(value.amount);
  if (!id || netAmount === null || (value.kind !== "REMOVAL" && value.kind !== "ADDITIONAL")) return null;
  return {
    id,
    kind: value.kind,
    description: text(value.description) ?? (value.kind === "REMOVAL" ? "Reboque" : "Outra cobrança"),
    netAmount,
    settled: value.settled === true,
  };
}

const SIGNALS: readonly LegacyEvidenceSignal[] = ["paid_date", "title_settled", "gateway_paid", "invoice"];

function adaptEvidenceItem(value: unknown): LegacyEvidenceItem {
  if (!isRecord(value)) throw invalidContract();
  const description = text(value.description);
  if (!description || (value.kind !== null && value.kind !== "REMOVAL" && value.kind !== "ADDITIONAL")) throw invalidContract();
  if (value.amount !== null && money(value.amount) === null) throw invalidContract();
  return { kind: value.kind, description, amount: money(value.amount) };
}

/** Resumo pela metade nunca vira "nada recebido": fora do contrato é erro. */
function adaptEvidence(value: unknown): LegacyEvidence | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || !text(value.hash) || !Array.isArray(value.signals) || !Array.isArray(value.items)) throw invalidContract();
  if (typeof value.frozenUnpaid !== "boolean" || typeof value.openCharge !== "boolean") throw invalidContract();
  const signals = value.signals.map((raw) => SIGNALS.find((signal) => signal === raw));
  if (signals.includes(undefined)) throw invalidContract();
  return {
    hash: value.hash as string,
    signals: signals as LegacyEvidenceSignal[],
    frozenUnpaid: value.frozenUnpaid,
    openCharge: value.openCharge,
    items: value.items.map(adaptEvidenceItem),
  };
}

export function adaptReview(response: unknown): LegacyReview {
  const data = isRecord(response) ? response.data : null;
  // `current` ausente não é "sem registro": sem ele a tela gravaria sem saber o que já existe.
  if (!isRecord(data) || !("current" in data) || !Array.isArray(data.history) || !isRecord(data.legacy)) throw invalidContract();
  const current = data.current === null ? null : adaptRecord(data.current);
  if (data.current !== null && current === null) throw invalidContract();
  const evidence = adaptEvidence(data.evidence);
  return {
    evidence,
    suggestion: evidence !== null && data.suggestion === "nothing_received" ? "nothing_received" : "person",
    current,
    history: data.history.map(adaptRecord).filter((record): record is LegacyCheckRecord => record !== null),
    blockedReason: text(data.blockedReason),
    entryDay: day(data.entryDay),
    today: day(data.today),
    paidOn: day(data.legacy.paidOn),
    paidOnIssue: data.legacy.paidOnIssue === "invalid" || data.legacy.paidOnIssue === "future" ? data.legacy.paidOnIssue : null,
    charges: (Array.isArray(data.otherCharges) ? data.otherCharges : []).map(adaptCharge).filter((charge): charge is LegacyErpCharge => charge !== null),
    effect: adaptEffect(data.effect),
    currentPaidStop: isRecord(data.currentPaidStop) ? adaptPaidStop(data.currentPaidStop) : null,
    canPostNewItems: data.canPostNewItems === true,
  };
}

export function buildQueueQuery(query: LegacyQueueQuery): string {
  const params = new URLSearchParams();
  if (query.status !== "all") params.set("status", query.status);
  if (query.batchPreview) params.set("batch_preview", "1");
  if (query.batchOnly) params.set("batch_only", "1");
  if (query.yardId) params.set("yard_id", query.yardId);
  if (query.search.trim()) params.set("q", query.search.trim().slice(0, 100));
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  return `?${params.toString()}`;
}

const checkPath = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/release/legacy-billed-period`;

/** `signal` cancela o pedido velho. Usa `apiBlobRequest` porque é a porta do cliente HTTP que aceita cancelamento. */
export async function listLegacyQueue(context: LegacyBillingApiContext, query: LegacyQueueQuery, signal?: AbortSignal): Promise<LegacyQueueData> {
  if (isMockMode()) return EMPTY_LEGACY_QUEUE;
  try {
    const { blob } = await apiBlobRequest(`/impound-processes/legacy-billed-periods/queue${buildQueueQuery(query)}`, { ...context, signal });
    const data = adaptQueue(JSON.parse(await blob.text()) as unknown);
    if (query.batchOnly && (data.batchCount === null || data.batchCandidates.length !== data.items.length)) throw invalidContract();
    return data;
  } catch (error) {
    rethrow(error);
  }
}

/**
 * `through` = o último dia cobrado que a pessoa está avaliando; `null` = "o antigo não cobrou nada". `otherCharges` = a
 * resposta dela sobre as outras cobranças; `null` = ainda não respondeu.
 */
export async function getLegacyReview(
  context: LegacyBillingApiContext,
  processId: string,
  through: string | null,
  otherCharges: LegacyOtherChargesAnswer | null = null,
): Promise<LegacyReview> {
  try {
    const params = new URLSearchParams();
    if (through) params.set("through", through);
    if (otherCharges) params.set("other_charges", otherCharges);
    const query = params.size > 0 ? `?${params.toString()}` : "";
    return adaptReview(await apiRequest<unknown>(`${checkPath(processId)}/review${query}`, context));
  } catch (error) {
    rethrow(error);
  }
}

export async function registerLegacyCheck(context: LegacyBillingApiContext, processId: string, body: LegacyCheckBody): Promise<LegacyCheckResult> {
  try {
    const response = await apiRequest<unknown>(checkPath(processId), { ...context, method: "POST", body });
    const effect = isRecord(response) && isRecord(response.data) && text(response.data.id) && isRecord(response.data.effect) ? response.data.effect : null;
    // Gravou, mas a resposta não é a do contrato: quem chama relê antes de afirmar.
    if (!effect) throw invalidContract();
    return { reversedDailies: count(effect.reversedDailies), postedDailies: count(effect.postedDailies), postingBlocked: effect.postingBlocked === true };
  } catch (error) {
    rethrow(error);
  }
}

function adaptBatchResultItem(value: unknown): LegacyBatchResultItem | null {
  if (!isRecord(value)) return null;
  const processId = text(value.processId);
  if (!processId) return null;
  if (value.accepted !== true && value.accepted !== false) return null;
  if (value.accepted === false) {
    const reason = text(value.reason);
    const message = text(value.message) ?? legacyBillingErrorMessage(reason, 409);
    if (!message) return null;
    return { processId, accepted: false, reason, message };
  }
  const accepted = value as Json;
  if (accepted.verdict !== "nothing_billed" && accepted.verdict !== "billed_and_received") return null;
  const status = text(accepted.status);
  if (!status) return null;
  return { processId, accepted: true, verdict: accepted.verdict, status };
}

/** F5 — grava o lote. Cada item é reconferido pelo servidor (hash); o que mudou volta recusado. */
export async function registerLegacyBatch(
  context: LegacyBillingApiContext,
  items: readonly { readonly processId: string; readonly evidenceHash: string }[],
): Promise<LegacyBatchResult> {
  try {
    const response = await apiRequest<unknown>(`/impound-processes/legacy-billed-periods/batch`, {
      ...context,
      method: "POST",
      body: { items: items.map((item) => ({ process_id: item.processId, evidence_hash: item.evidenceHash })), acknowledged_count: items.length },
    });
    const data = isRecord(response) ? response.data : null;
    if (!isRecord(data) || !Array.isArray(data.results) || typeof data.acceptedCount !== "number" || typeof data.refusedCount !== "number") throw invalidContract();
    const results = data.results.map(adaptBatchResultItem);
    if (results.some((item) => item === null)) throw invalidContract();
    return {
      acceptedCount: count(data.acceptedCount),
      refusedCount: count(data.refusedCount),
      results: results as LegacyBatchResultItem[],
    };
  } catch (error) {
    rethrow(error);
  }
}

/** Situação no dossiê (impound:read). Demonstração → não se aplica. */
export async function getLegacyGate(context: LegacyBillingApiContext, processId: string): Promise<LegacyGate> {
  if (isMockMode()) return { applies: false, status: "not_applicable" };
  try {
    const response = await apiRequest<unknown>(checkPath(processId), context);
    const data = isRecord(response) && isRecord(response.data) ? response.data : null;
    if (!data || typeof data.applies !== "boolean") throw invalidContract();
    const status = data.status === "confirmed" || data.status === "divergent" || data.status === "not_applicable" ? data.status : "pending";
    return { applies: data.applies, status };
  } catch (error) {
    rethrow(error);
  }
}
