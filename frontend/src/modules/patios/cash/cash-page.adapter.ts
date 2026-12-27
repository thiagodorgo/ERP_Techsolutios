import { YardCashContractError } from "../release/cash/yard-cash-session.adapter";
import { CASH_METHODS, type CashDayReport, type CashMethod, type CashMovement, type CashMovementKind, type CashToReview } from "./cash-page.types";

// Resposta fora do contrato nunca vira zero nem lista vazia: a tela diz que não sabe.

const MONEY = /^-?\d+\.\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: readonly CashMovementKind[] = ["settlement", "reversal", "other_in", "other_out"];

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
  return {
    totals: {
      day: civilDay(data.day),
      received: money(totals.received),
      byMethod: Object.fromEntries(CASH_METHODS.map((method) => [method, money(byMethod[method])])) as Record<CashMethod, string>,
    },
    total: count(data.total),
    items: data.items.map(adaptMovement),
  };
}

function adaptMovement(value: unknown): CashMovement {
  const item = record(value);
  const kind = oneOf(item.kind, KINDS);
  return {
    id: text(item.id),
    kind,
    at: instant(item.at),
    yardId: text(item.yardId),
    method: oneOf(item.method, CASH_METHODS),
    amount: money(item.amount),
    // Outra saída mostra só a hora e o valor, venha o que vier.
    receivedBy: kind === "other_out" ? null : nullable(item.receivedBy, text),
    inDrawer: item.inDrawer === true,
    paidOn: nullable(item.paidOn, instant),
    processId: nullable(item.processId, text),
    receiptId: nullable(item.receiptId, text),
    vehicle: nullable(item.vehicle, (raw) => {
      const vehicle = record(raw);
      return { plate: text(vehicle.plate), model: nullable(vehicle.model, text) };
    }),
  };
}

export function adaptCashToReview(payload: unknown): CashToReview {
  const review = record(record(record(payload).data).toReview);
  return { count: count(review.count), short: money(review.short), over: money(review.over) };
}
