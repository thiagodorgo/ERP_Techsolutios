import type { ChargeKind } from "../charging/charge.types.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { FiscalLinkSession, FiscalLinkYard, HistoricalCharge } from "./fiscal-charge-link.js";
import { parseCanonicalAmountCents, type FiscalLedgerCharge } from "./fiscal-document.repository.js";
import { FISCAL_DOCUMENT_LIVE_STATUSES, FISCAL_RECIPIENT_ROLES, FiscalDocumentError, type FiscalDocument } from "./fiscal-document.types.js";
import { collectRecipientGaps } from "./fiscal-document.validators.js";
import { resolveIssueClassification, type ScopedNfseIssue } from "./fiscal-nfse-issue.js";
import type { NfseLineInput } from "./nfse-situation.js";
import type { NfseHistoryEvent } from "./nfse-read-history.js";
import type { NfseKpiYard } from "./nfse-read-kpis.js";
import { FiscalError, type FiscalActor } from "./fiscal.types.js";

type NfseCurrentDocument = Pick<FiscalDocument,
  "id" | "chargeId" | "status" | "dispatchState" | "issuedAt" | "archivedAt" | "createdAt" | "confirmedAt" | "totalAmount"
>;

export type NfseReadDocument = NfseCurrentDocument & Pick<FiscalDocument,
  "recipientRole" | "number" | "rejectionMessage" | "cancelRequestedAt"
> & { readonly competence: string | null; readonly unknownAt: Date | null };

export type NfseReadSource = {
  readonly status: string;
  readonly releasedAt: Date | null;
  readonly settledTotal: string | null;
  readonly charges: readonly FiscalLedgerCharge[];
  readonly documents: readonly NfseReadDocument[];
  readonly pendingChargeIds: ReadonlySet<string>;
};

export type NfseReadInput = Pick<ScopedNfseIssue, "actor" | "processId" | "findRecipient" | "resolveSettings"> & {
  readonly yardId: string;
  readonly now: Date;
  readonly providerConfigured: boolean;
};

export type NfseSummaryInput = {
  readonly actor: FiscalActor;
  readonly scope: EffectiveUserAccessScope;
  readonly yardId: string | undefined;
  readonly now: Date;
  readonly list?: { readonly processIds?: readonly string[] };
};

export type NfseSummaryDocument = NfseCurrentDocument & {
  readonly events: readonly NfseHistoryEvent[] | null;
  readonly number?: string | null;
  readonly rejectionMessage?: string | null;
};
export type NfseSummaryCharge = Pick<FiscalLedgerCharge, "id" | "kind" | "totalAmount" | "settledAt" | "absorbed" | "fiscalOrigin"> & {
  readonly description?: string | null;
};
export type NfseSummaryProcess = {
  readonly processId: string;
  readonly yardId: string;
  readonly releasedAt: Date | null;
  readonly charges: readonly { charge: NfseSummaryCharge; isCte: boolean }[];
  readonly documents: readonly NfseSummaryDocument[];
};

/** Encargo sem documento fiscal comprovado pelo leitor canônico do ato de restituição comum (B-LEG-M07-02 02b). */
export type NfsePendingChargeRef = { readonly processId: string; readonly chargeId: string };

export type NfseSummarySource = {
  readonly yards: readonly NfseKpiYard[];
  readonly processes: readonly NfseSummaryProcess[];
  readonly lockedYards: number;
  readonly pending: readonly NfsePendingChargeRef[];
};

export function assertNfseSummaryYard(input: NfseSummaryInput, yards: readonly { id: string }[]) {
  if (input.yardId !== undefined &&
      (!canAccessRequiredYard(input.scope, input.yardId) || !yards.some((yard) => yard.id === input.yardId))) {
    throw new FiscalDocumentError(404, "NOT_FOUND", "yard_not_found", "Yard was not found.");
  }
}

