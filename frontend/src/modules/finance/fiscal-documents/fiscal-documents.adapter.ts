import {
  FISCAL_DOCUMENT_STATUSES,
  FISCAL_RECIPIENT_ROLES,
  type FiscalActionResult,
  type FiscalDaily,
  type FiscalDailyTotals,
  type FiscalDocument,
  type FiscalDocumentCapabilities,
  type FiscalDocumentDetail,
  type FiscalDocumentsPage,
  type FiscalDocumentStatus,
  type FiscalRecipientRole,
  type FiscalReport,
  type NfseEligibility,
} from "./fiscal-documents.types";

// B-NFSE-TELA (F2) — adaptador defensivo: o corpo do servidor é `unknown` até provar a forma. Dinheiro só passa se for
// string decimal canônica (o servidor nunca manda `Number`; um número cru aqui é contrato quebrado e vira erro, não um
// valor arredondado). Campo fora da allowlist é ignorado: a tela só conhece o que está tipado.
// R-E2E-JWT: TypeScript puro (sem React), para o teste de contrato chamar no job `backend`.

const CANONICAL_AMOUNT = /^-?\d+\.\d{2}$/;

export class FiscalContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FiscalContractError";
  }
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new FiscalContractError(`${what} inválido`);
  return value as Record<string, unknown>;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0) throw new FiscalContractError(`${what} inválido`);
  return value;
}

