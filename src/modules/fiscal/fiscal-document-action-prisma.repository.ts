import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { mapDocumentRow, type DocumentRow } from "./fiscal-document-prisma.repository.js";
import { FiscalDocumentError, stableNfseCancelKey, type FiscalDocument } from "./fiscal-document.types.js";
import {
  fiscalActionDigest,
  fiscalCancelCompletion,
  type CompleteFiscalDocumentActionInput,
  type ClaimedFiscalCancel,
  type FiscalDocumentAction,
  type FiscalDocumentActionRepository,
  type ReserveFiscalDocumentActionInput,
  type ReserveFiscalDocumentActionResult,
} from "./fiscal-document-action.repository.js";

function conflict(reason: string): FiscalDocumentError {
  return new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", reason, "The fiscal action conflicts with the current document state.");
}

type PriorCancelState = {
  cancelDispatchState: string;
  cancelGeneration: number;
  cancelActionId: string | null;
  cancelReason: string | null;
  cancelRequestedAt: string | null;
  cancelFailureCode: string | null;
  cancelLeaseUntil: string | null;
  updatedAt: string;
  updatedBy: string;
};

function priorCancelState(row: {
  cancel_dispatch_state: string; cancel_generation: number; cancel_action_id: string | null;
  cancel_reason: string | null; cancel_requested_at: Date | null; cancel_failure_code: string | null;
  cancel_lease_until: Date | null; updated_at: Date; updated_by: string;
}): PriorCancelState {
  return {
    cancelDispatchState: row.cancel_dispatch_state, cancelGeneration: row.cancel_generation,
    cancelActionId: row.cancel_action_id, cancelReason: row.cancel_reason,
    cancelRequestedAt: row.cancel_requested_at?.toISOString() ?? null,
    cancelFailureCode: row.cancel_failure_code, cancelLeaseUntil: row.cancel_lease_until?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(), updatedBy: row.updated_by,
  };
}

function mapAction(row: {
  id: string; tenant_id: string; document_id: string; actor_id: string; client_action_id: string;
  action: string; payload_digest: string; state: string; reason: string | null; stable_key: string | null;
  generation: number;
}, document: FiscalDocument | null): FiscalDocumentAction {
  return { id: row.id, tenantId: row.tenant_id, documentId: row.document_id, actorId: row.actor_id,
    clientActionId: row.client_action_id, action: row.action as FiscalDocumentAction["action"],
    payloadDigest: row.payload_digest, state: row.state as FiscalDocumentAction["state"],
    reason: row.reason, stableKey: row.stable_key, generation: row.generation,
    priorDocument: null, result: row.state === "COMPLETED" ? document : null };
}

