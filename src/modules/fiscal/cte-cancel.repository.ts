
import { createHash, randomUUID } from "node:crypto";
import type { FiscalCteCancelAction } from "@prisma/client";

import { FiscalDocumentError } from "./fiscal-document.types.js";

export const FISCAL_CTE_LIVE_STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED"] as const;
const CANCEL_OPEN_STATES = ["PENDING", "UNKNOWN"] as const;
export const CTE_CANCEL_LEASE_MS = 30_000;

export type CteDocument = {
  id: string;
  tenant_id: string;
  yard_id: string;
  process_id: string;
  status: string;
  number: number;
  issuer_document: string;
  environment: string;
  access_key: string | null;
  cancelled_at: Date | null;
};

export type CteProcessDocument = {
  id: string;
  documentType: "CTE";
  status: string;
  number: number;
  canOpen: false;
  chargeId: null;
  issuedAt: string | null;
};

export type CteProcessDetails = {
  readonly totalAmount: string | null;
  readonly currency: string | null;
  readonly recipientName: string | null;
  readonly origin: string | null;
  readonly destination: string | null;
  readonly accessKey: string | null;
  readonly yardName: string | null;
};

export type CteProcessReadRow = CteProcessDocument & {
  readonly yardId: string;
  readonly details: CteProcessDetails;
};

export type CteCancelIntent = FiscalCteCancelAction;
export type CteCancelResolution = "COMPLETED" | "FAILED" | "UNKNOWN";

export type CteCancelIdentity = Pick<CteCancelIntent, "tenant_id" | "document_id" | "actor_id" | "client_action_id" | "reason">;
export type CteCancelInput = CteCancelIdentity & { now: Date };
export type CteCancelReservation = { document: CteDocument; intent: CteCancelIntent; mode: "send" | "lookup" | "replay" };
export type CteCancelSnapshot = { document: CteDocument; intent: CteCancelIntent };

export interface CteCancelTransaction {
  document: CteDocument;
  findByActorKey(actorId: string, clientActionId: string): Promise<CteCancelIntent | null>;
  findOpen(): Promise<CteCancelIntent | null>;
  insert(intent: CteCancelIntent): Promise<CteCancelIntent>;
  update(intent: CteCancelIntent): Promise<CteCancelIntent>;
  cancelDocument(intent: CteCancelIntent, now: Date): Promise<CteDocument>;
}

export function cteCancelError(status: number, reason: string, message: string): FiscalDocumentError {
  return new FiscalDocumentError(status, reason.toUpperCase(), reason, message);
}

function digest(input: CteCancelIdentity): string {
  return createHash("sha256").update(JSON.stringify([input.document_id, input.reason])).digest("hex");
}

function lease(now: Date): Date {
  return new Date(now.getTime() + CTE_CANCEL_LEASE_MS);
}

function isOpen(intent: CteCancelIntent): boolean {
  return intent.state === "PENDING" || intent.state === "UNKNOWN";
}

export abstract class CteCancelRepository {
  abstract findById(tenantId: string, documentId: string): Promise<CteDocument | null>;
  abstract listForProcess(tenantId: string, processId: string, yardId: string): Promise<CteProcessReadRow[]>;
  abstract listDue(tenantId: string, now: Date, limit: number): Promise<CteCancelIdentity[]>;
  protected abstract withDocument<T>(tenantId: string, documentId: string, work: (tx: CteCancelTransaction) => Promise<T>): Promise<T>;

  reserveCteCancel(input: CteCancelInput, lookupOnly = false): Promise<CteCancelReservation> {
    return this.withDocument(input.tenant_id, input.document_id, async (tx) => {
      const document = tx.document;
      const previous = await tx.findByActorKey(input.actor_id, input.client_action_id);
      const payload = digest(input);
      if (previous) {
        if (previous.payload_digest !== payload) {
          throw cteCancelError(409, "idempotency_conflict", "A chave já foi usada para outro pedido.");
        }
        if (!isOpen(previous) || (previous.lease_until && previous.lease_until > input.now)) {
          return { document, intent: previous, mode: "replay" };
        }
        const intent = await tx.update({
          ...previous, generation: previous.generation + 1, lease_until: lease(input.now), updated_at: input.now,
        });
        return { document, intent, mode: "lookup" };
      }
      if (lookupOnly || document.status !== "CONFIRMED") {
        throw cteCancelError(422, "cte_cancel_invalid_state", "Somente CT-e confirmado pode ser cancelado.");
      }
      if (await tx.findOpen()) {
        throw cteCancelError(409, "cte_cancel_in_flight", "Já existe um cancelamento de CT-e em andamento.");
      }
      const id = randomUUID();
      const intent = await tx.insert({
        id,
        tenant_id: input.tenant_id,
        document_id: input.document_id,
        actor_id: input.actor_id,
        client_action_id: input.client_action_id,
        payload_digest: payload,
        reason: input.reason,
        stable_key: `cte-cancel-${id}`,
        state: "PENDING",
        failure_code: null,
        generation: 1,
        lease_until: lease(input.now),
        created_at: input.now,
        updated_at: input.now,
      });
      return { document, intent, mode: "send" };
    });
  }

