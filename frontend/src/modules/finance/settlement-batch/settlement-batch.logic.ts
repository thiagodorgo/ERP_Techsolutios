import { parseMoneyInput } from "../entries/useFinanceActions";
import { isOpenTitle } from "../pages/financeiro.state";
import type { FinancialTitle, FinancialTitleDirection } from "../titles/financial-titles.types";
import type { BatchAttempt, CommonDraft, LineDraft, SettlementBatchBody, SettlementBatchPart } from "./settlement-batch.types";

export const MAX_BATCH_PAYMENTS = 100;

export const BATCH_SIDES = ["receivable", "payable"] as const;

export type BatchAccess = {
  readonly permissions: readonly string[];
  // A lista por lado informa a negativa individual aplicada pelo servidor.
  readonly directionForbidden?: Readonly<Record<FinancialTitleDirection, boolean>>;
};

export function canConsultBatchTitles(access: BatchAccess, side: FinancialTitleDirection): boolean {
  const sidePermission = side === "receivable" ? "financial_receivables:read" : "financial_payables:read";
  return !access.directionForbidden?.[side] &&
    (access.permissions.includes(sidePermission) || access.permissions.includes("financial_titles:read"));
}

export function canOpenBatch(access: BatchAccess, side: FinancialTitleDirection): boolean {
  return access.permissions.includes("financial_entries:create") && canConsultBatchTitles(access, side);
}

export function canSendBatch(access: BatchAccess, side: FinancialTitleDirection, hasCheque: boolean): boolean {
  return canOpenBatch(access, side) && (!hasCheque || access.permissions.includes("cheques:create"));
}

export function canResendBatch(access: BatchAccess, side: FinancialTitleDirection, body: SettlementBatchBody): boolean {
  return canSendBatch(access, side, body.titles.some((title) => title.parts.some((part) => part.payment_method === "check")));
}

// GET de lançamentos não exige leitura do título vinculado, em nenhum dos lados.
export function canViewCompletedBatches(access: BatchAccess, _side: FinancialTitleDirection): boolean {
  return access.permissions.includes("financial_entries:read");
}

export function canReverseBatchEntry(access: BatchAccess, side: FinancialTitleDirection, hasTitle: boolean): boolean {
  return canViewCompletedBatches(access, side) && access.permissions.includes("financial_entries:reverse") &&
    (!hasTitle || canConsultBatchTitles(access, side));
}

export function batchTitleDirection(direction: SettlementBatchBody["direction"]): FinancialTitleDirection {
  return direction === "in" ? "receivable" : "payable";
}

const cents = (value: number): number => Math.round(value * 100) / 100;

/** Saldo que o servidor cobra: valor menos o já pago e o abatimento da própria parcela. */
export function titleBalance(title: FinancialTitle): number {
  return Math.max(0, cents(title.amount - title.paidAmount - (title.abatementAmount ?? 0)));
}

export const canSettle = (title: FinancialTitle): boolean => title.active && isOpenTitle(title) && title.currency === "BRL" && titleBalance(title) > 0;

export const titleLabel = (title: Pick<FinancialTitle, "document" | "partyName">): string => (title.document ? `${title.document} · ${title.partyName}` : title.partyName);

export const EMPTY_LINE: LineDraft = {
  mode: "padrao",
  method: "cash",
  accountId: "",
  firstText: "",
  secondMethod: "card",
  secondAccountId: "",
  chequeNumber: "",
  bank: "",
  settlement: "",
  dueDate: "",
};

/** O que falta para fechar a parcela quando ela se divide em dois meios; null se o primeiro valor não serve. */
export function splitRest(balance: number, line: LineDraft): number | null {
  const first = parseMoneyInput(line.firstText);
  if (!Number.isFinite(first) || first <= 0 || first >= balance) return null;
  return cents(balance - first);
}

/** As partes da parcela no corpo do envio, ou a frase do que falta preencher. */
export function partsFor(title: FinancialTitle, line: LineDraft, common: CommonDraft): readonly SettlementBatchPart[] | string {
  const balance = titleBalance(title);
  if (line.mode === "cheque") {
    if (!line.accountId) return "Escolha a conta do cheque";
    if (!line.chequeNumber.trim() || !line.bank.trim()) return "Informe número e banco";
    if (!line.settlement) return "Escolha À vista ou Bom para";
    if (line.settlement === "date" && !line.dueDate) return "Informe a data do Bom para";
    const when = line.settlement === "sight" ? { is_sight: true as const } : { due_date: line.dueDate };
    return [{ amount: balance, payment_method: "check", account_id: line.accountId, cheque: { bank: line.bank.trim(), cheque_number: line.chequeNumber.trim(), ...when } }];
  }
  if (!common.categoryId) return "Escolha o histórico";
  const history = { financial_category_id: common.categoryId };
  if (line.mode === "dividir") {
    const rest = splitRest(balance, line);
    if (rest === null) return "Informe um valor menor que o saldo";
    if (!line.accountId || !line.secondAccountId) return "Escolha as contas";
    return [
      { amount: parseMoneyInput(line.firstText), payment_method: line.method, account_id: line.accountId, ...history },
      { amount: rest, payment_method: line.secondMethod, account_id: line.secondAccountId, ...history },
    ];
  }
  const way = line.mode === "outro" ? line : common;
  if (!way.accountId) return "Escolha a conta";
  return [{ amount: balance, payment_method: way.method, account_id: way.accountId, ...history }];
}

// O envio sem resposta fica neste navegador, por organização e pessoa (como em `patios/cash/cash-attempts.ts`): fechar a
// janela não pode esconder uma baixa em dúvida nem deixar repeti-la com outra identificação.

export const attemptKey = (tenantId: string | undefined, userId: string | undefined): string => `baixa-agrupada:${tenantId ?? ""}:${userId ?? ""}`;

export function readAttempt(key: string): BatchAttempt | null {
  try {
    const saved = JSON.parse(window.localStorage?.getItem(key) ?? "null") as Partial<BatchAttempt> | null;
    const valid = typeof saved?.body?.client_action_id === "string" && Array.isArray(saved.body.titles) && typeof saved.yardName === "string" && typeof saved.labels === "object";
    return valid ? (saved as BatchAttempt) : null;
  } catch {
    return null;
  }
}

export function keepAttempt(key: string, attempt: BatchAttempt | null): boolean {
  try {
    const storage = window.localStorage;
    if (!storage) return false;
    if (attempt === null) {
      storage.removeItem(key);
      return true;
    }
    const saved = JSON.stringify(attempt);
    storage.setItem(key, saved);
    return storage.getItem(key) === saved;
  } catch {
    return false;
  }
}

const outstandingBatchParts = {
  "cash:open": "Dinheiro a estornar",
  "cash:reversed": null,
  "pix:open": "Pix a estornar",
  "pix:reversed": null,
  "pending:open": "aguardando compensação",
  "pending:reversed": null,
  "cleared:open": "compensado, falta estornar",
  "cleared:reversed": null,
  "bounced:open": "devolvido sem estorno",
  "bounced:reversed": null,
  "cancelled:open": "cancelado sem estorno",
  "cancelled:reversed": null,
};

type BatchPartKind = "cash" | "pix" | "pending" | "cleared" | "bounced" | "cancelled";

export function outstandingBatchPart(kind: BatchPartKind, reversed: boolean): string | null {
  return outstandingBatchParts[`${kind}:${reversed ? "reversed" : "open"}`];
}
