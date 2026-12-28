import type { ChargeKind } from "../charging/charge.types.js";
import type { FiscalLinkSession, FiscalLinkYard, HistoricalCharge } from "./fiscal-charge-link.js";
import { parseCanonicalAmountCents, type FiscalLedgerCharge } from "./fiscal-document.repository.js";
import { FISCAL_DOCUMENT_LIVE_STATUSES, FISCAL_RECIPIENT_ROLES, FiscalDocumentError, type FiscalDocument } from "./fiscal-document.types.js";
import { collectRecipientGaps } from "./fiscal-document.validators.js";
import { resolveIssueClassification, type ScopedNfseIssue } from "./fiscal-nfse-issue.js";
import type { NfseLineInput } from "./nfse-situation.js";
import { FiscalError } from "./fiscal.types.js";

export type NfseReadDocument = Pick<FiscalDocument,
  "id" | "chargeId" | "status" | "dispatchState" | "issuedAt" | "archivedAt" | "createdAt" |
  "recipientRole" | "number" | "confirmedAt" | "rejectionMessage" | "cancelRequestedAt"
> & { readonly competence: string | null; readonly unknownAt: Date | null };

export type NfseReadSource = {
  readonly status: string;
  readonly releasedAt: Date | null;
  readonly settledTotal: string | null;
  readonly charges: readonly FiscalLedgerCharge[];
  readonly documents: readonly NfseReadDocument[];
};

export type NfseReadInput = Pick<ScopedNfseIssue, "actor" | "processId" | "findRecipient" | "resolveSettings"> & {
  readonly yardId: string;
  readonly now: Date;
  readonly providerConfigured: boolean;
};

export async function resolveNfseReadContext(input: NfseReadInput, source: NfseReadSource, session: FiscalLinkSession) {
  const yard = await session.yard(input.yardId);
  if (!yard) throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");

  async function inspect(charge: HistoricalCharge | undefined, fiscalYard: FiscalLinkYard) {
    let isCte = false;
    try {
      const classification = await resolveIssueClassification(session, fiscalYard, charge, false, {
        now: input.now,
        onClassification: (linked) => { isCte = linked.isCte; },
      });
      return { isCte, label: classification.description, reason: null };
    } catch (error) {
      if (!(error instanceof FiscalDocumentError)) throw error;
      return { isCte, label: null, reason: error.reason };
    }
  }

  const inspections = new Map<string, ReturnType<typeof inspect>>();
  const classifications = await Promise.all(source.charges.map(({ fiscalOrigin }) => {
    const key = JSON.stringify(fiscalOrigin ?? null);
    let inspection = inspections.get(key);
    if (!inspection) {
      inspection = inspect(fiscalOrigin, yard);
      inspections.set(key, inspection);
    }
    return inspection;
  }));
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
        && charge.kind !== "ADJUSTMENT" && parseCanonicalAmountCents(charge.totalAmount) > 0n;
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

export function currentNfseDocuments(documents: readonly NfseReadDocument[]) {
  const ordered = [...documents].sort((left, right) =>
    right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id),
  );
  const latest = new Map<string, NfseReadDocument>();
  const live = new Map<string, NfseReadDocument>();
  for (const document of ordered) {
    if (!latest.has(document.chargeId)) latest.set(document.chargeId, document);
    if ((FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(document.status) && !live.has(document.chargeId)) {
      live.set(document.chargeId, document);
    }
  }
  for (const [chargeId, document] of live) latest.set(chargeId, document);
  return latest;
}

export function toNfseLineInput(charge: FiscalLedgerCharge, isCte: boolean, row: NfseReadDocument | null): NfseLineInput {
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
    amountCents: parseCanonicalAmountCents(charge.totalAmount),
    settled: !!charge.settledAt,
    isCte,
    document,
  };
}
