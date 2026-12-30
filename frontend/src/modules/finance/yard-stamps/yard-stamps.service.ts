import { apiData, apiRequest } from "../../../services/api/client";
import { listCustomersFromApi } from "../../registry/customers/customers.service";
import { listSuppliersFromApi } from "../../registry/suppliers/suppliers.service";
import { getCheque } from "../cheques/cheques.service";
import type { Cheque } from "../cheques/cheques.types";
import { adaptFinancialEntryResponse } from "../entries/financial-entries.adapter";
import type { FinancialEntry } from "../entries/financial-entries.types";
import { adaptFinancialTitleResponse, getTitleSourceLabel } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";
import type {
  ApplyResult,
  PendingFilters,
  PendingRefsPage,
  PendingCategory,
  PendingTotal,
  StampAmounts,
  StampBatch,
  StampBatchesPage,
  StampBatchItem,
  StampBatchSummary,
  StampDraft,
  StampFamily,
  StampRecord,
  StampRecordRef,
  StampRecordType,
  UndoKeptReason,
  UndoResult,
  YardStampsApiContext,
} from "./yard-stamps.types";

// B-SEG-FINANCEIRO-CARIMBO (F2) — serviço da tela "Sem pátio" (`/financial-yard-stamps`). Os erros propagam: a tela
// decide o que dizer pelo `reason`. Os valores vêm do servidor, inclusive os centavos de cada item do rascunho.

const BASE = "/financial-yard-stamps";
const PENDING_PAGE = 100;
const BATCH_PAGE = 50;
/** Quantos conjuntos o servidor aceita em um lote. */
export const MAX_FAMILIES = 100;

type Raw = Record<string, unknown>;
const raw = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const int = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const isType = (value: unknown): value is StampRecordType => value === "title" || value === "entry" || value === "cheque";

export const recordKey = (ref: StampRecordRef) => `${ref.type}:${ref.recordId}`;

export const NO_FILTERS: PendingFilters = { accountId: null, partyId: null, from: null, to: null };
export const hasFilters = (filters: PendingFilters) => Object.values(filters).some((value) => value !== null);

function filterQuery(filters: PendingFilters): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.accountId) query.set("account_id", filters.accountId);
  if (filters.partyId) query.set("party_id", filters.partyId);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  return query;
}

/** Um pedido por tipo e um sem tipo, que devolve o total de todos. */
const PENDING_TYPES: readonly (StampRecordType | null)[] = [null, "title", "entry", "cheque"];
const isCategory = (value: unknown): value is PendingCategory => value === "certain" || value === "to_decide" || value === "company";

/** Quantos e quanto há em cada categoria, no total e tipo a tipo, com os filtros pedidos. A classificação, a conta e a soma são do servidor. */
export async function getPendingTotals(context: YardStampsApiContext, filters: PendingFilters = NO_FILTERS): Promise<readonly PendingTotal[]> {
  const byType = await Promise.all(
    PENDING_TYPES.map(async (type) => {
      const query = filterQuery(filters);
      query.set("view", "categories");
      if (type) query.set("type", type);
      const data = raw(await apiData<unknown>(`${BASE}/pending?${query}`, context));
      if (!Array.isArray(data.categories)) throw new Error("invalid_pending_categories_response");
      return list(data.categories).flatMap((item): PendingTotal[] => {
        const row = raw(item);
        return isCategory(row.category) ? [{ category: row.category, type, count: int(row.count), amount: int(row.amountCents) / 100 }] : [];
      });
    }),
  );
  return byType.flat();
}

function toRefs(value: unknown): StampRecordRef[] {
  return list(value).flatMap((item) => {
    const row = raw(item);
    const recordId = str(row.recordId);
    return isType(row.type) && recordId ? [{ type: row.type, recordId }] : [];
  });
}

