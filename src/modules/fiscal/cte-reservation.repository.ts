import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { ProcessPartyRole } from "../parties/process-party.types.js";
import { PrismaCteTransportRouteRepository } from "./cte-transport-route.repository.js";
import { resolveLatestCteTransportRoute } from "./cte-transport-route.js";
import { FiscalDocumentError } from "./fiscal-document.types.js";
import { buildRecipientFromRole } from "./fiscal-document.validators.js";
import { reserveCteNumberInTx, type CteSequenceKey } from "./fiscal-sequence.repository.js";

type ReservationIdentity = {
  tenantId: string;
  processId: string;
  actorId: string;
  clientActionId: string;
  payloadDigest: string;
};

type PreparedCte = {
  sequence: Omit<CteSequenceKey, "tenantId">;
  yardId: string;
  profileVersion: number;
  confirmationVersion: number;
  recipient: ProcessPartyRole;
  stateRegistration?: string;
  serviceSnapshot: Prisma.InputJsonObject;
  items: readonly { chargeId: string; classificationId: string }[];
};

type ReservationSteps = {
  authorize(tx: Prisma.TransactionClient, yardId: string | null): Promise<void>;
  prepare(tx: Prisma.TransactionClient): Promise<PreparedCte>;
};

function failure(status: number, reason: string, message: string): FiscalDocumentError {
  return new FiscalDocumentError(status, reason.toUpperCase(), reason, message);
}

type CteLedgerRow = { id: string; total_amount: Prisma.Decimal; currency: string; settled_at: Date | null };

