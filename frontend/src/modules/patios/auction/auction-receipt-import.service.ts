import { ApiError, apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";

export type ReceiptImportInput = { readonly plate: string; readonly ar_number: string; readonly returned_at: string; readonly result: string; readonly note?: string };
export type ReceiptImportRow = { readonly line: number; readonly plate: string; readonly arNumber: string; readonly returnedAt: string; readonly result: string; readonly note: string; readonly status: "APPLIED" | "REPLAYED" | "WAITING"; readonly reason: string | null };
export type ReceiptImportBatch = { readonly id: string; readonly clientActionId: string; readonly createdAt: string; readonly rows: readonly ReceiptImportRow[]; readonly interrupted?: boolean };
export type ReceiptImportRecent = { readonly id: string; readonly createdAt: string; readonly waiting: number };
const path = "/auction-receipt-imports";
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const invalid = () => new Error("Não foi possível ler o processamento. Tente novamente.");
function batchOf(value: unknown): ReceiptImportBatch {
  const data = object(object(value)?.data);
  if (!data || typeof data.id !== "string" || typeof data.clientActionId !== "string" || typeof data.createdAt !== "string" || !Array.isArray(data.rows)) throw invalid();
  const rows = data.rows.map((item: unknown): ReceiptImportRow => {
    const row = object(item);
    if (!row || typeof row.line !== "number" || !Number.isInteger(row.line) || typeof row.plate !== "string" || typeof row.arNumber !== "string" || typeof row.returnedAt !== "string" || typeof row.result !== "string" || typeof row.note !== "string" || (row.status !== "APPLIED" && row.status !== "REPLAYED" && row.status !== "WAITING") || (row.reason !== null && typeof row.reason !== "string")) throw invalid();
    return { line: row.line, plate: row.plate, arNumber: row.arNumber, returnedAt: row.returnedAt, result: row.result, note: row.note, status: row.status, reason: row.reason };
  });
  return { id: data.id, clientActionId: data.clientActionId, createdAt: data.createdAt, rows, interrupted: data.interrupted === true };
}
function actionError(error: unknown): never {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) throw new Error("Você não tem permissão para registrar os avisos de recebimento.");
    if (error.status === 409) throw new Error("Este envio já foi usado para outro conteúdo. Inicie um novo processamento.");
    if (error.status === 422) throw new Error("Confira os dados: são permitidas de 1 a 200 linhas.");
  }
  throw new Error("Não foi possível confirmar o processamento. Consulte os últimos envios antes de repetir.");
}
export async function submitReceiptImport(context: AuctionApiContext, clientActionId: string, rows: readonly ReceiptImportInput[]) {
  try { return batchOf(await apiRequest<unknown>(path, { ...context, method: "POST", body: { client_action_id: clientActionId, rows } })); }
  catch (error) { actionError(error); }
}
export async function getReceiptImport(context: AuctionApiContext, id: string) {
  try { return batchOf(await apiRequest<unknown>(`${path}/${encodeURIComponent(id)}`, context)); }
  catch (error) { actionError(error); }
}
export async function listReceiptImports(context: AuctionApiContext): Promise<readonly ReceiptImportRecent[]> {
  try {
    const data = object(await apiRequest<unknown>(path, context))?.data;
    if (!Array.isArray(data)) throw invalid();
    return data.map((item: unknown) => {
      const row = object(item);
      if (!row || typeof row.id !== "string" || typeof row.createdAt !== "string" || typeof row.waiting !== "number" || !Number.isInteger(row.waiting) || row.waiting < 0) throw invalid();
      return { id: row.id, createdAt: row.createdAt, waiting: row.waiting };
    });
  } catch (error) { actionError(error); }
}

const RESULTS: Record<string, string> = { entregue: "DELIVERED", recusado: "REFUSED", ausente: "ABSENT", "endereço incorreto": "WRONG_ADDRESS", "endereco incorreto": "WRONG_ADDRESS", outro: "OTHER" };
export function pastedReceiptRows(text: string): ReceiptImportInput[] {
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const [plate = "", ar_number = "", date = "", result = "", ...note] = line.split(line.includes("\t") ? "\t" : ";").map((cell) => cell.trim());
    const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date);
    const day = parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : date;
    return { plate, ar_number, returned_at: /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T12:00:00-03:00` : day, result: RESULTS[result.toLocaleLowerCase("pt-BR")] ?? result.toUpperCase(), note: note.join("; ") };
  });
}
const RECEIPT_REASONS: Readonly<Record<string, string>> = { receipt_pending: "Aguardando processamento. Retome para conferir esta linha.", receipt_input_invalid: "Confira a placa, o número do AR, a data e o resultado. Outro resultado exige observação.", receipt_not_matched: "Nenhum envio do proprietário foi localizado com essa placa e esse AR no seu alcance.", receipt_ambiguous: "Mais de um envio corresponde aos dados. Confira o processo e corrija a identificação.", receipt_before_dispatch: "A data do recebimento é anterior ao envio.", receipt_return_differs: "Já existe outro retorno para esse envio. Confira a divergência no processo." };
export const receiptRowReason = (reason: string | null): string => RECEIPT_REASONS[reason ?? ""] ?? "Confira o registro no processo antes de tentar novamente.";
