import type { ChargeKind } from "./charge.types.js";
import { moneyToExactCents } from "./charge.validators.js";

// Quando uma linha da guia conta como paga para a nota de serviço. O carimbo `settledAt` do ajuste manual fica SEMPRE vazio:
// ele não é uma linha exigível, o dinheiro dele entra no líquido do encargo que ele corrige (`chargePayableCents`), e a
// quitação, o recibo e o estorno contam só o encargo. Aqui só se LÊ o livro; nenhum total, recibo ou carimbo muda.

export type InvoiceBasisLine = {
  readonly id: string;
  readonly kind: ChargeKind | string;
  readonly totalAmount: string;
  readonly currency: string;
  readonly settledAt?: Date | null;
  readonly clientActionId?: string | null;
  readonly adjustmentOfChargeId?: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type InvoiceBasis =
  | { readonly basis: "paid"; readonly settledAt: Date }
  /** Ainda não foi pago (encargo aberto, ou acréscimo lançado depois da quitação). */
  | { readonly basis: "unpaid"; readonly settledAt: null }
  /** Não há valor recebido próprio desta linha: desconto, ou acréscimo que um desconto do mesmo encargo compensou. */
  | { readonly basis: "none"; readonly settledAt: null };

const UNPAID: InvoiceBasis = { basis: "unpaid", settledAt: null };
const NONE: InvoiceBasis = { basis: "none", settledAt: null };

/** Ajuste manual: corrige um encargo. O reajuste da remoção na saída (com `clientActionId`) é cobrado e quitado sozinho. */
export function isManualAdjustment(line: Pick<InvoiceBasisLine, "kind" | "clientActionId">): boolean {
  return line.kind === "ADJUSTMENT" && !line.clientActionId;
}

/** `book` precisa ter o encargo corrigido e todos os ajustes dele. */
export function invoiceBasisOf(line: InvoiceBasisLine, book: readonly InvoiceBasisLine[]): InvoiceBasis {
  if (line.settledAt) return { basis: "paid", settledAt: line.settledAt };
  if (!isManualAdjustment(line)) return UNPAID;

  const target = book.find(({ id }) => id === line.adjustmentOfChargeId);
  if (moneyToExactCents(line.totalAmount) <= 0n || !target || target.currency !== line.currency) return NONE;
  const { settledAt } = target;
  // O encargo quitado só é regravado na quitação e no estorno: `updatedAt` é a hora do registro do pagamento.
  if (!settledAt || !coveredBySettlement(line, target)) return UNPAID;

  // Nunca notas acima do recebido: os acréscimos com nota somam, no máximo, o acréscimo líquido do encargo.
  let left = 0n;
  const increases: InvoiceBasisLine[] = [];
  for (const other of book) {
    if (!isManualAdjustment(other) || other.adjustmentOfChargeId !== target.id || other.currency !== target.currency) continue;
    const cents = moneyToExactCents(other.totalAmount);
    if (cents > 0n && !coveredBySettlement(other, target)) continue;
    left += cents;
    if (cents > 0n) increases.push(other);
  }
  increases.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  for (const increase of increases) {
    const cents = moneyToExactCents(increase.totalAmount);
    const fits = cents <= left;
    if (increase.id === line.id) return fits ? { basis: "paid", settledAt } : NONE;
    if (fits) left -= cents;
  }
  return NONE;
}

export type InvoiceLine = {
  readonly settledAt: Date | null;
  /** O valor da nota desta linha. */
  readonly totalAmount: string;
  /** Ajuste já descontado do valor do encargo que ele corrige: não se soma de novo. */
  readonly absorbed?: true;
};

/** O que a nota lê de uma linha da guia: se foi paga e por quanto sai a nota. Toda leitura fiscal passa por aqui. */
export function invoiceLineOf(line: InvoiceBasisLine, book: readonly InvoiceBasisLine[]): InvoiceLine {
  const { settledAt } = invoiceBasisOf(line, book);
  if (isManualAdjustment(line)) {
    const target = book.find(({ id }) => id === line.adjustmentOfChargeId);
    const absorbed = target?.currency === line.currency && appliesTo(line, target) && adjustmentNetCents(target, book) < 0n;
    return { settledAt, totalAmount: line.totalAmount, ...(absorbed ? { absorbed } : {}) };
  }
  // O desconto pago baixa o valor da nota do encargo; o acréscimo tem nota própria e nunca entra nesta.
  const net = adjustmentNetCents(line, book);
  const total = moneyToExactCents(line.totalAmount);
  if (net >= 0n || total <= 0n) return { settledAt, totalAmount: line.totalAmount };
  const cents = total + net > 0n ? total + net : 0n;
  return { settledAt, totalAmount: `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}` };
}

function adjustmentNetCents(target: InvoiceBasisLine, book: readonly InvoiceBasisLine[]): bigint {
  return book.reduce((sum, line) => isManualAdjustment(line) && line.adjustmentOfChargeId === target.id
    && line.currency === target.currency && appliesTo(line, target) ? sum + moneyToExactCents(line.totalAmount) : sum, 0n);
}

/** Encargo quitado: só os ajustes que a quitação cobriu. Em aberto: todos, o mesmo líquido que a guia cobra. */
function appliesTo(adjustment: InvoiceBasisLine, target: InvoiceBasisLine): boolean {
  return !target.settledAt || coveredBySettlement(adjustment, target);
}

function coveredBySettlement(line: InvoiceBasisLine, target: InvoiceBasisLine): boolean {
  return line.createdAt.getTime() <= target.updatedAt.getTime();
}

type InvoiceBasisRow = {
  readonly id: string;
  readonly kind: string;
  readonly total_amount: { toFixed(scale: number): string };
  readonly currency: string;
  readonly settled_at: Date | null;
  readonly client_action_id: string | null;
  readonly adjustment_of_charge_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

/** Colunas que a regra lê, para toda consulta que alimenta a leitura fiscal. */
export const INVOICE_BASIS_SELECT = {
  id: true, kind: true, total_amount: true, currency: true, settled_at: true,
  client_action_id: true, adjustment_of_charge_id: true, created_at: true, updated_at: true,
} as const;

export function toInvoiceBasisLine(row: InvoiceBasisRow): InvoiceBasisLine {
  return {
    id: row.id, kind: row.kind, totalAmount: row.total_amount.toFixed(2), currency: row.currency, settledAt: row.settled_at,
    clientActionId: row.client_action_id, adjustmentOfChargeId: row.adjustment_of_charge_id,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
