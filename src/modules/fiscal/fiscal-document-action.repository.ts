import { createHash, randomUUID } from "node:crypto";
import { isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";

import { InMemoryFiscalDocumentRepository } from "./fiscal-document.repository.js";
import { isNationalCancellationEventId } from "./providers/national/national-nfse.cancel-evidence.js";
import { FiscalDocumentError, stableNfseCancelKey, type FiscalDocument } from "./fiscal-document.types.js";

export type FiscalActionKind = "cancel" | "archive";
export type ReserveFiscalDocumentActionInput = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly documentId: string;
  readonly clientActionId: string;
  readonly action: FiscalActionKind;
  readonly reason: string | null;
  readonly now: Date;
  readonly leaseMs: number;
};
export type FiscalDocumentAction = {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly documentId: string;
  readonly clientActionId: string;
  readonly action: FiscalActionKind;
  readonly payloadDigest: string;
  readonly state: "PENDING" | "COMPLETED";
  readonly reason: string | null;
  readonly stableKey: string | null;
  readonly generation: number;
  readonly priorDocument: FiscalDocument | null;
  readonly result: FiscalDocument | null;
};
export type ReserveFiscalDocumentActionResult = {
  readonly action: FiscalDocumentAction;
  readonly document: FiscalDocument;
  readonly replayed: boolean;
  readonly pending: boolean;
};
export type CompleteFiscalDocumentActionInput = {
  readonly tenantId: string;
  readonly actionId: string;
  readonly generation: number;
  readonly outcome: "accepted" | "rejected" | "unknown";
  readonly code?: string;
  readonly providerEventId?: string;
  readonly now: Date;
};
export function fiscalCancelCompletion(
  providerCode: string | null | undefined,
  accessKey: string | null | undefined,
  input: CompleteFiscalDocumentActionInput,
) {
  const national = providerCode === "NATIONAL";
  const providerEventId = national
    ? (isNationalCancellationEventId(accessKey, input.providerEventId) ? input.providerEventId : undefined)
    : (isPrivateNfseProvider(providerCode) && typeof input.providerEventId === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(input.providerEventId) ? input.providerEventId : undefined);
  const outcome = national && input.outcome === "accepted" && !providerEventId ? "unknown" : input.outcome;
  return { outcome, acceptedStatus: national ? "CANCELLED" : "CANCELLING", providerEventId } as const;
}

export type ClaimedFiscalCancel = { readonly action: FiscalDocumentAction; readonly document: FiscalDocument };

export interface FiscalDocumentActionRepository {
  reserveAction(input: ReserveFiscalDocumentActionInput): Promise<ReserveFiscalDocumentActionResult>;
  completeAction(input: CompleteFiscalDocumentActionInput): Promise<FiscalDocument | undefined>;
  undoClosedIntent(tenantId: string, actionId: string, generation: number): Promise<void>;
  claimNextStalledCancel(tenantId: string, now: Date, leaseMs: number, providerCode?: string): Promise<ClaimedFiscalCancel | undefined>;
}

export function fiscalActionDigest(input: Pick<ReserveFiscalDocumentActionInput, "documentId" | "action" | "reason">): string {
  return createHash("sha256").update(JSON.stringify([input.documentId, input.action, input.reason])).digest("hex");
}

function actionConflict(reason: string): FiscalDocumentError {
  return new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", reason, "The fiscal action conflicts with the current document state.");
}

export class InMemoryFiscalDocumentActionRepository implements FiscalDocumentActionRepository {
  private readonly actions = new Map<string, FiscalDocumentAction>();

  constructor(private readonly documents: InMemoryFiscalDocumentRepository) {}