/** Uma página da fila: o que está sem pátio e ainda não foi decidido. */
export async function listPendingRefs(context: YardStampsApiContext, category: PendingCategory, type: StampRecordType | null, offset: number, filters: PendingFilters = NO_FILTERS): Promise<PendingRefsPage> {
  const query = filterQuery(filters);
  query.set("view", "records");
  query.set("category", category);
  query.set("limit", String(PENDING_PAGE));
  query.set("offset", String(offset));
  if (type !== null) query.set("type", type);
  const data = raw(await apiData<unknown>(`${BASE}/pending?${query}`, context));
  if (!Array.isArray(data.records)) throw new Error("invalid_pending_records_response");
  return { refs: toRefs(data.records), nextOffset: typeof data.nextOffset === "number" ? data.nextOffset : null };
}

/** Centavos do servidor em reais; nulo quando o valor não está disponível. */
const money = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value / 100 : null);

function centsAsDecimal(value: unknown): string | null {
  let cents: bigint;
  if (typeof value === "bigint") cents = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) cents = BigInt(value);
  else if (typeof value === "string" && /^-?\d+$/.test(value)) cents = BigInt(value);
  else return null;
  const absolute = cents < 0n ? -cents : cents;
  const sign = cents < 0n ? "-" : "";
  return sign + (absolute / 100n) + "." + String(absolute % 100n).padStart(2, "0");
}

function toAmounts(value: unknown, items: readonly StampRecordRef[]): StampAmounts | null {
  const data = raw(value);
  if (!data.title || !data.entry || !data.cheque) return null;
  const count = new Map<StampRecordType, Set<string>>([["title", new Set()], ["entry", new Set()], ["cheque", new Set()]]);
  for (const item of items) count.get(item.type)?.add(item.recordId);
  const of = (type: StampRecordType) => ({ amount: centsAsDecimal(raw(data[type]).amountCents), unavailable: int(raw(data[type]).unavailableCount), count: count.get(type)?.size ?? 0 });
  return { title: of("title"), entry: of("entry"), cheque: of("cheque") };
}

function toDraft(value: unknown): StampDraft {
  const data = raw(value);
  const batchId = str(data.batchId);
  if (!batchId) throw new Error("invalid_stamp_batch_response");
  const families = list(data.families).flatMap((item): StampFamily[] => {
    const row = raw(item);
    const familyId = str(row.familyId);
    const items = list(row.items).flatMap((value) => {
      const { type, recordId, amountCents } = raw(value);
      const id = str(recordId);
      return isType(type) && id ? [{ type, recordId: id, amountCents: typeof amountCents === "number" && Number.isSafeInteger(amountCents) ? amountCents : null }] : [];
    });
    if (!familyId || items.length === 0) return [];
    return [
      {
        familyId,
        yardId: str(row.yardId),
        formerAccount: str(row.unlinkedAccountId) !== null,
        origin: row.origin as StampFamily["origin"],
        processId: str(raw(row.proof).processId),
        items,
        amount: money(row.amountCents),
        accountId: str(row.accountId),
        occurredAt: str(row.occurredAt),
      },
    ];
  });
  return { batchId, families, amounts: toAmounts(data.amountsByType, families.flatMap((family) => family.items)) };
}

/** Simula: o servidor monta o lote com o que tem origem certa. Nenhum registro muda. `actionId` é a chave de repetição:
 *  o mesmo pedido repetido com ela devolve o mesmo rascunho. */
export async function simulateCertain(context: YardStampsApiContext, actionId: string): Promise<StampDraft> {
  return toDraft(await apiData<unknown>(`${BASE}/batches`, { ...context, method: "POST", body: { mode: "certain", client_action_id: actionId } }));
}

/** Simula a escolha à mão. `yardId` nulo = geral da empresa. O servidor junta sozinho os registros ligados. */
export async function simulateManual(context: YardStampsApiContext, records: readonly StampRecordRef[], yardId: string | null, reason: string, actionId: string): Promise<StampDraft> {
  const body = {
    mode: "manual",
    manual_reason: reason,
    client_action_id: actionId,
    records: records.map((record) => ({ type: record.type, record_id: record.recordId, yard_id: yardId })),
  };
  return toDraft(await apiData<unknown>(`${BASE}/batches`, { ...context, method: "POST", body }));
}

