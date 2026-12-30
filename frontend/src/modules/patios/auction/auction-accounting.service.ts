import { ApiError, apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";

export type AccountingReceipt = { readonly id: string; readonly statementReference: string; readonly receivedCents: number; readonly debtBeforeCents: number; readonly remainingDebtCents: number; readonly receivedAt: string; readonly recordedAt: string; readonly note: string | null };
export type AccountingView = { readonly dueCents: number; readonly currency: string; readonly defaultReceivedOn: string; readonly accountConfigured: boolean; readonly canReceive: boolean; readonly receipts: readonly AccountingReceipt[] };
export type AccountingInput = { readonly client_action_id: string; readonly statement_reference: string; readonly received_cents: number; readonly received_at?: string; readonly note?: string };
const endpoint = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/auction/accounting`;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const cents = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const invalid = () => new Error("Não foi possível conferir os valores da prestação. Atualize a ficha.");

export function accountingError(error: unknown): string {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      permission_required: "Você não tem permissão para registrar a prestação de contas.",
      accounting_account_required: "Confira a conta financeira cadastrada no pátio.",
      accounting_amount_exceeds_debt: "O repasse informado supera a dívida pendente. Atualize a ficha e confira o valor.",
      accounting_reference_conflict: "Esta referência já foi registrada. Confira o histórico da prestação.",
      accounting_action_conflict: "Este envio já foi usado com outros dados. Confira o histórico antes de registrar outro repasse.",
      accounting_sale_required: "Confirme a venda efetiva antes de registrar a prestação.",
      accounting_payment_unconfirmed: "Confirme o pagamento da venda e a data do recebimento.",
      accounting_charges_pending: "Conclua a conferência das diárias da venda antes de receber.",
      accounting_input_invalid: "Confira a referência, o valor e a data do recebimento.",
      period_closed: "O período financeiro está fechado. Confira a data com o responsável pelo financeiro.",
    };
    return messages[error.reason ?? ""] ?? "Não foi possível confirmar o repasse. Confira o histórico antes de tentar novamente com os mesmos dados.";
  }
  return error instanceof Error && error.message.startsWith("Não foi possível conferir") ? error.message : "Não foi possível confirmar o repasse. Confira a conexão e o histórico antes de tentar novamente.";
}
export async function getAuctionAccounting(context: AuctionApiContext, processId: string): Promise<AccountingView> {
  const data = object(object(await apiRequest<unknown>(endpoint(processId), context)).data);
  if (!cents(data.dueCents) || typeof data.currency !== "string" || typeof data.defaultReceivedOn !== "string" || typeof data.accountConfigured !== "boolean" || typeof data.canReceive !== "boolean" || !Array.isArray(data.receipts)) throw invalid();
  const receipts = data.receipts.map((value: unknown): AccountingReceipt => {
    const row = object(value);
    if (typeof row.id !== "string" || typeof row.statementReference !== "string" || !cents(row.receivedCents) || !cents(row.debtBeforeCents) || !cents(row.remainingDebtCents) || typeof row.receivedAt !== "string" || typeof row.recordedAt !== "string" || (row.note !== null && typeof row.note !== "string")) throw invalid();
    return { id: row.id, statementReference: row.statementReference, receivedCents: row.receivedCents, debtBeforeCents: row.debtBeforeCents, remainingDebtCents: row.remainingDebtCents, receivedAt: row.receivedAt, recordedAt: row.recordedAt, note: row.note };
  });
  return { dueCents: data.dueCents, currency: data.currency, defaultReceivedOn: data.defaultReceivedOn, accountConfigured: data.accountConfigured, canReceive: data.canReceive, receipts };
}
export async function receiveAuctionAccounting(context: AuctionApiContext, processId: string, input: AccountingInput): Promise<void> {
  await apiRequest<unknown>(endpoint(processId), { ...context, method: "POST", body: input });
}
export function accountingInputCents(value: string): number | null {
  const trimmed = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ""] = trimmed.replace(/\./g, "").split(",");
  const result = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(result) && result > 0 && result <= 999_999_999_999 ? result : null;
}
