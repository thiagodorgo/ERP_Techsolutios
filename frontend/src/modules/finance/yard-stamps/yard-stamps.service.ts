import { apiData, apiRequest } from "../../../services/api/client";
import { getCheque } from "../cheques/cheques.service";
import type { Cheque } from "../cheques/cheques.types";
import { adaptFinancialEntryResponse } from "../entries/financial-entries.adapter";
import type { FinancialEntry } from "../entries/financial-entries.types";
import { adaptFinancialTitleResponse, getTitleSourceLabel } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";
import type {
  ApplyResult,
  PendingCursor,
  PendingRecordsPage,
  PendingSource,
  PendingTotal,
  StampBatch,
  StampBatchItem,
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
// decide o que dizer pelo `reason`. Nenhuma soma de dinheiro nasce aqui: a soma por tipo vem pronta do servidor.

const BASE = "/financial-yard-stamps";
const PAGE = 100;
/** Quantas páginas de cada lista um pedido lê, no máximo, antes de devolver o que achou. */
const MAX_ROUNDS = 5;
const ENOUGH = 20;

type Raw = Record<string, unknown>;
const raw = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const int = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const isType = (value: unknown): value is StampRecordType => value === "title" || value === "entry" || value === "cheque";

export const recordKey = (ref: StampRecordRef) => `${ref.type}:${ref.recordId}`;

export async function getPendingTotals(context: YardStampsApiContext): Promise<readonly PendingTotal[]> {
  const data = await apiData<unknown>(`${BASE}/pending`, context);
  return list(data).flatMap((item) => {
    const row = raw(item);
    return isType(row.origin) ? [{ type: row.origin, count: int(row.count), amount: int(row.amountCents) / 100 }] : [];
  });
}

function toRefs(value: unknown): StampRecordRef[] {
  return list(value).flatMap((item) => {
    const row = raw(item);
    const recordId = str(row.recordId);
    return isType(row.type) && recordId ? [{ type: row.type, recordId }] : [];
  });
}

function toDraft(value: unknown): StampDraft {
  const data = raw(value);
  const batchId = str(data.batchId);
  if (!batchId) throw new Error("invalid_stamp_batch_response");
  const families = list(data.families).flatMap((item): StampFamily[] => {
    const row = raw(item);
    const familyId = str(row.familyId);
    const items = toRefs(row.items);
    if (!familyId || items.length === 0) return [];
    const cents = int(row.amountCents);
    return [
      {
        familyId,
        yardId: str(row.yardId),
        formerAccount: str(row.unlinkedAccountId) !== null,
        origin: row.origin as StampFamily["origin"],
        processId: str(raw(row.proof).processId),
        items,
        amount: cents === 0 ? null : cents / 100,
        accountId: str(row.accountId),
        occurredAt: str(row.occurredAt),
      },
    ];
  });
  return { batchId, families };
}

/** Simula: o servidor monta o lote com o que tem origem certa. Nenhum registro muda. */
export async function simulateCertain(context: YardStampsApiContext): Promise<StampDraft> {
  return toDraft(await apiData<unknown>(`${BASE}/batches`, { ...context, method: "POST", body: { mode: "certain" } }));
}

/** Simula a escolha à mão. `yardId` nulo = geral da empresa. O pagamento segue junto do título a que está ligado. */
export async function simulateManual(context: YardStampsApiContext, records: readonly StampRecord[], yardId: string | null): Promise<StampDraft> {
  const body = {
    mode: "manual",
    records: records.map((record) => ({ type: record.type, record_id: record.recordId, yard_id: yardId, family_id: record.titleId ?? record.recordId })),
  };
  return toDraft(await apiData<unknown>(`${BASE}/batches`, { ...context, method: "POST", body }));
}

export async function excludeFamilies(context: YardStampsApiContext, batchId: string, familyIds: readonly string[]): Promise<void> {
  await apiRequest<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}/exclude`, { ...context, method: "POST", body: { family_ids: familyIds } });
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

export async function getStampBatch(context: YardStampsApiContext, batchId: string): Promise<StampBatch> {
  const data = raw(await apiData<unknown>(`${BASE}/batches/${encodeURIComponent(batchId)}`, context));
  const id = str(data.id);
  if (!id) throw new Error("invalid_stamp_batch_response");
  return {
    id,
    mode: data.mode === "manual" ? "manual" : "certain",
    status: data.status === "applied" || data.status === "undone" ? data.status : "draft",
    appliedAt: str(data.appliedAt),
    items: list(data.items).flatMap((item): StampBatchItem[] => {
      const row = raw(item);
      const recordId = str(row.recordId);
      if (!isType(row.type) || !recordId) return [];
      return [{ type: row.type, recordId, familyId: str(row.familyId) ?? recordId, yardId: str(row.proposedYardId), status: row.status as StampBatchItem["status"] }];
    }),
  };
}

// ── Registros sem pátio ──────────────────────────────────────────────────────────────────────────

function titleRecord(title: FinancialTitle, yardId: string | null): StampRecord {
  const source = getTitleSourceLabel(title.sourceType);
  const hint = title.workOrderId
    ? "Veio de um chamado, mas a origem não prova o pátio."
    : source === "Quitação de pátio"
      ? "Veio de uma quitação de pátio, mas a origem não prova qual."
      : "Sem indício do pátio: decida pelo documento.";
  return { type: "title", recordId: title.id, yardId, person: title.partyName, amount: title.amount, date: title.dueDate, accountId: title.accountId, document: title.document, titleId: null, hint };
}

function entryRecord(entry: FinancialEntry, yardId: string | null): StampRecord {
  const hint = entry.titleId
    ? "É o pagamento de um título: o título e o pagamento ficam no mesmo pátio."
    : entry.reversalOf
      ? "É o estorno de outro lançamento: os dois ficam no mesmo pátio."
      : "Sem indício do pátio: decida pela conta e pela descrição.";
  return { type: "entry", recordId: entry.id, yardId, person: entry.description, amount: entry.amount, date: entry.occurredAt, accountId: entry.accountId, document: null, titleId: entry.titleId, hint };
}

function chequeRecord(cheque: Cheque): StampRecord {
  return { type: "cheque", recordId: cheque.id, yardId: null, person: cheque.bank, amount: cheque.amount, date: cheque.dueDate, accountId: cheque.accountId, document: cheque.chequeNumber, titleId: cheque.titleId, hint: "Cheque: decida pela conta e pelo número." };
}

const yardOf = (item: unknown): string | null => str(raw(item).yardId);

function readRecord(source: PendingSource, item: unknown): StampRecord | null {
  if (source === "entries") {
    const entry = adaptFinancialEntryResponse(item);
    return entry && entry.active ? entryRecord(entry, yardOf(item)) : null;
  }
  const title = adaptFinancialTitleResponse(item);
  return title && title.active ? titleRecord(title, yardOf(item)) : null;
}

const sourcePath = (source: PendingSource, offset: number) =>
  source === "entries" ? `/financial-entries?limit=${PAGE}&offset=${offset}` : `/financial-titles?direction=${source}&limit=${PAGE}&offset=${offset}`;

/**
 * Os títulos e lançamentos sem pátio a partir de `cursor`. O servidor não filtra "sem pátio" nas listas: a leitura anda
 * por páginas até achar o bastante ou acabar, e `next` diz de onde continuar.
 */
export async function listPendingRecords(context: YardStampsApiContext, cursor: PendingCursor): Promise<PendingRecordsPage> {
  const records: StampRecord[] = [];
  let next = cursor;
  for (let round = 0; round < MAX_ROUNDS && Object.keys(next).length > 0 && records.length < ENOUGH; round++) {
    const pages = await Promise.all(
      (Object.entries(next) as [PendingSource, number][]).map(async ([source, offset]) => {
        const body = raw(await apiRequest<unknown>(sourcePath(source, offset), context));
        const items = list(body.items ?? raw(body.data).items ?? body.data);
        return { source, offset, items };
      }),
    );
    const following: Partial<Record<PendingSource, number>> = {};
    for (const page of pages) {
      if (page.items.length === PAGE) following[page.source] = page.offset + PAGE;
      for (const item of page.items) {
        const record = readRecord(page.source, item);
        if (record && record.yardId === null) records.push(record);
      }
    }
    next = following;
  }
  return { records, next };
}

/** Um registro pelo tipo e pelo id, para completar pessoa, valor e data onde o lote só traz a referência. */
export async function getStampRecord(context: YardStampsApiContext, ref: StampRecordRef): Promise<StampRecord | null> {
  if (ref.type === "cheque") return chequeRecord(await getCheque(context, ref.recordId));
  const path = ref.type === "title" ? "/financial-titles" : "/financial-entries";
  const body = raw(await apiRequest<unknown>(`${path}/${encodeURIComponent(ref.recordId)}`, context));
  return readRecord(ref.type === "title" ? "receivable" : "entries", body.data ?? body);
}

// ── Erros ────────────────────────────────────────────────────────────────────────────────────────

export function stampErrorReason(error: unknown): string | null {
  return str(raw(error).reason) ?? (error instanceof Error ? str((error as { reason?: unknown }).reason) : null);
}

const MESSAGES: Readonly<Record<string, string>> = {
  batch_outdated: "Os registros mudaram depois da simulação. Nada foi gravado; simule de novo.",
  stamp_conflict: "Outra pessoa mexeu nestes registros ao mesmo tempo. Nada foi gravado; simule de novo.",
  batch_already_applied: "Este lote já foi aplicado.",
  batch_not_draft: "Este lote já mudou de situação. Atualize a lista e confira.",
  batch_not_found: "O lote não foi encontrado.",
  account_not_linked_to_yard: "A conta de um ou mais registros não recebe deste pátio. Nada foi gravado.",
  family_yard_mismatch: "Há registros ligados entre si que precisam ir juntos para o mesmo pátio. Selecione o título com os pagamentos dele.",
  too_many_families: "São mais de 100 conjuntos de registros, acima do que cabe em um lote. Nada foi gravado.",
  yard_stamp_timeout: "O servidor demorou demais. Tente de novo: o que já foi marcado não se repete.",
  undo_reason_required: "Escreva o motivo, com pelo menos 10 letras.",
  organization_scope_required: "Só quem vê a organização inteira pode usar esta tela.",
};

export function stampErrorMessage(error: unknown): string {
  const known = MESSAGES[stampErrorReason(error) ?? ""];
  if (known) return known;
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 403) return "Seu perfil não pode fazer isso. Nada foi gravado.";
  return "Não foi possível confirmar com o servidor. Tente de novo: o que já foi marcado não se repete.";
}

// ── Lotes conhecidos neste navegador ─────────────────────────────────────────────────────────────
// O servidor ainda não lista os lotes aplicados. A tela guarda só as referências, por organização e pessoa, e relê cada
// lote no servidor.

const STORE = "financeiro.sem-patio.lotes";
const MAX_KNOWN = 30;

export type KnownBatch = { readonly id: string; readonly reason: string | null };

export function readKnownBatches(scope: string): readonly KnownBatch[] {
  try {
    return list(JSON.parse(window.localStorage.getItem(`${STORE}.${scope}`) ?? "[]")).flatMap((item) => {
      const id = str(raw(item).id);
      return id ? [{ id, reason: str(raw(item).reason) }] : [];
    });
  } catch {
    return [];
  }
}

/** `reason` é o motivo da escolha à mão, que o servidor ainda não guarda. */
export function rememberBatch(scope: string, id: string, reason: string | null): void {
  const next = [{ id, reason }, ...readKnownBatches(scope).filter((known) => known.id !== id)].slice(0, MAX_KNOWN);
  try {
    window.localStorage.setItem(`${STORE}.${scope}`, JSON.stringify(next));
  } catch {
    // Sem espaço no navegador: o lote continua aplicado no servidor.
  }
}