export function resolveNfseChargeClassifications(session: FiscalLinkSession, now: Date) {

  async function inspect(charge: HistoricalCharge | undefined, fiscalYard: FiscalLinkYard) {
    let isCte = false;
    try {
      const classification = await resolveIssueClassification(session, fiscalYard, charge, false, {
        now,
        onClassification: (linked) => { isCte = linked.isCte; },
      });
      return { isCte, label: classification.description, reason: null };
    } catch (error) {
      if (!(error instanceof FiscalDocumentError)) throw error;
      return { isCte, label: null, reason: error.reason };
    }
  }

  const inspections = new Map<string, ReturnType<typeof inspect>>();
  return (yard: FiscalLinkYard, charges: readonly NfseSummaryCharge[]) => Promise.all(charges.map(({ fiscalOrigin }) => {
    const key = JSON.stringify([yard.id, fiscalOrigin ?? null]);
    let inspection = inspections.get(key);
    if (!inspection) {
      inspection = inspect(fiscalOrigin, yard);
      inspections.set(key, inspection);
    }
    return inspection;
  }));
}

export async function resolveNfseReadContext(input: NfseReadInput, source: NfseReadSource, session: FiscalLinkSession) {
  const yard = await session.yard(input.yardId);
  if (!yard) throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
  const classifications = await resolveNfseChargeClassifications(session, input.now)(yard, source.charges);
  let reason: string | null = null;
  if (!input.providerConfigured) {
    reason = "provider_not_configured";
  } else if (source.status !== "RELEASED") {
    reason = "process_not_released";
  } else if (!yard.cityIbgeCode) {
    reason = "yard_municipality_required";
  } else {
    reason = classifications.find((classification, index) => {
      const charge = source.charges[index]!;
      return classification.reason && !classification.isCte && charge.settledAt
        && parseCanonicalAmountCents(charge.totalAmount) > 0n;
    })?.reason ?? null;
    if (!reason) {
      try {
        await input.resolveSettings(yard.id, input.now);
      } catch (error) {
        if (!(error instanceof FiscalDocumentError || error instanceof FiscalError)) throw error;
        reason = error.reason;
      }
    }
  }
  const recipients = await Promise.all(FISCAL_RECIPIENT_ROLES.map(async (role) => {
    const recipient = await input.findRecipient(role);
    return { role, present: !!recipient, ...(recipient ? collectRecipientGaps(recipient) : { foreign: false, missing: [] }) };
  }));
  return { ...source, classifications, emission: { enabled: reason === null, reason }, recipients };
}

function isLiveNote({ status }: Pick<NfseCurrentDocument, "status">): boolean {
  return (FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(status);
}

export function currentNfseDocuments<T extends NfseCurrentDocument>(documents: readonly T[]) {
  const ordered = [...documents].sort((left, right) =>
    right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
  );
  const latest = new Map<string, T>();
  const live = new Map<string, T>();
  for (const document of ordered) {
    if (!latest.has(document.chargeId)) latest.set(document.chargeId, document);
    if (isLiveNote(document) && !live.has(document.chargeId)) {
      live.set(document.chargeId, document);
    }
  }
  for (const [chargeId, document] of live) latest.set(chargeId, document);
  return latest;
}

export function toNfseLineInput(charge: NfseSummaryCharge, isCte: boolean, row: NfseCurrentDocument | null): NfseLineInput {
  let document: NfseLineInput["document"] = null;
  if (row) {
    switch (row.status) {
      case "DRAFT":
        document = { status: row.status, dispatchState: row.dispatchState };
        break;
      case "PROCESSING":
        document = { status: row.status, issuedAt: row.issuedAt ?? null };
        break;
      case "REJECTED":
        document = { status: row.status, archivedAt: row.archivedAt ?? null };
        break;
      default:
        document = { status: row.status };
    }
  }
  return {
    kind: charge.kind as ChargeKind,
    // Nota que está valendo mostra o valor com que foi emitida; sem ela, vale o que a próxima nota vai cobrar.
    amountCents: parseCanonicalAmountCents(row && isLiveNote(row) ? row.totalAmount : charge.totalAmount),
    ...(charge.absorbed ? { absorbed: charge.absorbed } : {}),
    settled: !!charge.settledAt,
    isCte,
    document,
  };
}

export function currentNfseProcessLines(process: NfseSummaryProcess, now: Date) {
  const documents = currentNfseDocuments(process.documents.filter(({ createdAt }) => createdAt <= now));
  return process.charges.map(({ charge, isCte }) => {
    const document = documents.get(charge.id) ?? null;
    return { charge, isCte, document, input: toNfseLineInput(charge, isCte, document) };
  });
}
