// B-LEG-M06-08 08g — regularização de venda importada (plano plano-B-LEG-M06-08-08g-2812.md).
// NENHUM lançamento financeiro: não chama charging/**, auction.settlement.*, convertLegacyFreezeTx nem
// openDailySuspensionTx. Só os dois pontos de situação (ACTIVE_CUSTODY / CLOSED) + trilha de custódia + auditoria.
// A venda importada (auction_attempts.origin=LEGACY_IMPORT, outcome=SOLD) NÃO é apagada; o "não pago" é o
// equivalente lógico documentado no plano: o estado volta ao leiloado→custódia pelo evento STATUS_CHANGE
// `legacy_sale_undone` (a coluna `paid` não existe; sem DDL nesta emenda).
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { insertCustodyEventTx, lockCustodyProcessTx } from "./impound.custody-chain-tx.js";
import { ImpoundError } from "./impound.types.js";
import type { LegacySaleRegularizationActor, LegacySaleRegularizationResult } from "./legacy-sale-regularization.types.js";
import { parseRegularizeLegacySaleBody, type RegularizeLegacySaleBody } from "./legacy-sale-regularization.validators.js";

const LEGACY_SOLD_STATUS = "AUCTION_CLOSED";

export class LegacySaleRegularizationService {
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async regularize(
    client: PrismaClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    body: Record<string, unknown>,
  ): Promise<LegacySaleRegularizationResult> {
    const input = parseRegularizeLegacySaleBody(body);
    if (!actor.roles.includes("tenant_admin")) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "tenant_admin_required", "Somente administrador da organização pode regularizar venda importada.");
    }
    if (input.requestedByUserId.toLowerCase() === actor.userId.toLowerCase()) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "self_approval_forbidden", "Pedido e aprovação exigem administradores distintos.");
    }
    return withTenantRls(client, actor.tenantId, (tx) => this.regularizeTx(tx, actor, processId, input));
  }

  private async regularizeTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: RegularizeLegacySaleBody,
  ): Promise<LegacySaleRegularizationResult> {
    const locked = await lockCustodyProcessTx(tx, actor.tenantId, processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== LEGACY_SOLD_STATUS) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "not_legacy_sold_state", "A venda importada a regularizar não está no estado leiloado.");
    }
    const attempt = await tx.auctionAttempt.findFirst({
      where: { tenant_id: actor.tenantId, process_id: processId, origin: "LEGACY_IMPORT", outcome: "SOLD" },
      orderBy: { round_number: "desc" },
    });
    if (!attempt) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "legacy_sale_not_found", "Venda importada não encontrada para este processo.");
    }
    const exit = await tx.processExit.findFirst({ where: { tenant_id: actor.tenantId, process_id: processId } });

    const occurredAt = this.now();
    let toStatus: string;
    let reason: string;
    let payload: Record<string, string | null>;
    if (input.action === "undo") {
      if (exit) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "already_retired_requires_close", "Veículo já retirado: a venda só pode ser encerrada, não desfeita.");
      }
      toStatus = "ACTIVE_CUSTODY";
      reason = "legacy_sale_undone";
      payload = { from: locked.status, to: toStatus, reason, auction_attempt_id: attempt.id };
    } else {
      if (!exit) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "not_retired_requires_undo", "Veículo ainda no pátio: a venda só pode ser desfeita, não encerrada.");
      }
      toStatus = "CLOSED";
      reason = "legacy_sale_closed";
      payload = { from: locked.status, to: toStatus, reason, auction_attempt_id: attempt.id, document_reference: input.documentReference };
    }

    await this.writeRequestAuditTx(tx, actor, processId, input);
    await tx.impoundProcess.update({ where: { tenant_id: actor.tenantId, id: processId }, data: { status: toStatus } });
    await insertCustodyEventTx(tx, actor.tenantId, processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "STATUS_CHANGE",
      payload,
      occurredAt,
      actorId: actor.userId,
    });
    await this.writeApprovalAuditTx(tx, actor, processId, input);
    return { processId, action: input.action, fromStatus: locked.status, toStatus };
  }

  private async writeRequestAuditTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: RegularizeLegacySaleBody,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        tenant_id: actor.tenantId,
        actor_user_id: input.requestedByUserId,
        action: "impound.legacy_sale_regularization.requested",
        entity: "impound_process",
        entity_id: processId,
        metadata: { action: input.action, reason: input.reason, document_reference: input.documentReference },
      },
    });
  }

  private async writeApprovalAuditTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: RegularizeLegacySaleBody,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        tenant_id: actor.tenantId,
        actor_user_id: actor.userId,
        action: "impound.legacy_sale_regularization.approved",
        entity: "impound_process",
        entity_id: processId,
        metadata: {
          action: input.action,
          requested_by_user_id: input.requestedByUserId,
          reason: input.reason,
          document_reference: input.documentReference,
        },
      },
    });
  }
}

