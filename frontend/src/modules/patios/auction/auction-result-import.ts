import { ApiError, apiRequest } from "../../../services/api/client";
import { auctionActionErrorMessage } from "./auction.adapter";
import { AuctionActionError } from "./auction.service";
import type { AuctionApiContext, EventLotResultInput } from "./auction.types";

export const RESULT_FILE_MAX_BYTES = 1_048_576;
export class ResultFileError extends Error {}
export type ResultFileLine = {
  readonly row: number;
  readonly outcome: string;
  readonly round: string;
  readonly amount: string;
  readonly issue: string | null;
};
export type ResultFilePreview = {
  readonly name: string;
  readonly content: string;
  readonly lines: readonly ResultFileLine[];
  readonly hasReturn: boolean;
};
export type ResultImportReceipt = {
  readonly total: number;
  readonly applied: number;
  readonly replayed: number;
  readonly rejected: number;
  readonly pending: number;
  readonly repeatedFile: boolean;
  readonly interrupted: boolean;
  readonly rows: readonly { readonly row: number; readonly label: string; readonly message: string | null }[];
};

// Prévia estrutural do mesmo CSV de result-import: BOM, vírgula/ponto e vírgula,
// aspas escapadas e quebra de linha dentro do campo. A decisão de negócio é do servidor.
function records(content: string, delimiter: string) {
  const rows: { cells: string[]; closed: boolean }[] = [];
  let cells: string[] = [], cell = "", quoted = false;
  const input = content.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '"' && quoted && input[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) { cells.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && input[i + 1] === "\n") i++;
      rows.push({ cells: [...cells, cell], closed: true }); cells = []; cell = "";
    } else cell += char;
  }
  rows.push({ cells: [...cells, cell], closed: !quoted });
  return rows.filter((row) => !row.closed || row.cells.length > 1 || row.cells[0]?.trim());
}

export function previewResultFile(name: string, content: string): ResultFilePreview {
  if (new TextEncoder().encode(content).length > RESULT_FILE_MAX_BYTES) throw new ResultFileError("O arquivo deve ter até 1 MB. Divida-o em arquivos menores.");
  let rows = records(content, ",");
  if (rows[0]?.cells.length === 1 && rows[0].cells[0]?.includes(";")) rows = records(content, ";");
  const header = rows[0];
  const columns = header?.closed ? header.cells.map((cell) => cell.trim()) : [];
  if (!columns.includes("outcome") || !columns.includes("round_number")) throw new ResultFileError("O cabeçalho deve informar resultado e rodada no formato do arquivo de resultados.");
  if (rows.length < 2) throw new ResultFileError("O arquivo não contém resultados para conferir.");
  const lines = rows.slice(1).map(({ cells, closed }, index): ResultFileLine => {
    const value = (key: string) => (cells[columns.indexOf(key)] ?? "").trim();
    const outcome = value("outcome");
    const round = value("round_number");
    const issue = !closed ? "Campo com aspas não fechadas." : cells.length !== columns.length ? "Quantidade de campos diferente do cabeçalho."
      : !["SOLD", "DESERTED", "NO_PAYMENT"].includes(outcome) ? "Resultado não reconhecido."
      : !Number.isInteger(Number(round)) || Number(round) < 1 ? "Rodada inválida."
      : !value("lot_id") && !value("process_id") ? "Veículo ou lote não informado." : null;
    return { row: index + 2, outcome, round, amount: value("sold_amount"), issue };
  });
  return { name: name.replace(/^.*[\\/]/, ""), content, lines, hasReturn: lines.some((line) => line.outcome === "DESERTED" || line.outcome === "NO_PAYMENT") };
}

export function resultOutcomeLabel(outcome: string): string {
  return ({ SOLD: "Arrematado", DESERTED: "Deserto", NO_PAYMENT: "Sem pagamento" } as Record<string, string>)[outcome] ?? "Não reconhecido";
}

const LINE_MESSAGES: Readonly<Record<string, string>> = {
  CSV_INVALID_QUOTES: "Campo com aspas não fechadas.", CSV_COLUMN_COUNT: "Quantidade de campos diferente do cabeçalho.",
  OUTCOME_INVALID: "Resultado não reconhecido.", ROUND_INVALID: "Rodada inválida.", PROCESS_MISSING: "Veículo ou lote não informado.",
  LOT_NOT_IN_EVENT: "O veículo não está no lote ativo deste leilão.", LOT_NOT_FOUND: "Lote não encontrado neste leilão.",
  LOT_PROCESS_MISMATCH: "O lote e o veículo informados não correspondem.", RESULT_DIFFERS: "O resultado difere do já registrado. Confira a venda antes de continuar.",
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function resultLineMessage(row: Record<string, unknown>, status: number): string {
  if ((row.code === "RESULT_DIFFERS" || row.code === "auction_result_differs") && typeof row.reason === "string" && row.reason.trim()) return row.reason;
  return LINE_MESSAGES[String(row.code)] ?? auctionActionErrorMessage(typeof row.code === "string" ? row.code.toLowerCase() : null, status);
}

function boundedSignal(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
}

export function adaptResultImportReceipt(value: unknown): ResultImportReceipt {
  const data = record(record(value).data);
  const counts = [data.row_count, data.applied_count, data.replayed_count, data.rejected_count];
  const labels: Readonly<Record<string, string>> = { APPLIED: "Registrado", REPLAYED: "Já registrado", REJECTED: "Recusado", INTERRUPTED: "A conferir", PENDING: "A conferir" };
  if (!counts.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0) || !Array.isArray(data.rows)) throw new Error("Não foi possível ler o recibo. Confira os veículos antes de reenviar o arquivo.");
  const [total, applied, replayed, rejected] = counts as number[];
  const rows = data.rows.map((value) => {
    const row = record(value);
    if (typeof row.row !== "number" || !Number.isSafeInteger(row.row) || row.row < 2 || typeof row.status !== "string" || !labels[row.status]) throw new Error("Não foi possível ler o recibo. Confira os veículos antes de reenviar o arquivo.");
    const message = row.status === "REJECTED" || row.status === "INTERRUPTED" || row.status === "PENDING"
      ? resultLineMessage(row, 422) : null;
    return { row: row.row, label: labels[row.status]!, message };
  });
  if (applied! + replayed! + rejected! > total! || rows.length !== total || new Set(rows.map((r) => r.row)).size !== rows.length) throw new Error("O recibo está incompleto. Confira os veículos antes de reenviar o arquivo.");
  return { total: total!, applied: applied!, replayed: replayed!, rejected: rejected!, pending: total! - applied! - replayed! - rejected!, repeatedFile: data.created === false, interrupted: data.status === "INTERRUPTED", rows };
}