export class PrismaFiscalDocumentActionRepository implements FiscalDocumentActionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async reserveAction(input: ReserveFiscalDocumentActionInput): Promise<ReserveFiscalDocumentActionResult> {
    const digest = fiscalActionDigest(input);
    try {
      return await withTenantRls(this.prisma, input.tenantId, async (tx) => {
        const existing = await tx.fiscalDocumentAction.findFirst({ where: {
          tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId,
        } });
        if (existing) {
          if (existing.payload_digest !== digest) throw conflict("idempotency_conflict");
          const document = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: existing.document_id } });
          if (!document) throw conflict("action_not_found");
          return { action: mapAction(existing, mapDocumentRow(document)), document: mapDocumentRow(document),
            replayed: true, pending: existing.state === "PENDING" };
        }
        const document = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: input.documentId } });
        if (!document) throw conflict("action_not_found");
        if (input.action === "cancel" && document.status !== "CONFIRMED") {
          throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "cancel_invalid_state", "Only confirmed fiscal documents may be cancelled.");
        }
        if (input.action === "archive" && (document.status !== "REJECTED" || document.archived_at)) {
          throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "archive_invalid_state", "Only unarchived rejected fiscal documents may be archived.");
        }
        const generation = input.action === "cancel" ? document.cancel_generation + 1 : 0;
        const action = await tx.fiscalDocumentAction.create({ data: {
          tenant_id: input.tenantId, document_id: input.documentId, actor_id: input.actorId,
          client_action_id: input.clientActionId, action: input.action, payload_digest: digest,
          state: "PENDING", reason: input.reason,
          stable_key: input.action === "cancel" ? stableNfseCancelKey(input.documentId) : null,
          generation,
          prior_snapshot: input.action === "cancel" ? priorCancelState(document) as unknown as Prisma.InputJsonValue : Prisma.JsonNull,
          created_at: input.now, updated_at: input.now,
        } });
        if (input.action === "cancel") {
          const intent = input;
          const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
          const updated = await tx.$queryRaw<DocumentRow[]>`
            UPDATE fiscal_documents
               SET status = CASE WHEN provider_code = 'NATIONAL' THEN 'CANCELLING' ELSE status END,
                   cancel_dispatch_state = 'SENT',
                   cancel_failure_code = CASE WHEN provider_code = 'NATIONAL' THEN NULL ELSE cancel_failure_code END,
                   cancel_reason = ${intent.reason},
                   cancel_requested_at = ${intent.now},
                   cancel_lease_until = ${leaseUntil},
                   cancel_action_id = ${action.id}::uuid,
                   cancel_generation = ${generation},
                   updated_at = ${intent.now}, updated_by = ${intent.actorId}::uuid
             WHERE tenant_id = ${intent.tenantId}::uuid AND id = ${intent.documentId}::uuid
               AND status = 'CONFIRMED' AND archived_at IS NULL
               AND cancel_dispatch_state IN ('NONE','FAILED')
               AND cancel_generation = ${document.cancel_generation}
               AND refresh_lease_until IS NULL
               AND dispatch_state NOT IN ('PENDING','LEASED','SENT')
            RETURNING *`;
          if (updated.length !== 1) throw conflict("cancel_in_progress");
        } else {
          const updated = await tx.fiscalDocument.updateMany({ where: {
            tenant_id: input.tenantId, id: input.documentId, status: "REJECTED", archived_at: null,
          }, data: { archived_at: input.now, updated_at: input.now, updated_by: input.actorId } });
          if (updated.count !== 1) throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "archive_invalid_state", "Only unarchived rejected fiscal documents may be archived.");
          await tx.fiscalDocumentEvent.create({ data: {
            tenant_id: input.tenantId, document_id: input.documentId, action: "archive",
            from_status: "REJECTED", to_status: "REJECTED", actor_id: input.actorId, occurred_at: input.now,
          } });
          await tx.fiscalDocumentAction.update({ where: { id: action.id }, data: {
            state: "COMPLETED", result: { status: "REJECTED", archivedAt: input.now.toISOString() }, updated_at: input.now,
          } });
        }
        const stored = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: input.documentId } });
        if (!stored) throw conflict("action_not_found");
        const mapped = mapDocumentRow(stored);
        return { action: mapAction({ ...action, state: input.action === "archive" ? "COMPLETED" : "PENDING" }, mapped),
          document: mapped, replayed: false, pending: input.action === "cancel" };
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      // A disputa pela chave de replay foi resolvida por outra transação; ler o resultado comprometido.
      return withTenantRls(this.prisma, input.tenantId, async (tx) => {
        const existing = await tx.fiscalDocumentAction.findFirst({ where: {
          tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId,
        } });
        if (!existing || existing.payload_digest !== digest) throw conflict("idempotency_conflict");
        const document = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: existing.document_id } });
        if (!document) throw conflict("action_not_found");
        const mapped = mapDocumentRow(document);
        return { action: mapAction(existing, mapped), document: mapped, replayed: true, pending: existing.state === "PENDING" };
      });
    }
  }

  async completeAction(input: CompleteFiscalDocumentActionInput): Promise<FiscalDocument | undefined> {
    return withTenantRls(this.prisma, input.tenantId, async (tx) => {
      const action = await tx.fiscalDocumentAction.findFirst({ where: { tenant_id: input.tenantId, id: input.actionId } });
      if (!action) return undefined;
      const current = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: action.document_id } });
      if (!current) return undefined;
      if (action.state === "COMPLETED") return mapDocumentRow(current);
      const { outcome, acceptedStatus, providerEventId } = fiscalCancelCompletion(current.provider_code, current.access_key, input);
      if (current.status !== "CONFIRMED" && !(current.provider_code === "NATIONAL" && current.status === "CANCELLING")) {
        return undefined;
      }
      if (outcome === "accepted") {
        const updated = await tx.$queryRaw<DocumentRow[]>`
          UPDATE fiscal_documents
             SET status = ${acceptedStatus}, cancel_dispatch_state = 'DONE', cancel_lease_until = NULL,
                 cancelled_at = CASE WHEN ${acceptedStatus} = 'CANCELLED' THEN ${input.now} ELSE cancelled_at END,
                 updated_at = ${input.now}, updated_by = ${action.actor_id}::uuid
           WHERE tenant_id = ${input.tenantId}::uuid AND id = ${action.document_id}::uuid
             AND status = ${current.status} AND cancel_dispatch_state = 'SENT'
             AND cancel_action_id = ${action.id}::uuid
             AND cancel_generation = ${input.generation}
          RETURNING *`;
        if (updated.length !== 1) return undefined;
      } else {
        const data = outcome === "rejected"
          ? { status: "CONFIRMED", cancel_dispatch_state: "FAILED", cancel_reason: null, cancel_requested_at: null,
            cancel_action_id: null, cancel_lease_until: null, cancel_failure_code: input.code ?? "cancel_refused",
            updated_at: input.now, updated_by: action.actor_id }
          : { status: current.provider_code === "NATIONAL" ? "CANCELLING" : current.status,
            cancel_dispatch_state: "UNKNOWN", cancel_lease_until: new Date(input.now.getTime() + 60_000), updated_at: input.now,
            updated_by: action.actor_id };
        const changed = await tx.fiscalDocument.updateMany({ where: {
          tenant_id: input.tenantId, id: action.document_id, status: current.status,
          cancel_dispatch_state: "SENT", cancel_action_id: action.id, cancel_generation: input.generation,
        }, data });
        if (changed.count !== 1) return undefined;
      }
      if (outcome === "accepted") await tx.fiscalDocumentEvent.create({ data: {
        tenant_id: input.tenantId, document_id: action.document_id, action: "cancel",
        from_status: current.status, to_status: acceptedStatus, actor_id: action.actor_id,
        provider_reference: providerEventId, reason_code: "accepted", occurred_at: input.now,
      } });
      if (outcome !== "unknown") await tx.fiscalDocumentAction.update({ where: { id: action.id }, data: {
        state: "COMPLETED", result: { status: outcome === "accepted" ? acceptedStatus : "CONFIRMED",
          code: input.code ?? null }, updated_at: input.now,
      } });
      const stored = await tx.fiscalDocument.findFirst({ where: { tenant_id: input.tenantId, id: action.document_id } });
      return stored ? mapDocumentRow(stored) : undefined;
    });
  }

  async undoClosedIntent(tenantId: string, actionId: string, generation: number): Promise<void> {
    await withTenantRls(this.prisma, tenantId, async (tx) => {
      const action = await tx.fiscalDocumentAction.findFirst({ where: { tenant_id: tenantId, id: actionId } });
      if (!action || action.state !== "PENDING" || action.generation !== generation || !action.prior_snapshot) return;
      const prior = action.prior_snapshot as PriorCancelState;
      const restored = await tx.fiscalDocument.updateMany({ where: {
        tenant_id: tenantId, id: action.document_id, cancel_dispatch_state: "SENT",
        OR: [{ status: "CONFIRMED" }, { provider_code: "NATIONAL", status: "CANCELLING" }],
        cancel_action_id: actionId, cancel_generation: generation,
      }, data: {
        status: "CONFIRMED", cancel_dispatch_state: prior.cancelDispatchState, cancel_generation: prior.cancelGeneration,
        cancel_action_id: prior.cancelActionId, cancel_reason: prior.cancelReason,
        cancel_requested_at: prior.cancelRequestedAt ? new Date(prior.cancelRequestedAt) : null,
        cancel_failure_code: prior.cancelFailureCode,
        cancel_lease_until: prior.cancelLeaseUntil ? new Date(prior.cancelLeaseUntil) : null,
        updated_at: new Date(prior.updatedAt), updated_by: prior.updatedBy,
      } });
      if (restored.count !== 1) throw conflict("cancel_intent_superseded");
      await tx.fiscalDocumentAction.delete({ where: { id: actionId } });
    });
  }

  async claimNextStalledCancel(tenantId: string, now: Date, leaseMs: number, providerCode?: string): Promise<ClaimedFiscalCancel | undefined> {
    const providerFilter = providerCode === undefined ? Prisma.empty : Prisma.sql`AND provider_code = ${providerCode}`;
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const [candidate] = await tx.$queryRaw<DocumentRow[]>`
        SELECT * FROM fiscal_documents
         WHERE tenant_id = ${tenantId}::uuid
           AND (status = 'CONFIRMED' OR (provider_code = 'NATIONAL' AND status = 'CANCELLING'))
           ${providerFilter}
           AND cancel_dispatch_state IN ('SENT','UNKNOWN')
           AND cancel_action_id IS NOT NULL
           AND cancel_lease_until <= ${now}
           AND refresh_lease_until IS NULL
         ORDER BY cancel_lease_until, created_at
         LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!candidate?.cancel_action_id) return undefined;
      const action = await tx.fiscalDocumentAction.findFirst({ where: {
        tenant_id: tenantId, id: candidate.cancel_action_id, state: "PENDING",
      } });
      if (!action) return undefined;
      const generation = candidate.cancel_generation + 1;
      const document = await tx.fiscalDocument.update({ where: { id: candidate.id }, data: {
        cancel_dispatch_state: "SENT", cancel_generation: generation,
        cancel_lease_until: new Date(now.getTime() + leaseMs),
      } });
      const claimedAction = await tx.fiscalDocumentAction.update({ where: { id: action.id }, data: {
        generation, updated_at: now,
      } });
      return { action: mapAction(claimedAction, null), document: mapDocumentRow(document) };
    });
  }
}