function optStr(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function int(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new FiscalContractError(`${what} inválido`);
  return value;
}

export function adaptAmount(value: unknown, what = "valor"): string {
  if (typeof value !== "string" || !CANONICAL_AMOUNT.test(value)) throw new FiscalContractError(`${what} não é decimal canônico`);
  return value;
}

export function adaptStatus(value: unknown): FiscalDocumentStatus {
  if (typeof value === "string" && (FISCAL_DOCUMENT_STATUSES as readonly string[]).includes(value)) return value as FiscalDocumentStatus;
  throw new FiscalContractError("situação da nota inválida");
}

function adaptRole(value: unknown): FiscalRecipientRole | null {
  return typeof value === "string" && (FISCAL_RECIPIENT_ROLES as readonly string[]).includes(value) ? (value as FiscalRecipientRole) : null;
}

/** Um item da lista global. */
export function adaptFiscalDocument(raw: unknown): FiscalDocument {
  const item = record(raw, "nota");
  return {
    id: str(item.id, "id"),
    processId: str(item.processId, "processo"),
    chargeId: str(item.chargeId, "serviço"),
    yardId: str(item.yardId, "pátio"),
    documentType: str(item.documentType, "tipo"),
    status: adaptStatus(item.status),
    isStuck: item.isStuck === true,
    totalAmount: adaptAmount(item.totalAmount),
    currency: optStr(item.currency) ?? "BRL",
    recipientRole: adaptRole(item.recipientRole),
    number: optStr(item.number),
    issuedAt: optStr(item.issuedAt),
    plate: optStr(item.plate),
    partyName: optStr(item.partyName),
  };
}

function cents(value: unknown, what: string): number {
  if (!Number.isSafeInteger(value)) throw new FiscalContractError(`${what} não está em centavos`);
  return value as number;
}

/** Valida a integridade da lista e mantém o total em centavos calculado no servidor. */
export function adaptFiscalReport(body: unknown): FiscalReport {
  const data = record(unwrap(body), "relatório");
  if (!Array.isArray(data.items)) throw new FiscalContractError("itens inválidos");
  const items = data.items.map((raw) => ({ ...adaptFiscalDocument(raw), amountCents: cents((raw as Record<string, unknown>).amount_cents, "valor") }));
  const totalItems = int(data.total_items, "total de itens");
  const totalAmountCents = cents(data.total_amount_cents, "total");
  if (items.length !== totalItems) throw new FiscalContractError("o relatório não fecha com o total de itens");
  return { generatedAt: str(data.generated_at, "data do relatório"), items, totalItems, totalAmountCents };
}

function adaptDailyTotals(raw: Record<string, unknown>): FiscalDailyTotals {
  return { totalItems: int(raw.total_items, "quantidade"), totalAmountCents: cents(raw.total_amount_cents, "total") };
}

export function adaptFiscalDaily(body: unknown): FiscalDaily {
  const data = record(unwrap(body), "emissões por dia");
  const previous = record(data.previous, "período anterior");
  if (!Array.isArray(data.days)) throw new FiscalContractError("dias inválidos");
  return {
    from: str(data.from, "início"),
    to: str(data.to, "fim"),
    ...adaptDailyTotals(data),
    days: data.days.map((raw) => {
      const day = record(raw, "dia");
      return { date: str(day.date, "dia"), ...adaptDailyTotals(day) };
    }),
    previous: { from: str(previous.from, "início"), to: str(previous.to, "fim"), ...adaptDailyTotals(previous) },
  };
}

function unwrap(body: unknown): unknown {
  const outer = record(body, "resposta");
  return "data" in outer ? outer.data : outer;
}

/** `{ data: { items, summary, pagination } }` → página tipada. */
export function adaptFiscalDocumentsPage(body: unknown): FiscalDocumentsPage {
  const data = record(unwrap(body), "página");
  if (!Array.isArray(data.items)) throw new FiscalContractError("itens inválidos");
  const summary = record(data.summary, "resumo");
  const byStatusRaw = record(summary.byStatus, "contagem por situação");
  const byStatus = Object.fromEntries(FISCAL_DOCUMENT_STATUSES.map((status) => [status, int(byStatusRaw[status] ?? 0, status)])) as Record<FiscalDocumentStatus, number>;
  const filtered = data.filteredSummary === undefined ? null : record(data.filteredSummary, "resumo filtrado");
  const filteredByStatus = filtered && record(filtered.byStatus, "situações filtradas");
  const pagination = record(data.pagination, "paginação");
  return {
    items: data.items.map(adaptFiscalDocument),
    summary: {
      total: int(summary.total, "total"),
      byStatus,
      stuck: int(summary.stuck, "paradas"),
      totalAmount: adaptAmount(summary.totalAmount, "valor total"),
    },
    filteredSummary: filtered && filteredByStatus && {
      byStatus: Object.fromEntries(FISCAL_DOCUMENT_STATUSES.map((status) => {
        const totals = record(filteredByStatus[status], status);
        return [status, { count: int(totals.count, status), totalAmount: adaptAmount(totals.totalAmount, status) }];
      })) as NonNullable<FiscalDocumentsPage["filteredSummary"]>["byStatus"],
      stuck: int(filtered.stuck, "paradas no recorte"),
    },
    pagination: {
      page: int(pagination.page, "página"),
      pageSize: int(pagination.pageSize, "tamanho da página"),
      totalItems: int(pagination.totalItems, "total de itens"),
      totalPages: int(pagination.totalPages, "total de páginas"),
    },
    totalAmountCents: data.total_amount_cents === undefined ? null : cents(data.total_amount_cents, "total"),
  };
}

/** `capabilities` do detalhe: só vale se vier um objeto com os três booleanos; qualquer outra forma = sem botões. */
function adaptCapabilities(value: unknown): FiscalDocumentCapabilities | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.canRefresh !== "boolean" || typeof raw.canCancel !== "boolean" || typeof raw.canArchive !== "boolean") return null;
  return { canRefresh: raw.canRefresh, canCancel: raw.canCancel, canArchive: raw.canArchive };
}

/** `GET /fiscal/documents/:id` → detalhe. */
export function adaptFiscalDocumentDetail(body: unknown): FiscalDocumentDetail {
  const data = record(unwrap(body), "nota");
  const origin = data.origin == null ? null : record(data.origin, "origem");
  return {
    ...(origin && {
      origin: {
        processId: str(origin.processId, "processo da origem"),
        yardId: str(origin.yardId, "pátio da origem"),
        serviceDescription: optStr(origin.serviceDescription),
      },
    }),
    id: str(data.id, "id"),
    status: adaptStatus(data.status),
    totalAmount: adaptAmount(data.totalAmount),
    recipientRole: adaptRole(data.recipientRole),
    number: optStr(data.number),
    issuedAt: optStr(data.issuedAt),
    confirmedAt: optStr(data.confirmedAt),
    cancelledAt: optStr(data.cancelledAt),
    rejectionMessage: optStr(data.rejectionMessage),
    cancelReason: optStr(data.cancelReason),
    archivedAt: optStr(data.archivedAt),
    capabilities: adaptCapabilities(data.capabilities),
  };
}

