import { parseMoneyCents } from "../financial-entries/financial-settlement-batch.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CashOutInput = {
  kind: "expense" | "withdrawal";
  amountCents: number;
  destination: string;
  clientActionId: string;
  description?: string;
  responsibleName?: string;
  receipt?: string;
};

function invalid(): never {
  throw new FinancialCashSessionError(422, "cash_out_invalid", "Invalid cash out request.");
}

function normalizeDestination(destination: string): string {
  return destination.trim().replace(/\s+/gu, " ");
}

function requiredText(value: unknown, max: number, normalize: (text: string) => string = (text) => text.trim()): string {
  if (typeof value !== "string") return invalid();
  const text = normalize(value);
  if (text.length < 3 || text.length > max) return invalid();
  return text;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) return invalid();
  return value.toLowerCase();
}

export function parseCashOut(raw: Record<string, unknown>): CashOutInput {
  if (raw.kind !== "expense" && raw.kind !== "withdrawal") return invalid();
  let amountCents: number;
  try { amountCents = parseMoneyCents(raw.amount, "amount"); } catch { return invalid(); }
  if (amountCents <= 0) return invalid();
  const result: CashOutInput = {
    kind: raw.kind,
    amountCents,
    destination: requiredText(raw.destination, 200, normalizeDestination),
    clientActionId: id(raw.client_action_id),
  };
  if (raw.kind === "expense") {
    result.description = requiredText(raw.description, 200);
    if (raw.receipt === undefined || raw.receipt === null) {
      throw new FinancialCashSessionError(422, "cash_out_receipt_required", "A receipt is required.");
    }
  } else {
    result.responsibleName = requiredText(raw.responsible_name, 120);
  }
  if (raw.receipt !== undefined && raw.receipt !== null) result.receipt = id(raw.receipt);
  return result;
}

export function normalizeDestinationKey(destination: string): string {
  return normalizeDestination(destination).toLowerCase();
}

export function needsCashOutApproval(amountCents: number, sameDestDayCents: number, limitCents: number): boolean {
  const needsApproval = amountCents + sameDestDayCents > limitCents; // CASH_OUT_LIMIT_SUM
  return needsApproval;
}

export function cashOutInsufficientDrawerError(drawerCents: number): FinancialCashSessionError {
  return new FinancialCashSessionError(422, "cash_out_insufficient_drawer", `Insufficient cash in drawer: ${drawerCents} cents.`);
}

export function assertCashOutDrawerLimit(amountCents: number, drawerCents: number): void {
  if (amountCents > drawerCents) throw cashOutInsufficientDrawerError(drawerCents); // CASH_OUT_DRAWER_LIMIT
}
