import type { YardCashDetail, YardCashLine, YardCashOutName, YardCashProblem } from "./yard-cash-session.types";

/** Resposta fora do contrato: nunca vira caixa fechado nem zero na tela. */
export class YardCashContractError extends Error {
  constructor() {
    super("yard cash session contract");
    this.name = "YardCashContractError";
  }
}

const MONEY = /^-?\d+\.\d{2}$/;
const PROBLEMS: readonly unknown[] = [null, "yard_account_missing", "yard_account_inactive", "yard_disabled"];

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new YardCashContractError();
  return value as Record<string, unknown>;
}
function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new YardCashContractError();
  return value;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new YardCashContractError();
  return value;
}
function money(value: unknown): string {
  if (typeof value !== "string" || !MONEY.test(value)) throw new YardCashContractError();
  return value;
}
function instant(value: unknown): string {
  if (Number.isNaN(new Date(text(value)).getTime())) throw new YardCashContractError();
  return value as string;
}
/** Nulo é resposta válida; ausente, não. */
function nullable<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}

function cashOutName(kind: unknown, destination: unknown, description: unknown): YardCashOutName {
  if (kind !== "expense" && kind !== "withdrawal") throw new YardCashContractError();
  return { kind, destination: text(destination), description: description == null ? null : text(description) };
}

/** O estorno de uma despesa ou retirada diz de qual saída é; ausente em qualquer outra linha. */
export function adaptCashOutReversalOf(value: unknown): { readonly cashOutReversalOf?: YardCashOutName } {
  if (value == null) return {};
  const of = record(value);
  return { cashOutReversalOf: cashOutName(of.kind, of.destination, of.description) };
}

export const CASH_OUT_LABELS: Readonly<Record<YardCashOutName["kind"], string>> = { expense: "Despesa", withdrawal: "Retirada" };

/** "Despesa: material de limpeza", "Retirada: depósito no banco" e o estorno delas; `null` nas outras linhas. */
export function cashOutLabel({ cashOut, cashOutReversalOf: of }: { readonly cashOut?: YardCashOutName; readonly cashOutReversalOf?: YardCashOutName }): string | null {
  if (cashOut) return `${CASH_OUT_LABELS[cashOut.kind]}: ${cashOut.description ?? cashOut.destination}`;
  return of ? `Estorno de ${CASH_OUT_LABELS[of.kind].toLowerCase()}: ${of.description ?? of.destination}` : null;
}

export function adaptYardCashBoard(payload: unknown): YardCashLine[] {
  return list(record(payload).data).map((item) => {
    const line = record(item);
    if (!PROBLEMS.includes(line.problem)) throw new YardCashContractError();
    return {
      yardId: text(line.yardId),
      yardName: text(line.yardName),
      accountName: nullable(line.accountName, text),
      problem: line.problem as YardCashProblem | null,
      current: nullable(line.current, (value) => {
        const current = record(value);
        return {
          id: text(current.id),
          openedAt: instant(current.openedAt),
          openedBy: text(current.openedBy),
          received: money(current.received),
          expected: money(current.expected),
        };
      }),
      previous: !("previous" in line) ? null : nullable(line.previous, (value) => {
        const previous = record(value);
        return {
          counted: money(previous.counted),
          closedAt: instant(previous.closedAt),
          closedBy: text(previous.closedBy),
        };
      }),
      others: !("others" in line) ? [] : list(line.others).map((value) => {
        const other = record(value);
        return {
          id: text(other.id),
          openedAt: instant(other.openedAt),
          openedBy: text(other.openedBy),
          accountName: nullable(other.accountName, text),
        };
      }),
    };
  });
}