export async function excludeFamilies(context: YardStampsApiContext, batchId: string, familyIds: readonly string[]): Promise<void> {
  await apiData<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}/exclude`, { ...context, method: "POST", body: { family_ids: familyIds } });
}

/** O detalhe inclui itens excluídos. A conferência só pode usar os que o servidor ainda propõe. */
export function reconcileStampDraft(draft: StampDraft, batch: StampBatch): StampDraft {
  const proposed = new Map<string, StampBatchItem[]>();
  for (const item of batch.items) {
    if (item.status !== "proposed") continue;
    const items = proposed.get(item.familyId) ?? [];
    items.push(item);
    proposed.set(item.familyId, items);
  }
  const metadata = new Map(draft.families.map((family) => [family.familyId, family]));
  const families = [...proposed].map(([familyId, items]) => {
    const family = metadata.get(familyId);
    if (!family) throw new Error("unrecognized_stamp_family");
    const main = items.find((item) => item.recordId === familyId);
    return { ...family, yardId: items[0].yardId, items, amount: money(main?.amountCents) };
  });
  const totals = {
    title: { amountCents: 0n, unavailable: 0, count: 0 },
    entry: { amountCents: 0n, unavailable: 0, count: 0 },
    cheque: { amountCents: 0n, unavailable: 0, count: 0 },
  };
  const seen = new Set<string>();
  for (const item of families.flatMap((family) => family.items)) {
    const key = recordKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const total = totals[item.type];
    total.count += 1;
    if (item.amountCents === null) total.unavailable += 1;
    else total.amountCents += BigInt(item.amountCents);
  }
  const amountOf = (type: StampRecordType) => ({
    count: totals[type].count,
    unavailable: totals[type].unavailable,
    amount: centsAsDecimal(totals[type].amountCents),
  });
  return { batchId: batch.id, families, amounts: { title: amountOf("title"), entry: amountOf("entry"), cheque: amountOf("cheque") } };
}

export async function applyBatch(context: YardStampsApiContext, batchId: string, formerAccountReason: string | null): Promise<ApplyResult> {
  const body = formerAccountReason === null ? {} : { confirm_former_account: true, justification: formerAccountReason };
  const data = raw(await apiData<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}/apply`, { ...context, method: "POST", body }));
  return { applied: list(data.applied).length, kept: list(data.kept).length + list(data.changed).length };
}

