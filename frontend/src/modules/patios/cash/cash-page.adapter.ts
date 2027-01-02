import { formatMoney } from "../charges/charges.adapter";
import { adaptCashOutReversalOf, YardCashContractError } from "../release/cash/yard-cash-session.adapter";
import { CASH_METHODS, type CashDayReport, type CashHistory, type CashHistoryItem, type CashInDetail, type CashMethod, type CashMovement, type CashMovementKind, type CashOutAnswer, type CashOutKind, type CashOutStatus, type CashReview, type CashToReview, type MyCashOut, type PendingCashOuts } from "./cash-page.types";

// Resposta fora do contrato nunca vira zero nem lista vazia: a tela diz que não sabe.

const MONEY = /^-?\d+\.\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: readonly CashMovementKind[] = ["settlement", "reversal", "other_in", "other_out"];
const OUT_KINDS: readonly CashOutKind[] = ["expense", "withdrawal"];
const OUT_STATUSES: readonly CashOutStatus[] = ["paid", "pending", "rejected", "cancelled"];

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new YardCashContractError();
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new YardCashContractError();
  return value;
}
function money(value: unknown): string {
  if (typeof value !== "string" || !MONEY.test(value)) throw new YardCashContractError();
  return value;
}
function civilDay(value: unknown): string {
  if (typeof value !== "string" || !DAY.test(value)) throw new YardCashContractError();
  return value;
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new YardCashContractError();
  return value;
}
function instant(value: unknown): string {
  if (Number.isNaN(new Date(text(value)).getTime())) throw new YardCashContractError();
  return value as string;
}
function nullable<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}
function oneOf<T extends string>(value: unknown, options: readonly T[]): T {
  const found = options.find((option) => option === value);
  if (found === undefined) throw new YardCashContractError();
  return found;
}

/** O servidor diz quem registrou pelo nome, não pelo código da pessoa; é com ele que a tela compara. */
export const isSamePerson = (name: string | null, userName: string | undefined): boolean => name !== null && name.trim() === userName?.trim();

/** A diferença do fechamento em frase: "Bateu", "Faltou R$ x" ou "Sobrou R$ x". */
export function differenceLabel(value: string | null): string {
  if (value === null) return "—";
  if (value === "0.00") return "Bateu";
  return value.startsWith("-") ? `Faltou ${formatMoney(value.slice(1))}` : `Sobrou ${formatMoney(value)}`;
}

const businessDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
/** O dia de agora no fuso dos pátios, no mesmo formato do servidor. */
export const cashToday = (now: Date): string => businessDay.format(now);
/** A data do dado em "dd/mm", ou `null` quando ele é de hoje (ou ainda não há dado). */
export function pastCashDay(day: string | undefined, now: Date): string | null {
  return day === undefined || day === cashToday(now) ? null : `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

export function adaptCashDay(payload: unknown): CashDayReport {
  const data = record(record(payload).data);
  const totals = record(data.totals);
  const byMethod = record(totals.byMethod);
  if (!Array.isArray(data.items)) throw new YardCashContractError();
  if (totals.byPerson !== undefined && !Array.isArray(totals.byPerson)) throw new YardCashContractError();
  return {
    totals: {
      day: civilDay(data.day),
      received: money(totals.received),
      byMethod: Object.fromEntries(CASH_METHODS.map((method) => [method, money(byMethod[method])])) as Record<CashMethod, string>,
      ...(Array.isArray(totals.byPerson) ? { byPerson: totals.byPerson.map((value) => {
        const person = record(value);
        if (typeof person.userId !== "string") throw new YardCashContractError();
        const methods = record(person.byMethod);
        return { userId: person.userId, name: text(person.name), received: money(person.received),
          byMethod: Object.fromEntries(CASH_METHODS.map((method) => [method, money(methods[method])])) as Record<CashMethod, string> };
      }) } : {}),
    },
    total: count(data.total),
    items: data.items.map(adaptMovement),
    ...(data.myCashOuts === undefined ? {} : { myCashOuts: adaptMyCashOuts(data.myCashOuts) }),
  };
}

function adaptMyCashOuts(value: unknown): readonly MyCashOut[] {
  if (!Array.isArray(value)) throw new YardCashContractError();
  return value.map((raw) => {
    const item = record(raw);
    return {
      id: text(item.id),
      yardId: text(item.yardId),
      kind: oneOf(item.kind, OUT_KINDS),
      amount: money(item.amount),
      destination: text(item.destination),
      description: nullable(item.description, text),
      status: oneOf(item.status, ["pending", "rejected"] as const),
      requestedAt: instant(item.requestedAt),
      rejectReason: nullable(item.rejectReason, text),
    };
  });
}

/** Campo que o servidor só manda quando existe: ausente, a tela simplesmente não o mostra. */
function optional<K extends string>(key: K, value: unknown): { readonly [P in K]?: string } {
  return (value == null ? {} : { [key]: text(value) }) as { readonly [P in K]?: string };
}

function adaptCashIn(value: unknown): CashInDetail {
  const item = record(value);
  return {
    id: text(item.id),
    reason: text(item.reason),
    broughtBy: text(item.broughtBy),
    registeredBy: text(item.registeredBy),
    reversed: item.reversed === true,
    reversal: item.reversal === true,
    canReverse: item.canReverse === true,
    reverseUnavailableReason: item.reverseUnavailableReason == null ? null : text(item.reverseUnavailableReason),
  };
}

function adaptMovement(value: unknown): CashMovement {
  const item = record(value);
  const kind = oneOf(item.kind, KINDS);
  const cashOut = kind !== "other_out" || item.cashOutRequestId == null ? null : {
    requestId: text(item.cashOutRequestId),
    kind: oneOf(item.cashOutKind, OUT_KINDS),
    destination: text(item.destination),
    registeredBy: item.registeredBy == null ? null : text(item.registeredBy),
    ...optional("description", item.cashOutDescription),
    ...optional("responsible", item.cashOutResponsible),
    ...optional("approvedBy", item.cashOutApprovedBy),
    ...optional("receiptId", item.cashOutReceiptId),
    ...(item.cashOutReversed === true ? { reversed: true } : {}),
  };
  return {
    id: text(item.id),
    kind,
    at: instant(item.at),
    yardId: text(item.yardId),
    method: oneOf(item.method, CASH_METHODS),
    amount: money(item.amount),
    // Outra saída sem descrição mostra só a hora e o valor, venha o que vier.
    receivedBy: kind === "other_out" ? null : nullable(item.receivedBy, text),
    inDrawer: item.inDrawer === true,
    paidOn: nullable(item.paidOn, instant),
    processId: nullable(item.processId, text),
    receiptId: nullable(item.receiptId, text),
    vehicle: nullable(item.vehicle, (raw) => {
      const vehicle = record(raw);
      return { plate: text(vehicle.plate), model: nullable(vehicle.model, text) };
    }),
    cashOut,
    ...adaptCashOutReversalOf(item.cashOutReversalOf),
    cashIn: item.cashIn == null ? null : adaptCashIn(item.cashIn),
  };
}

export function adaptCashHistory(payload: unknown): CashHistory {
  const data = record(record(payload).data);
  if (!Array.isArray(data.items) || !Array.isArray(data.people)) throw new YardCashContractError();
  return {
    total: count(data.total),
    people: data.people.map((value) => {
      const person = record(value);
      return { id: text(person.id), name: text(person.name) };
    }),
    toReview: adaptCashToReview(data.toReview),
    items: data.items.map(adaptClosedCash),
  };
}

function adaptClosedCash(value: unknown): CashHistoryItem {
  const item = record(value);
  return {
    id: text(item.id),
    yardName: text(item.yardName),
    accountName: nullable(item.accountName, text),
    openedBy: text(item.openedBy),
    openedAt: instant(item.openedAt),
    closedBy: nullable(item.closedBy, text),
    closedAt: nullable(item.closedAt, instant),
    opening: money(item.opening),
    expected: nullable(item.expected, money),
    counted: nullable(item.counted, money),
    difference: nullable(item.difference, money),
    differenceJustification: nullable(item.differenceJustification, text),
    review: nullable(item.review, adaptReview),
    received: money(item.received),
    otherInflow: money(item.otherInflow),
    otherOutflow: money(item.otherOutflow),
    previousCounted: nullable(item.previousCounted, money),
  };
}

function adaptReview(value: unknown): CashReview {
  const review = record(value);
  return { label: text(review.label), by: text(review.by), at: instant(review.at), note: text(review.note) };
}

/** A marca gravada pela conferência (F4): o POST devolve o mesmo objeto que o histórico traz na linha. */
export function adaptCashReview(payload: unknown): CashReview {
  return adaptReview(record(record(payload).data));
}

function adaptCashToReview(value: unknown): CashToReview {
  const review = record(value);
  return { count: count(review.count), short: money(review.short), over: money(review.over) };
}

export function adaptCashOutAnswer(payload: unknown): CashOutAnswer {
  const data = record(record(payload).data);
  const status = oneOf(data.status, OUT_STATUSES);
  const entryId = data.entry == null ? null : text(record(data.entry).id);
  // Pago sem o lançamento não prova que o dinheiro saiu.
  if (status === "paid" && entryId === null) throw new YardCashContractError();
  const limit = status !== "pending" || data.limit_cents == null || data.used_today_cents == null ? {} : { limit: { value: centsText(data.limit_cents), used: centsText(data.used_today_cents) } };
  return { status, entryId, ...limit };
}

export function adaptPendingCashOuts(payload: unknown): PendingCashOuts {
  const data = record(record(payload).data);
  if (!Array.isArray(data.items)) throw new YardCashContractError();
  return {
    total: count(data.total),
    items: data.items.map((value) => {
      const item = record(value);
      return {
        id: text(item.id),
        cashSessionId: text(item.cashSessionId),
        yardId: text(item.yardId),
        kind: oneOf(item.kind, OUT_KINDS),
        amount: money(item.amount),
        destination: text(item.destination),
        description: nullable(item.description, text),
        responsibleName: nullable(item.responsibleName, text),
        receiptId: nullable(item.receiptId, text),
        requestedAt: instant(item.requestedAt),
        requestedBy: text(item.requestedBy),
      };
    }),
  };
}

/** Centavos do servidor em texto com duas casas: só troca de lugar da vírgula, sem conta. */
function centsText(value: unknown): string {
  const digits = String(count(value)).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
export const adaptCashOutLimit = (payload: unknown): string => centsText(record(record(payload).data).limit_cents);