export function adaptYardCashDetail(payload: unknown): YardCashDetail {
  const data = record(record(payload).data);
  const receiptTotal = data.receiptTotal;
  if (typeof receiptTotal !== "number" || !Number.isInteger(receiptTotal) || receiptTotal < 0) throw new YardCashContractError();
  return {
    opening: money(data.opening),
    received: money(data.received),
    otherInflow: money(data.otherInflow),
    otherOutflow: money(data.otherOutflow),
    expected: money(data.expected),
    counted: nullable(data.counted, money),
    difference: nullable(data.difference, money),
    differenceJustification: nullable(data.differenceJustification, text),
    openedBy: text(data.openedBy),
    openedAt: instant(data.openedAt),
    closedBy: nullable(data.closedBy, text),
    closedAt: nullable(data.closedAt, instant),
    receipts: list(data.receipts).map((item) => {
      const receipt = record(item);
      if (receipt.origin !== "settlement" && receipt.origin !== "other" && receipt.origin !== "other_out") throw new YardCashContractError();
      return {
        amount: money(receipt.amount),
        occurredAt: instant(receipt.occurredAt),
        receivedBy: nullable(receipt.receivedBy, text),
        origin: receipt.origin,
        postClosure: receipt.postClosure === true,
        ...(receipt.cashOutRequestId == null ? {} : { cashOut: cashOutName(receipt.cashOutKind, receipt.destination, receipt.cashOutDescription) }),
        ...adaptCashOutReversalOf(receipt.cashOutReversalOf),
      };
    }),
    receiptTotal,
  };
}

/**
 * O que a pessoa digitou, no formato do servidor ("1.500" e "1500" são mil e quinhentos; "1500,5" é 1500.50). `null` =
 * não é um valor em reais. Só texto: nenhum arredondamento no navegador.
 */
export function parseDrawerAmount(raw: string): string | null {
  const typed = raw.replace(/^R\$/i, "").replace(/\s/g, "");
  const match = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(typed) ?? /^(\d+)\.(\d{1,2})$/.exec(typed);
  if (!match) return null;
  const whole = match[1]!.replace(/\./g, "").replace(/^0+(?=\d)/, "");
  return whole.length > 10 ? null : `${whole}.${(match[2] ?? "").padEnd(2, "0")}`;
}

/** Recusa do servidor em frase de balcão. `null` = motivo fora do contrato: não dá para afirmar que nada foi gravado. */
export function cashRefusalMessage(reason: string | null | undefined, status: number): string | null {
  switch (reason) {
    case "cash_session_already_open":
      return "Já existe um caixa aberto neste pátio.";
    case "cash_session_not_found":
      return "Este caixa já foi fechado ou não está no seu alcance.";
    case "cash_session_difference_justification_required":
      return "O valor contado não bate com o esperado. Conte de novo ou escreva o motivo da diferença.";
    case "yard_account_missing":
      return "Este pátio não tem conta de recebimento. Peça ao gestor para cadastrar em Pátios.";
    case "yard_account_inactive":
    case "account_inactive":
      return "A conta de recebimento deste pátio está desativada. Peça ao gestor para revisar em Pátios.";
    case "yard_disabled":
      return "Este pátio está desativado e não tem caixa aberto para receber em dinheiro.";
    case "account_not_linked_to_yard":
    case "yard_account_changed":
      return "A conta de recebimento deste pátio mudou. Atualize a página e tente de novo.";
    case "invalid_opening_amount":
    case "invalid_counted_amount":
    case "amount_overflow":
      return "O valor informado não foi aceito. Confira e envie de novo.";
    case "invalid_difference_justification":
      return "O motivo da diferença é longo demais. Use até 500 letras.";
    default:
      if (status === 401) return "A sua sessão terminou. Entre de novo no sistema.";
      return status === 403 ? "O seu acesso não inclui o caixa do pátio. Peça ao administrador." : null;
  }
}

const SAO_PAULO = "America/Sao_Paulo";
const timeFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, day: "2-digit", month: "2-digit" });
const fullDayFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: SAO_PAULO, day: "2-digit", month: "2-digit", year: "numeric" });

export const cashTime = (iso: string): string => timeFormat.format(new Date(iso));
export const cashDay = (iso: string): string => dayFormat.format(new Date(iso));
export const isOtherDay = (iso: string, now: Date): boolean => fullDayFormat.format(new Date(iso)) !== fullDayFormat.format(now);
/** "às 08:02" no mesmo dia; "em 21/12, às 08:02" nos outros. */
export const cashMoment = (iso: string, now: Date): string => (isOtherDay(iso, now) ? `em ${cashDay(iso)}, às ${cashTime(iso)}` : `às ${cashTime(iso)}`);
