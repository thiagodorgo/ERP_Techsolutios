
import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  CANCEL_OPEN_STATES,
  CTE_CANCEL_LEASE_MS,
  CteCancelRepository,
  cteCancelError,
  type CteCancelIdentity,
  type CteCancelInput,
  type CteCancelReservation,
  type CteCancelTransaction,
  type CteDocument,
  type CteProcessReadRow,
} from "./cte-cancel.repository.js";

const documentFields = {
  id: true, tenant_id: true, yard_id: true, process_id: true, status: true,
  number: true, issuer_document: true, environment: true, access_key: true, cancelled_at: true,
} satisfies Prisma.FiscalCteDocumentSelect;

export class PrismaCteCancelRepository extends CteCancelRepository {
  constructor(private readonly client: PrismaClient) { super(); }

  findById(tenantId: string, documentId: string): Promise<CteDocument | null> {
    return withTenantRls(this.client, tenantId, (tx) => tx.fiscalCteDocument.findUnique({
      where: { tenant_id_id: { tenant_id: tenantId, id: documentId } },
      select: documentFields,
    }));
  }

  async listForProcess(tenantId: string, processId: string, yardId: string): Promise<CteProcessReadRow[]> {
    const rows = await withTenantRls(this.client, tenantId, (tx) => tx.fiscalCteDocument.findMany({
      where: { tenant_id: tenantId, process_id: processId, process: { tenant_id: tenantId, yard_id: yardId } },
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      select: { id: true, status: true, number: true, confirmed_at: true, yard_id: true },
    }));
    return rows.map(({ id, status, number, confirmed_at, yard_id }) => ({
      id, documentType: "CTE", status, number, canOpen: false, chargeId: null,
      issuedAt: confirmed_at?.toISOString() ?? null, yardId: yard_id,
    }));
  }

  listDue(tenantId: string, now: Date, limit: number): Promise<CteCancelIdentity[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.fiscalCteCancelAction.findMany({
      where: {
        tenant_id: tenantId, state: { in: [...CANCEL_OPEN_STATES] },
        OR: [
          { lease_until: { lte: now } },
          { lease_until: null, updated_at: { lte: new Date(now.getTime() - CTE_CANCEL_LEASE_MS) } },
        ],
      },
      orderBy: [{ updated_at: "asc" }, { id: "asc" }],
      take: limit,
      select: { tenant_id: true, document_id: true, actor_id: true, client_action_id: true, reason: true },
    }));
  }

  override async reserveCteCancel(input: CteCancelInput, lookupOnly = false): Promise<CteCancelReservation> {
    try {
      return await super.reserveCteCancel(input, lookupOnly);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      // Requests on distinct documents hold different document locks. Resolve the actor key
      // against the committed winner after rolling back the losing transaction.
      const winner = await withTenantRls(this.client, input.tenant_id, (tx) => tx.fiscalCteCancelAction.findUnique({
        where: { tenant_id_actor_id_client_action_id: {
          tenant_id: input.tenant_id, actor_id: input.actor_id, client_action_id: input.client_action_id,
        } },
      }));
      if (!winner) throw error;
      return super.reserveCteCancel(input, lookupOnly);
    }
  }

  protected withDocument<T>(tenantId: string, documentId: string, work: (tx: CteCancelTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<CteDocument[]>`
        SELECT id, tenant_id, yard_id, process_id, status, number, issuer_document, environment, access_key, cancelled_at
        FROM fiscal_cte_documents WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
        FOR UPDATE
      `;
      const document = rows[0];
      if (!document) throw cteCancelError(404, "not_found", "Impound process was not found.");
      return work({
        document,
        findByActorKey: (actorId, clientActionId) => tx.fiscalCteCancelAction.findUnique({
          where: { tenant_id_actor_id_client_action_id: { tenant_id: tenantId, actor_id: actorId, client_action_id: clientActionId } },
        }),
        findOpen: () => tx.fiscalCteCancelAction.findFirst({
          where: { tenant_id: tenantId, document_id: documentId, state: { in: [...CANCEL_OPEN_STATES] } },
        }),
        insert: (data) => tx.fiscalCteCancelAction.create({ data }),
        update: (intent) => tx.fiscalCteCancelAction.update({
          where: { tenant_id_document_id_id: { tenant_id: tenantId, document_id: documentId, id: intent.id } },
          data: {
            state: intent.state, lease_until: intent.lease_until, failure_code: intent.failure_code,
            generation: intent.generation, updated_at: intent.updated_at,
          },
        }),
        cancelDocument: (intent, now) => tx.fiscalCteDocument.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: documentId }, status: "CONFIRMED" },
          data: {
            status: "CANCELLED", // CTE_CANCEL_DIRECT
            cancelled_at: now, cancel_reason: intent.reason, cancel_action_id: intent.id, updated_at: now,
          },
          select: documentFields,
        }),
      });
    }, { isolationLevel: "ReadCommitted" });
  }
}