export async function undoBatch(context: YardStampsApiContext, batchId: string, reason: string): Promise<UndoResult> {
  const data = raw(await apiData<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}/undo`, { ...context, method: "POST", body: { reason } }));
  const reasons = new Map(list(data.keptReasons).map((item) => [str(raw(item).familyId), str(raw(item).reason) as UndoKeptReason | null]));
  return {
    undone: list(data.undone).length,
    kept: list(data.kept).flatMap((id) => (typeof id === "string" ? [{ familyId: id, reason: reasons.get(id) ?? null }] : [])),
  };
}

/** Os lotes aplicados ou desfeitos da organização, do mais novo para o mais antigo. */
export async function listStampBatches(context: YardStampsApiContext, offset: number): Promise<StampBatchesPage> {
  const data = raw(await apiData<unknown>(`${BASE}/batches?limit=${BATCH_PAGE}&offset=${offset}`, context));
  if (!Array.isArray(data.items)) throw new Error("invalid_stamp_batches_response");
  const items = data.items.flatMap((item): StampBatchSummary[] => {
    const row = raw(item);
    const id = str(row.id);
    if (!id) return [];
    return [
      {
        id,
        mode: row.mode === "manual" ? "manual" : "certain",
        status: row.status === "undone" ? "undone" : "applied",
        appliedAt: str(row.appliedAt),
        appliedBy: str(row.appliedBy),
        manualReason: str(row.manualReason),
        countsByYard: list(row.countsByYard).map((count) => ({ yardId: str(raw(count).yardId), count: int(raw(count).count) })),
      },
    ];
  });
  return { items, total: int(data.total) };
}

export async function getStampBatch(context: YardStampsApiContext, batchId: string): Promise<StampBatch> {
  const data = raw(await apiData<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}`, context));
  const id = str(data.id);
  if (id !== batchId || !Array.isArray(data.items) || (data.status !== "draft" && data.status !== "applied" && data.status !== "undone")) {
    throw new Error("invalid_stamp_batch_response");
  }
  const items = list(data.items).flatMap((item): StampBatchItem[] => {
    const row = raw(item);
    const recordId = str(row.recordId);
    const status = row.status;
    if (!isType(row.type) || !recordId || (status !== "proposed" && status !== "excluded" && status !== "applied" && status !== "changed" && status !== "undone" && status !== "kept")) {
      throw new Error("invalid_stamp_item_response");
    }
    const amountCents = typeof row.amountCents === "number" && Number.isSafeInteger(row.amountCents) ? row.amountCents : null;
    return [{ type: row.type, recordId, familyId: str(row.familyId) ?? recordId, yardId: str(row.proposedYardId), status, amountCents }];
  });
  return {
    id,
    mode: data.mode === "manual" ? "manual" : "certain",
    status: data.status,
    appliedAt: str(data.appliedAt),
    manualReason: str(data.manualReason),
    amounts: toAmounts(data.amountsByType, items),
    items,
  };
}

// ── Registros sem pátio ──────────────────────────────────────────────────────────────────────────

function titleRecord(title: FinancialTitle): StampRecord {
  const source = getTitleSourceLabel(title.sourceType);
  const hint = title.workOrderId
    ? "Veio de um chamado, mas a origem não prova o pátio."
    : source === "Quitação de pátio"
      ? "Veio de uma quitação de pátio, mas a origem não prova qual."
      : "Sem indício do pátio: decida pelo documento.";
  return { type: "title", recordId: title.id, person: title.partyName, amount: title.amount, date: title.dueDate, accountId: title.accountId, document: title.document, titleId: null, hint };
}

function entryRecord(entry: FinancialEntry): StampRecord {
  const hint = entry.titleId
    ? "É o pagamento de um título: o título e o pagamento ficam no mesmo pátio."
    : entry.reversalOf
      ? "É o estorno de outro lançamento: os dois ficam no mesmo pátio."
      : "Sem indício do pátio: decida pela conta e pela descrição.";
  return { type: "entry", recordId: entry.id, person: entry.description, amount: entry.amount, date: entry.occurredAt, accountId: entry.accountId, document: null, titleId: entry.titleId, hint };
}

function chequeRecord(cheque: Cheque): StampRecord {
  return { type: "cheque", recordId: cheque.id, person: cheque.bank || null, amount: cheque.amount, date: cheque.dueDate, accountId: cheque.accountId, document: cheque.chequeNumber, titleId: cheque.titleId, hint: cheque.titleId ? "É o cheque de um título: o título e o cheque ficam no mesmo pátio." : "Sem indício do pátio: decida pela conta e pelo número do cheque." };
}

/** Um registro pelo tipo e pelo id: a fila e os lotes só trazem a referência. */
export async function getStampRecord(context: YardStampsApiContext, ref: StampRecordRef): Promise<StampRecord | null> {
  if (ref.type === "cheque") return chequeRecord(await getCheque(context, ref.recordId));
  const body = raw(await apiRequest<unknown>(`${ref.type === "title" ? "/financial-titles" : "/financial-entries"}/${encodeURIComponent(ref.recordId)}`, context));
  const item = body.data ?? body;
  if (ref.type === "title") {
    const title = adaptFinancialTitleResponse(item);
    return title && titleRecord(title);
  }
  const entry = adaptFinancialEntryResponse(item);
  return entry && entryRecord(entry);
}

// ── Erros ────────────────────────────────────────────────────────────────────────────────────────