  finishCteCancel(claim: CteCancelIntent, outcome: CteCancelResolution, code: string | null, now: Date): Promise<CteCancelSnapshot> {
    return this.withDocument(claim.tenant_id, claim.document_id, async (tx) => {
      const intent = await tx.findByActorKey(claim.actor_id, claim.client_action_id);
      if (!intent || intent.id !== claim.id) {
        throw cteCancelError(404, "not_found", "Pedido de cancelamento inexistente.");
      }
      if (!isOpen(intent) || intent.generation !== claim.generation) return { document: tx.document, intent };
      const document = outcome === "COMPLETED" && tx.document.status === "CONFIRMED"
        ? await tx.cancelDocument(intent, now)
        : tx.document;
      const state = outcome === "COMPLETED" && document.status !== "CANCELLED" ? "UNKNOWN" : outcome;
      return {
        document,
        intent: await tx.update({
          ...intent, state, failure_code: code, lease_until: null, updated_at: now,
        }),
      };
    });
  }
}

export class InMemoryCteCancelRepository extends CteCancelRepository {
  private readonly documents = new Map<string, CteDocument>();
  private readonly intents = new Map<string, CteCancelIntent>();
  private pending: Promise<unknown> = Promise.resolve();

  seed(document: CteDocument): void {
    this.documents.set(`${document.tenant_id}:${document.id}`, { ...document });
  }

  reset(): void {
    this.documents.clear();
    this.intents.clear();
  }

  async findById(tenantId: string, documentId: string): Promise<CteDocument | null> {
    return this.documents.get(`${tenantId}:${documentId}`) ?? null;
  }

  async listByProcessIds(tenantId: string, processIds: string[]): Promise<CteDocument[]> {
    return [...this.documents.values()].filter((row) => row.tenant_id === tenantId && processIds.includes(row.process_id));
  }

  async listForProcess(tenantId: string, processId: string, yardId: string): Promise<CteProcessReadRow[]> {
    const documents = await this.listByProcessIds(tenantId, [processId]);
    return documents.filter((document) => document.yard_id === yardId).map((document) => ({
      id: document.id, documentType: "CTE", status: document.status, number: document.number,
      canOpen: false, chargeId: null, issuedAt: null, yardId: document.yard_id,
      details: {
        totalAmount: null, currency: null, recipientName: null, origin: null, destination: null,
        accessKey: document.access_key, yardName: null,
      },
    }));
  }

  async listDue(tenantId: string, now: Date, limit: number): Promise<CteCancelIdentity[]> {
    const cutoff = now.getTime() - CTE_CANCEL_LEASE_MS;
    return [...this.intents.values()].filter((row) => row.tenant_id === tenantId && isOpen(row)
      && (row.lease_until ? row.lease_until <= now : row.updated_at.getTime() <= cutoff))
      .slice(0, limit);
  }

  protected withDocument<T>(tenantId: string, documentId: string, work: (tx: CteCancelTransaction) => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      const document = await this.findById(tenantId, documentId);
      if (!document) throw cteCancelError(404, "not_found", "Impound process was not found.");
      const store = async (intent: CteCancelIntent) => {
        this.intents.set(intent.id, intent);
        return intent;
      };
      return work({
        document,
        findByActorKey: async (actorId, clientActionId) => [...this.intents.values()].find((row) =>
          row.tenant_id === tenantId && row.actor_id === actorId && row.client_action_id === clientActionId) ?? null,
        findOpen: async () => [...this.intents.values()].find((row) =>
          row.tenant_id === tenantId && row.document_id === documentId && isOpen(row)) ?? null,
        insert: store,
        update: store,
        cancelDocument: async (_intent, now) => {
          const cancelled = { ...document, status: "CANCELLED", cancelled_at: now };
          this.seed(cancelled);
          return cancelled;
        },
      });
    });
    this.pending = result.catch(() => undefined);
    return result;
  }
}

export { CANCEL_OPEN_STATES };
