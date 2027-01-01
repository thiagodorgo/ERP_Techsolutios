import type { ChargeKind } from "../charging/charge.types.js";
import { isStuckFiscalDocument } from "./fiscal-document.repository.js";
import type { FiscalDocumentDispatchState, FiscalDocumentStatus } from "./fiscal-document.types.js";

export const NFSE_WORST_ORDER = [
  "rejected", "stuck", "unknown", "to_issue", "processing", "confirmed", "cancelled",
] as const;

type IssuableSituation = (typeof NFSE_WORST_ORDER)[number];
type NotEligibleReason = "adjustment" | "non_positive_amount" | "cte" | "not_settled";

export type NfseSituation =
  | { readonly situation: "none"; readonly notEligibleReason: NotEligibleReason }
  | { readonly situation: IssuableSituation; readonly notEligibleReason: null };

type LineDocument =
  | { readonly status: "DRAFT"; readonly dispatchState: FiscalDocumentDispatchState }
  | { readonly status: "PROCESSING"; readonly issuedAt: Date | null }
  | { readonly status: "REJECTED"; readonly archivedAt: Date | null }
  | { readonly status: Exclude<FiscalDocumentStatus, "DRAFT" | "PROCESSING" | "REJECTED"> };

export type NfseLineInput = {
  readonly kind: ChargeKind;
  readonly amountCents: bigint;
  /** Ajuste já descontado do valor do encargo: aparece na ficha, mas não entra na soma. */
  readonly absorbed?: true;
  readonly isCte: boolean;
  readonly settled: boolean;
  readonly document: LineDocument | null;
};

function classifyDocument(document: LineDocument | null, now: Date): IssuableSituation {
  if (!document) return "to_issue";

  switch (document.status) {
    case "DRAFT":
      return document.dispatchState === "PENDING" ? "to_issue" : "processing";
    case "PROCESSING": {
      const isStuck = isStuckFiscalDocument(document.status, document.issuedAt, now);
      if (isStuck) return "stuck";
      return "processing";
    }
    case "UNKNOWN":
      return "unknown";
    case "CONFIRMED":
    case "CANCELLING":
      return "confirmed";
    case "REJECTED":
      return document.archivedAt ? "to_issue" : "rejected";
    case "CANCELLED":
      return "cancelled";
  }
}

export function classifyNfseLine(input: NfseLineInput, now: Date): NfseSituation {
  // Acréscimo pago gera nota como qualquer serviço; desconto e acréscimo sem valor recebido próprio, não.
  if (input.kind === "ADJUSTMENT" && (input.amountCents <= 0n || !input.settled)) return { situation: "none", notEligibleReason: "adjustment" };
  if (input.amountCents <= 0n) return { situation: "none", notEligibleReason: "non_positive_amount" };
  if (input.isCte) return { situation: "none", notEligibleReason: "cte" };
  if (!input.settled) return { situation: "none", notEligibleReason: "not_settled" };

  return { situation: classifyDocument(input.document, now), notEligibleReason: null };
}

export function redactPersonalData(text: string): string {
  return text
    .replace(/(?<![\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-])(?:[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+|"(?:[^"\\\r\n]|\\[^\r\n])*")@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)*/gu, "[redigido]")
    .replace(/(?<!\d)(?:\d{14}|\d{11}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})(?!\d)/g, "[redigido]")
    .replace(/(?<!\d)\d{5}-?\d{3}(?!\d)/g, "[redigido]");
}

export function publicRejectionReason(text: string | null): string | null {
  if (text === null) return null;
  return redactPersonalData(text).slice(0, 200);
}