/** Resposta 200 da prévia. A pendente vem como recusa (422) e é o serviço que a reconhece. */
export function adaptNfseEligibility(body: unknown): NfseEligibility {
  const data = record(unwrap(body), "prévia da nota");
  const canManageSelectedYard = data.canManageSelectedYard === true;
  if (data.status === "ready") return { status: "ready", canManageSelectedYard };
  if (data.status === "reserved") {
    const document = record(data.document, "nota da prévia");
    return { status: "reserved", canManageSelectedYard, document: { id: str(document.id, "id"), status: adaptStatus(document.status) } };
  }
  throw new FiscalContractError("situação da prévia inválida");
}

/** `POST …/refresh|cancel|archive` → a situação gravada. Nunca lê `capabilities` (vêm sempre falsas nesta resposta). */
export function adaptFiscalActionResult(body: unknown): FiscalActionResult {
  const data = record(unwrap(body), "resposta da ação");
  return { id: str(data.id, "id"), status: adaptStatus(data.status), cancelReason: optStr(data.cancelReason) };
}

/** `POST …/nfse` → a nota que o servidor gravou (id + situação). */
export function adaptIssuedDocument(body: unknown): { readonly id: string; readonly status: FiscalDocumentStatus } {
  const data = record(unwrap(body), "nota emitida");
  return { id: str(data.id, "id"), status: adaptStatus(data.status) };
}

/** `GET /impound-processes/:id/nfse` → o fechamento do processo, somado no servidor (B-LEG-M07-02, 02c). */
export type NfseProcessTotals = {
  readonly withNote: number;
  readonly withNoteTotal: string;
  readonly suggestedRecipient?: "OWNER" | "DRIVER";
  readonly releasePendingChargeIds?: readonly string[];
  /** `null` quando o servidor não fecha "com nota + sem nota = quitado": a tela então não afirma o quitado. */
  readonly settledTotal: string | null;
};

export function adaptNfseProcessTotals(body: unknown): NfseProcessTotals {
  const data = record(unwrap(body), "notas do processo");
  if (!Array.isArray(data.lines)) throw new FiscalContractError("notas do processo inválidas");
  const recipients = Array.isArray(data.recipients)
    ? data.recipients.map((recipient) => record(recipient, "tomador da nota"))
    : [];
  const isPresent = (role: FiscalRecipientRole) =>
    recipients.some((recipient) => recipient.role === role && recipient.present === true);
  const suggestedRecipient = isPresent("OWNER") ? "OWNER" : isPresent("DRIVER") ? "DRIVER" : undefined;
  const lines = data.lines.map((line) => record(line, "linha da nota"));
  const releasePendingChargeIds = lines.filter((line) => line.releasePending === true)
    .map((line) => str(line.chargeId, "encargo a emitir"));
  return {
    // Contado no servidor, com a mesma regra do valor. Resposta sem o número: a tela não afirma nenhum.
    withNote: typeof data.withNoteCount === "number" ? data.withNoteCount : 0,
    ...(suggestedRecipient ? { suggestedRecipient } : {}),
    ...(releasePendingChargeIds.length ? { releasePendingChargeIds } : {}),
    withNoteTotal: str(data.withNoteTotal, "total com nota"),
    settledTotal: data.reconciled === true ? str(data.settledTotal, "total quitado") : null,
  };
}

/** Resumo fiscal de um processo na lista de Processos: só "tem nota que abre" e "tem nota em andamento". */
export type FiscalProcessSummary = { readonly processId: string; readonly hasNfse: boolean; readonly canOpen: boolean };

/** `GET /fiscal/process-summaries` → `{ data: [{ processId, documentTypes, canOpen }] }`. */
export function adaptFiscalProcessSummaries(body: unknown): readonly FiscalProcessSummary[] {
  const data = unwrap(body);
  if (!Array.isArray(data)) throw new FiscalContractError("resumo fiscal inválido");
  return data.map((raw) => {
    const item = record(raw, "resumo fiscal");
    const types = Array.isArray(item.documentTypes) ? item.documentTypes : [];
    return { processId: str(item.processId, "processo"), hasNfse: types.includes("NFSE"), canOpen: item.canOpen === true };
  });
}