export async function readSettledCteLedgerInTx(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  scope: { tenantId: string; processId: string },
  chargeIds: readonly string[],
) {
  if (!chargeIds.length || new Set(chargeIds).size !== chargeIds.length) {
    throw failure(422, "cte_without_billable_transport", "Informe os encargos distintos de transporte para emissão.");
  }
  const ids = Prisma.join(chargeIds.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await tx.$queryRaw<CteLedgerRow[]>`
    SELECT id, total_amount, currency, settled_at FROM process_charges
    WHERE tenant_id = ${scope.tenantId}::uuid AND process_id = ${scope.processId}::uuid AND id IN (${ids})
    ORDER BY id FOR UPDATE
  `;
  if (rows.length !== chargeIds.length || rows.some((row) => !row.total_amount.gt(0))) {
    throw failure(422, "cte_without_billable_transport", "O CT-e exige encargos de transporte com valor positivo.");
  }
  if (rows.some((row) => !row.settled_at)) {
    throw failure(422, "charge_not_settled", "Liquide todos os encargos de transporte antes de emitir.");
  }
  const currency = rows[0]!.currency;
  if (rows.some((row) => row.currency !== currency)) {
    throw failure(422, "cte_mixed_currency", "Os encargos do CT-e devem ter a mesma moeda.");
  }
  return {
    currency,
    amounts: new Map(rows.map((row) => [row.id, row.total_amount])),
    total: rows.reduce((total, row) => total.plus(row.total_amount), new Prisma.Decimal(0)),
  };
}

export class PrismaCteReservationRepository {
  constructor(private readonly client: PrismaClient) {}

  // The emission composition supplies eligibility, scope and approved evidence inside this transaction.
  reserve(identity: ReservationIdentity, steps: ReservationSteps) {
    const { tenantId, processId, actorId, clientActionId, payloadDigest } = identity;
    const key = { tenant_id: tenantId, actor_id: actorId, client_action_id: clientActionId };
    // Validate the current scope before returning an idempotent result.
    const replay = async (tx: Prisma.TransactionClient) => {
      const previous = await tx.fiscalCteDocument.findUnique({ where: { tenant_id_actor_id_client_action_id: key } });
      if (!previous) return null;
      if (previous.process_id !== processId || previous.payload_digest !== payloadDigest) {
        throw failure(409, "idempotency_conflict", "A chave já foi usada em outro pedido fiscal.");
      }
      return { document: previous, replayed: true as const };
    };
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [process] = await tx.$queryRaw<Array<{ id: string; yard_id: string | null; status: string }>>`
        SELECT id, yard_id, status FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        FOR UPDATE
      `;
      if (!process) throw failure(404, "process_not_found", "Processo não encontrado.");
      await steps.authorize(tx, process.yard_id);
      const existing = await replay(tx);
      if (existing) return existing;

      const prepared = await steps.prepare(tx);
      if (process.yard_id !== prepared.yardId) {
        throw failure(404, "process_not_found", "Processo não encontrado.");
      }

      const { route, documentType } = await resolveLatestCteTransportRoute(
        new PrismaCteTransportRouteRepository(tx), { tenantId, processId }, String(prepared.confirmationVersion),
      );
      if (documentType !== "CTE") {
        throw failure(422, "cte_route_requires_nfse", "O transporte no mesmo município segue a emissão de NFS-e.");
      }
      if (process.status !== "RELEASED") {
        throw failure(422, "process_not_released", "Libere o processo antes de emitir CT-e.");
      }
      if (prepared.recipient.tenantId !== tenantId || prepared.recipient.processId !== processId) {
        throw failure(404, "process_not_found", "Processo não encontrado.");
      }
      const recipient = buildRecipientFromRole(prepared.recipient, { stateRegistration: prepared.stateRegistration });
      const items = [...prepared.items].sort((left, right) => left.chargeId.localeCompare(right.chargeId));
      const { total, currency, amounts } = await readSettledCteLedgerInTx(tx, { tenantId, processId }, items.map((item) => item.chargeId));
      const number = await reserveCteNumberInTx(tx, { ...prepared.sequence, tenantId });
      const document = await tx.fiscalCteDocument.create({
        data: {
          ...key, process_id: processId, yard_id: prepared.yardId, payload_digest: payloadDigest,
          profile_version: prepared.profileVersion, confirmation_version: prepared.confirmationVersion,
          issuer_document: prepared.sequence.issuerDocument, series: prepared.sequence.series,
          environment: prepared.sequence.environment, number, total_amount: total, currency,
          recipient_role: recipient.role, recipient_snapshot: { ...recipient },
          service_snapshot: {
            ...prepared.serviceSnapshot, origin: { ...route.origin }, destination: { ...route.destination },
            confirmationVersion: route.confirmationVersion, confirmedAt: route.confirmedAt.toISOString(),
          },
          status: "DRAFT", dispatch_state: "PENDING",
        },
      });
      await tx.fiscalCteItem.createMany({ data: items.map((item) => ({
        tenant_id: tenantId, document_id: document.id, charge_id: item.chargeId,
        classification_id: item.classificationId, amount_snapshot: amounts.get(item.chargeId)!,
      })) });
      return { document, replayed: false as const };
    }, { isolationLevel: "ReadCommitted" }).catch(async (error: unknown) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      // Same-process replays are serialized by the process lock. A key reused on
      // another process can still conflict at insertion without consuming a number.
      const keyAlreadyUsed = await withTenantRls(this.client, tenantId, (tx) => tx.fiscalCteDocument.findUnique({
        where: { tenant_id_actor_id_client_action_id: key }, select: { id: true },
      }));
      if (keyAlreadyUsed) throw failure(409, "idempotency_conflict", "A chave já foi usada em outro pedido fiscal.");
      throw failure(409, "cte_reservation_conflict", "Já existe documento fiscal ativo no processo ou no encargo.");
    });
  }

  recordDefinitiveRejection(input: {
    tenantId: string;
    processId: string;
    documentId: string;
    generation: number;
    failureCode: string;
  }): Promise<{ rejected: boolean; numberReturned: boolean }> {
    const { tenantId, processId, documentId, generation, failureCode } = input;
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        FOR UPDATE
      `;
      const [rejected] = await tx.fiscalCteDocument.updateManyAndReturn({
        where: {
          tenant_id: tenantId, process_id: processId, id: documentId, dispatch_generation: generation,
          status: { in: ["PROCESSING", "UNKNOWN"] }, dispatch_state: { in: ["SENT", "UNKNOWN"] },
        },
        data: {
          status: "REJECTED", dispatch_state: "REJECTED", dispatch_lease_until: null,
          failure_code: failureCode, updated_at: new Date(),
        },
        select: { number: true, issuer_document: true, series: true, environment: true },
      });
      if (!rejected) return { rejected: false, numberReturned: false };

      const updated = await tx.$executeRaw`
        UPDATE fiscal_sequences
        SET next_number = next_number - 1
        WHERE tenant_id = ${tenantId}::uuid AND issuer_document = ${rejected.issuer_document}
          AND document_type = 'CTE' AND model = 57
          AND series = ${rejected.series} AND environment = ${rejected.environment}
          AND next_number = ${rejected.number + 1}::integer
          AND ${rejected.number}::integer > confirmed_last_number
      `;
      return { rejected: true, numberReturned: updated === 1 };
    }, { isolationLevel: "ReadCommitted" });
  }
}
