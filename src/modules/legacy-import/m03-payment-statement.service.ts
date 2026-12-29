import { z } from "zod";

import { parseCsv } from "../../infra/csv.js";

const columns = [
  "old_charge_ref", "payment_ref", "settled_at", "currency", "gross_cents",
  "recipient_ref", "recipient_credit_ref", "recipient_credit_cents", "split_state",
  "event_kind", "event_ref", "reverses_credit_ref", "position_state", "position_version",
] as const;
type StatementRow = Record<(typeof columns)[number], string>;
const timestamp = z.string().datetime({ offset: true });

type Credit = { readonly recipientRef: string; readonly creditRef: string; readonly cents: bigint };
type RecipientTotal = { readonly recipientRef: string; readonly currency: string; readonly cents: bigint };
type SplitState = "credited" | "not_distributed" | "unknown";

export type M03StatementFact =
  | {
      readonly kind: "payment";
      readonly oldChargeRef: string;
      readonly paymentRef: string;
      readonly settledAt: string;
      readonly currency: string;
      readonly grossCents: bigint;
      readonly credits: readonly Credit[];
      readonly recipientTotals: readonly RecipientTotal[];
      readonly splitStates: readonly SplitState[];
      readonly holdReason?: "MONEY_UNEXPLAINED";
    }
  | { readonly kind: "credit_reversal"; readonly eventRef: string; readonly reversesCreditRef: string; readonly cents: bigint }
  | { readonly kind: "position"; readonly oldChargeRef: string; readonly state: "final" | "reopened"; readonly version: bigint };

export class M03PaymentStatementError extends Error {
  constructor(readonly reason: string, readonly statusCode = 422) {
    super(reason);
    this.name = "M03PaymentStatementError";
  }
}

function invalidRow(): never {
  throw new M03PaymentStatementError("statement_row_invalid");
}

function reference(value: string): string {
  if (value.trim().length === 0) invalidRow();
  return value;
}

function unsignedInteger(value: string): bigint {
  if (value.length === 0 || /[^0-9]/.test(value)) invalidRow();
  return BigInt(value);
}

function positiveInteger(value: string): bigint {
  const parsed = unsignedInteger(value);
  if (parsed === 0n) invalidRow();
  return parsed;
}

function splitState(value: string): SplitState {
  if (value === "credited" || value === "not_distributed" || value === "unknown") return value;
  return invalidRow();
}

function paymentFact(group: readonly StatementRow[]): M03StatementFact {
  const first = group[0]!;
  const grossCents = positiveInteger(first.gross_cents);
  const oldChargeRef = reference(first.old_charge_ref);
  const { currency, settled_at: settledAt } = first;
  if (currency.length !== 3 || !/^[A-Z]{3}$/.test(currency) ||
      settledAt !== settledAt.trim() || !timestamp.safeParse(settledAt).success) invalidRow();

  const credits = new Map<string, Credit>();
  // Currency is fixed for the group. Mixing currencies within a payment is rejected below.
  const recipientTotals = new Map<string, bigint>();
  const splitStates = new Set<SplitState>();
  let totalCredits = 0n;
  for (const row of group) {
    if (row.old_charge_ref !== oldChargeRef || row.currency !== currency ||
        row.settled_at !== settledAt || positiveInteger(row.gross_cents) !== grossCents) {
      throw new M03PaymentStatementError("statement_payment_group_inconsistent");
    }

    const state = splitState(row.split_state);
    splitStates.add(state);
    if (state !== "credited") {
      if (row.recipient_credit_ref || row.recipient_credit_cents) invalidRow();
      continue;
    }
    const recipientRef = reference(row.recipient_ref);
    const creditRef = reference(row.recipient_credit_ref);
    const cents = positiveInteger(row.recipient_credit_cents);
    const existing = credits.get(creditRef);
    if (existing) {
      if (existing.recipientRef !== recipientRef || existing.cents !== cents) {
        throw new M03PaymentStatementError("credit_fact_divergent", 409);
      }
      continue;
    }
    credits.set(creditRef, { recipientRef, creditRef, cents });
    recipientTotals.set(recipientRef, (recipientTotals.get(recipientRef) ?? 0n) + cents);
    totalCredits += cents;
  }
  return {
    kind: "payment", oldChargeRef, paymentRef: first.payment_ref, currency, settledAt,
    grossCents, credits: [...credits.values()], splitStates: [...splitStates],
    recipientTotals: [...recipientTotals].map(([recipientRef, cents]) => ({ recipientRef, currency, cents })),
    ...(totalCredits > grossCents && { holdReason: "MONEY_UNEXPLAINED" }),
  };
}

function nonPaymentFact(row: StatementRow): M03StatementFact {
  if (row.event_kind === "credit_reversal") {
    if (!row.recipient_credit_cents.startsWith("-")) invalidRow();
    return {
      kind: "credit_reversal", eventRef: reference(row.event_ref),
      reversesCreditRef: reference(row.reverses_credit_ref), cents: -positiveInteger(row.recipient_credit_cents.slice(1)),
    };
  }
  if (row.event_kind !== "position") return invalidRow();
  const state = row.position_state;
  if (state !== "final" && state !== "reopened") return invalidRow();
  return { kind: "position", oldChargeRef: reference(row.old_charge_ref), state, version: unsignedInteger(row.position_version) };
}

/** Parses one export from one legacy account before the caller opens its write transaction. */
export function parseM03PaymentStatement(version: string, csv: string): readonly M03StatementFact[] {
  if (version !== "m03-statement-v2") throw new M03PaymentStatementError("statement_version_unsupported");
  const records = parseCsv(csv, ",", true);
  const last = records.at(-1);
  if (csv.endsWith("\n") && last?.closedQuotes && last.cells.length === 1 && last.cells[0] === "") {
    records.pop(); // The shared parser also yields the cell after the terminal newline.
  }
  const [header, ...rows] = records;
  if (!header?.closedQuotes || header.cells.length !== columns.length ||
      columns.some((column, index) => header.cells[index] !== column)) {
    throw new M03PaymentStatementError("statement_csv_invalid");
  }

  const payments = new Map<string, StatementRow[]>();
  const ordered: Array<StatementRow[] | M03StatementFact> = [];
  for (const { closedQuotes, cells } of rows) {
    if (!closedQuotes || cells.length !== columns.length) {
      throw new M03PaymentStatementError("statement_csv_invalid");
    }
    const row = Object.fromEntries(columns.map((column, index) => [column, cells[index]!])) as StatementRow;
    if (row.event_kind !== "payment") {
      ordered.push(nonPaymentFact(row));
      continue;
    }
    const paymentRef = reference(row.payment_ref);
    let group = payments.get(paymentRef);
    if (!group) {
      group = [];
      payments.set(paymentRef, group);
      ordered.push(group);
    }
    group.push(row);
  }
  return ordered.map(entry => Array.isArray(entry) ? paymentFact(entry) : entry);
}