export function stampErrorReason(error: unknown): string | null {
  return str(raw(error).reason) ?? (error instanceof Error ? str((error as { reason?: unknown }).reason) : null);
}

const MESSAGES: Readonly<Record<string, string>> = {
  batch_outdated: "Os registros mudaram depois da simulação. Nada foi gravado; simule de novo.",
  stamp_conflict: "Outra pessoa mexeu nestes registros ao mesmo tempo. Nada foi gravado; simule de novo.",
  manual_family_incomplete: "Enquanto você conferia, apareceu um registro ligado a estes. Nada foi gravado; decida de novo com a lista atualizada.",
  batch_already_applied: "Este lote já foi aplicado.",
  batch_not_draft: "Este lote já mudou de situação. Atualize a lista e confira.",
  batch_not_found: "O lote não foi encontrado.",
  account_not_linked_to_yard: "A conta de um ou mais registros não recebe deste pátio. Nada foi gravado.",
  family_yard_mismatch: "Há registros ligados entre si que precisam ir juntos para o mesmo pátio. Selecione o título com os pagamentos dele.",
  too_many_families: "São mais de 100 conjuntos de registros, e cada lote aceita até 100. Nada foi gravado.",
  yard_stamp_timeout: "O servidor demorou demais. Tente de novo: o que já foi marcado não se repete.",
  undo_reason_required: "Escreva o motivo, com pelo menos 10 letras.",
  organization_scope_required: "Só quem vê a organização inteira pode usar esta tela.",
  manual_reason_required: "Escreva o motivo, de 10 a 1.000 letras, em uma linha só.",
  idempotency_conflict: "Este pedido já tinha sido feito com outros dados. Confira de novo.",
};

export function stampErrorMessage(error: unknown): string {
  const known = MESSAGES[stampErrorReason(error) ?? ""];
  if (known) return known;
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 403) return "Seu perfil não pode fazer isso. Nada foi gravado.";
  return "Não foi possível confirmar com o servidor. Tente de novo: o que já foi marcado não se repete.";
}

/** Outra pessoa ou outra aba mudou os dados: a tela larga o que tinha e relê tudo do servidor. */
export function isStampConflict(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 409 || stampErrorReason(error) === "batch_not_found";
}

// ── Pessoa (filtro) ──────────────────────────────────────────────────────────────────────────────

export type PersonOption = { readonly id: string; readonly name: string; readonly kind: "Cliente" | "Fornecedor"; readonly document: string | null };
export const PERSON_SEARCH_LIMIT = 20;

/** Busca no cadastro quem pode estar no título: clientes e fornecedores, conforme o que o perfil pode ler. */
export async function searchPeople(
  context: YardStampsApiContext,
  search: string,
  allowed: { readonly customers: boolean; readonly suppliers: boolean },
): Promise<{ readonly people: readonly PersonOption[]; readonly more: boolean; readonly unavailable: boolean }> {
  const filters = { search, isActive: "all" as const, limit: PERSON_SEARCH_LIMIT };
  const [customers, suppliers] = await Promise.all([
    allowed.customers ? listCustomersFromApi(context, filters) : null,
    allowed.suppliers ? listSuppliersFromApi(context, filters) : null,
  ]);
  const unavailable = customers?.source === "fallback" || suppliers?.source === "fallback";
  const option = (kind: PersonOption["kind"]) => (item: { readonly id: string; readonly name: string; readonly document: string | null }) => ({ id: item.id, name: item.name, kind, document: item.document });
  return {
    people: [...(customers?.source === "fallback" ? [] : customers?.items ?? []).map(option("Cliente")), ...(suppliers?.source === "fallback" ? [] : suppliers?.items ?? []).map(option("Fornecedor"))],
    unavailable,
    more: (customers?.pagination.total ?? 0) > PERSON_SEARCH_LIMIT || (suppliers?.pagination.total ?? 0) > PERSON_SEARCH_LIMIT,
  };
}