  async reserveAction(input: ReserveFiscalDocumentActionInput): Promise<ReserveFiscalDocumentActionResult> {
    const key = `${input.tenantId}:${input.actorId}:${input.clientActionId}`;
    const digest = fiscalActionDigest(input);
    const existing = this.actions.get(key);
    if (existing) {
      if (existing.payloadDigest !== digest) throw actionConflict("idempotency_conflict");
      const document = existing.result ?? await this.documents.findById(input.tenantId, input.documentId);
      if (!document) throw actionConflict("action_not_found");
      return { action: existing, document, replayed: true, pending: existing.state === "PENDING" };
    }
    const prior = await this.documents.findById(input.tenantId, input.documentId);
    if (!prior) throw actionConflict("action_not_found");
    if (input.action === "cancel" && prior.status !== "CONFIRMED") {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "cancel_invalid_state", "Only confirmed fiscal documents may be cancelled.");
    }
    if (input.action === "archive" && (prior.status !== "REJECTED" || prior.archivedAt)) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "archive_invalid_state", "Only unarchived rejected fiscal documents may be archived.");
    }
    const id = randomUUID();
    const generation = (prior.cancelGeneration ?? 0) + 1;
    const stableKey = input.action === "cancel" ? stableNfseCancelKey(input.documentId) : null;
    if (input.action === "cancel") {
      const reserved = this.documents.applyActionAtomically(input.tenantId, input.documentId,
        (current) => current.status === "CONFIRMED" && !current.archivedAt &&
          ["NONE", "FAILED"].includes(current.cancelDispatchState ?? "NONE") &&
          !current.refreshLeaseUntil && !["PENDING", "LEASED", "SENT"].includes(current.dispatchState),
        (current) => ({ ...current, status: current.providerCode === "NATIONAL" ? "CANCELLING" : current.status,
          cancelDispatchState: "SENT", cancelReason: input.reason,
          cancelFailureCode: current.providerCode === "NATIONAL" ? null : current.cancelFailureCode,
          cancelRequestedAt: input.now, cancelLeaseUntil: new Date(input.now.getTime() + input.leaseMs),
          cancelActionId: id, cancelGeneration: generation, updatedAt: input.now }));
      if (!reserved) throw actionConflict("cancel_in_progress");
      const action: FiscalDocumentAction = { id, tenantId: input.tenantId, actorId: input.actorId,
        documentId: input.documentId, clientActionId: input.clientActionId, action: input.action,
        payloadDigest: digest, state: "PENDING", reason: input.reason, stableKey, generation,
        priorDocument: prior, result: null };
      this.actions.set(key, action);
      return { action, document: reserved, replayed: false, pending: true };
    }
    const archived = this.documents.applyActionAtomically(input.tenantId, input.documentId,
      (current) => current.status === "REJECTED" && !current.archivedAt,
      (current) => ({ ...current, archivedAt: input.now, updatedAt: input.now }),
      { action: "archive", actorId: input.actorId, fromStatus: "REJECTED", toStatus: "REJECTED", occurredAt: input.now });
    if (!archived) throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "archive_invalid_state", "Only unarchived rejected fiscal documents may be archived.");
    const action: FiscalDocumentAction = { id, tenantId: input.tenantId, actorId: input.actorId,
      documentId: input.documentId, clientActionId: input.clientActionId, action: input.action,
      payloadDigest: digest, state: "COMPLETED", reason: null, stableKey: null, generation: 0,
      priorDocument: null, result: archived };
    this.actions.set(key, action);
    return { action, document: archived, replayed: false, pending: false };
  }

  async completeAction(input: CompleteFiscalDocumentActionInput): Promise<FiscalDocument | undefined> {
    const entry = [...this.actions.entries()].find(([, action]) => action.tenantId === input.tenantId && action.id === input.actionId);
    if (!entry) return undefined;
    const [key, action] = entry;
    if (action.state === "COMPLETED") return action.result ?? undefined;
    if (action.generation !== input.generation) return undefined;
    const document = await this.documents.findById(input.tenantId, action.documentId);
    if (!document) return undefined;
    const { outcome, acceptedStatus, providerEventId } = fiscalCancelCompletion(document.providerCode, document.accessKey, input);
    const next = this.documents.applyActionAtomically(input.tenantId, action.documentId,
      (current) => (current.status === "CONFIRMED" ||
          (current.providerCode === "NATIONAL" && current.status === "CANCELLING")) && current.cancelDispatchState === "SENT" &&
        current.cancelGeneration === input.generation && current.cancelActionId === action.id,
      (current) => outcome === "accepted"
        ? { ...current, status: acceptedStatus, cancelledAt: acceptedStatus === "CANCELLED" ? input.now : current.cancelledAt,
            cancelDispatchState: "DONE", cancelLeaseUntil: null, updatedAt: input.now }
        : outcome === "rejected"
          ? { ...current, status: "CONFIRMED", cancelDispatchState: "FAILED", cancelReason: null, cancelRequestedAt: null,
            cancelActionId: null, cancelLeaseUntil: null, cancelFailureCode: input.code ?? "cancel_refused", updatedAt: input.now }
          : { ...current, status: current.providerCode === "NATIONAL" ? "CANCELLING" : current.status,
              cancelDispatchState: "UNKNOWN", cancelLeaseUntil: new Date(input.now.getTime() + 60_000), updatedAt: input.now },
      outcome === "accepted" ? { action: "cancel", actorId: action.actorId, fromStatus: document.status,
        toStatus: acceptedStatus, providerReference: providerEventId, reasonCode: "accepted", occurredAt: input.now } : undefined);
    if (!next) return undefined;
    this.actions.set(key, { ...action, state: outcome === "unknown" ? "PENDING" : "COMPLETED",
      result: outcome === "unknown" ? null : next });
    return next;
  }

  async undoClosedIntent(tenantId: string, actionId: string, generation: number): Promise<void> {
    const entry = [...this.actions.entries()].find(([, action]) => action.tenantId === tenantId && action.id === actionId);
    if (!entry) return;
    const [key, action] = entry;
    if (action.state !== "PENDING" || action.generation !== generation || !action.priorDocument) return;
    const restored = this.documents.applyActionAtomically(tenantId, action.documentId,
      (current) => current.cancelActionId === actionId && current.cancelGeneration === generation && current.cancelDispatchState === "SENT",
      () => action.priorDocument!);
    if (restored) this.actions.delete(key);
  }

  async claimNextStalledCancel(tenantId: string, now: Date, leaseMs: number, providerCode?: string): Promise<ClaimedFiscalCancel | undefined> {
    const document = this.documents.claimStalledCancelAtomically(tenantId, now, leaseMs, providerCode);
    if (!document?.cancelActionId) return undefined;
    const entry = [...this.actions.entries()].find(([, action]) => action.tenantId === tenantId &&
      action.id === document.cancelActionId && action.state === "PENDING");
    if (!entry) return undefined;
    const [key, action] = entry;
    const claimed = { ...action, generation: document.cancelGeneration! };
    this.actions.set(key, claimed);
    return { action: claimed, document };
  }
}