export async function importResultFile(context: AuctionApiContext, eventId: string, file: ResultFilePreview, signal: AbortSignal): Promise<ResultImportReceipt> {
  let interrupted: ResultImportReceipt | undefined;
  const requestSignal = boundedSignal(signal);
  try {
    return adaptResultImportReceipt(await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/result-import`, {
      ...context, method: "POST", signal: requestSignal, body: { file_name: file.name, content: file.content },
      onErrorResponse: async (response) => {
        if (response.status !== 500) return;
        const envelope: unknown = await response.json();
        if (record(record(envelope).data).status === "INTERRUPTED") interrupted = adaptResultImportReceipt(envelope);
      },
    }));
  } catch (error) {
    if (interrupted && !requestSignal.aborted) return interrupted;
    if (error instanceof ApiError) throw new AuctionActionError(error.status, error.reason ?? null);
    throw error;
  }
}

export type ResultImportHistoryPage = {
  readonly items: readonly { readonly id: string; readonly createdAt: string; readonly label: string; readonly total: number; readonly applied: number; readonly replayed: number; readonly rejected: number }[];
  readonly hasMore: boolean;
};

export async function listResultImportHistory(context: AuctionApiContext, eventId: string, page: number, signal: AbortSignal): Promise<ResultImportHistoryPage> {
  const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/result-imports?limit=20&offset=${page * 20}`, { ...context, signal: boundedSignal(signal) });
  const data = record(record(response).data);
  const statuses: Readonly<Record<string, string>> = { COMPLETE: "Concluída", PARTIAL: "Com linhas recusadas", PROCESSING: "Em processamento", INTERRUPTED: "Interrompida; conferir os resultados" };
  if (!Array.isArray(data.items) || typeof data.has_more !== "boolean") throw new Error("history_invalid");
  const items = data.items.map((value) => {
    const row = record(value);
    const counts = [row.row_count, row.applied_count, row.replayed_count, row.rejected_count];
    if (typeof row.id !== "string" || typeof row.created_at !== "string" || !Number.isFinite(Date.parse(row.created_at)) || typeof row.status !== "string" || !statuses[row.status] || !counts.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) throw new Error("history_invalid");
    return { id: row.id, createdAt: row.created_at, label: statuses[row.status]!, total: row.row_count as number,
      applied: row.applied_count as number, replayed: row.replayed_count as number, rejected: row.rejected_count as number };
  });
  return { items, hasMore: data.has_more };
}

export type BatchResultLine = Omit<EventLotResultInput, "clientActionId"> & { readonly vehicleLabel: string };
export type BatchResultReceipt = {
  readonly accepted: number;
  readonly rejected: number;
  readonly rows: readonly { readonly row: number; readonly vehicleLabel: string; readonly label: string; readonly message: string | null }[];
};

export async function recordResultBatch(context: AuctionApiContext, eventId: string, lines: readonly BatchResultLine[], clientActionId: string, signal: AbortSignal): Promise<BatchResultReceipt> {
  try {
    const response = await apiRequest<unknown>(`/auction-events/${encodeURIComponent(eventId)}/results`, {
      ...context, method: "POST", signal: boundedSignal(signal), body: { client_action_id: clientActionId, results: lines.map((line) => ({
        lot_id: line.lotId, outcome: line.outcome, round_number: line.roundNumber,
        winner_ref: line.winnerRef, sold_amount: line.soldAmount, sale_note_reference: line.saleNoteReference,
      })) },
    });
    const data = record(record(response).data);
    const invalid = () => new Error("Não foi possível confirmar o recibo dos resultados.");
    if (!Array.isArray(data.rows) || data.rows.length !== lines.length) throw invalid();
    const rows = data.rows.map((value) => {
      const row = record(value);
      if (typeof row.row !== "number" || !Number.isSafeInteger(row.row) || row.row < 1 || row.row > lines.length) throw invalid();
      const rejected = typeof row.code === "string" && row.code.length > 0;
      if (!rejected && typeof row.created !== "boolean") throw invalid();
      return { row: row.row, vehicleLabel: lines[row.row - 1]!.vehicleLabel,
        label: rejected ? "Recusado" : row.created === false ? "Já registrado" : "Registrado",
        message: rejected ? resultLineMessage(row, 409) : null };
    });
    const rejected = rows.filter((row) => row.label === "Recusado").length;
    if (new Set(rows.map((row) => row.row)).size !== rows.length || data.applied_count !== lines.length - rejected || data.failed_count !== rejected) throw invalid();
    return { accepted: lines.length - rejected, rejected, rows: rows.sort((a, b) => a.row - b.row) };
  } catch (error) {
    if (error instanceof ApiError) throw new AuctionActionError(error.status, error.reason ?? null);
    throw error;
  }
}
