// B-LEG-M06-08 08g (conserto d16leofix) — regularização de venda importada em DOIS atos gravados pelo servidor.
// PEDIR: o ator autenticado registra {ação, motivo, documento} num evento da custódia; a identidade de quem pede
// vem do ATOR (actor_id do evento), NUNCA do corpo — `requested_by_user_id` não é aceito (400 unknown_field).
// APROVAR: outro tenant_admin aprova; o servidor lê do evento gravado quem pediu e recusa 409 self_approval_forbidden
// se for a mesma pessoa; recusa sem pedido aberto / já usado / outra ação / outra organização com 404.
// NENHUM lançamento financeiro: não chama charging/**, auction.settlement.*, convertLegacyFreezeTx nem
// openDailySuspensionTx. A venda importada (auction_attempts origin=LEGACY_IMPORT, outcome=SOLD) NÃO é apagada.
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { insertCustodyEventTx, lockCustodyProcessTx, type LockedProcessRow } from "./impound.custody-chain-tx.js";
import { assertPhysicalExitAllowedTx } from "./impound-renajud.js";
import { YardTransferReader } from "./impound-yard-transfer.js";
import { ImpoundError } from "./impound.types.js";
import { decideApprove, type RegularizationApprovalEvent, type RegularizationRequestEvent } from "./legacy-sale-regularization.decision.js";
import type {
  LegacySaleRegularizationAction,
  LegacySaleRegularizationActor,
  LegacySaleRegularizationRequestResult,
  LegacySaleRegularizationResult,
} from "./legacy-sale-regularization.types.js";
import {
  parseApproveLegacySaleRequestBody,
  parseRegularizeLegacySaleRequestBody,
  type ApproveLegacySaleRequestBody,
  type RegularizeLegacySaleRequestBody,
} from "./legacy-sale-regularization.validators.js";

const LEGACY_SOLD_STATUS = "AUCTION_CLOSED";
const REQUESTED_EVENT = "LEGACY_SALE_REGULARIZATION_REQUESTED";
const APPROVED_EVENT = "LEGACY_SALE_REGULARIZATION_APPROVED";

type TransitionContext = {
  readonly locked: LockedProcessRow;
  readonly attemptId: string;
  readonly exit: boolean;
};

export class LegacySaleRegularizationService {
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  async request(
    client: PrismaClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    body: Record<string, unknown>,
  ): Promise<LegacySaleRegularizationRequestResult> {
    const input = parseRegularizeLegacySaleRequestBody(body);
    this.assertTenantAdmin(actor);
    return withTenantRls(client, actor.tenantId, async (tx) => {
      await this.assertOrganizationReach(tx, actor);
      return this.requestTx(tx, actor, processId, input);
    });
  }

  async approve(
    client: PrismaClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    body: Record<string, unknown>,
  ): Promise<LegacySaleRegularizationResult> {
    const input = parseApproveLegacySaleRequestBody(body);
    this.assertTenantAdmin(actor);
    return withTenantRls(client, actor.tenantId, async (tx) => {
      await this.assertOrganizationReach(tx, actor);
      return this.approveTx(tx, actor, processId, input);
    });
  }

  private assertTenantAdmin(actor: LegacySaleRegularizationActor): void {
    if (!actor.roles.includes("tenant_admin")) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "tenant_admin_required", "Somente administrador da organização pode regularizar venda importada.");
    }
  }

  private async assertOrganizationReach(tx: Prisma.TransactionClient, actor: LegacySaleRegularizationActor): Promise<void> {
    const reach = await readEffectiveReachInTx(tx, actor);
    if (!reach.organizationWide) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "area_needs_whole_company", "A regularização exige acesso à organização inteira.");
    }
  }

  private async requestTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: RegularizeLegacySaleRequestBody,
  ): Promise<LegacySaleRegularizationRequestResult> {
    const locked = await this.lockProcess(tx, actor.tenantId, processId);
    this.assertLegacySold(locked);
    const attemptId = await this.readAttempt(tx, actor.tenantId, processId);
    const exit = await this.readExit(tx, actor.tenantId, processId);
    // Valida no PEDIDO que a ação é viável (não grava pedido condenado), sem aplicar nada.
    this.resolveTarget(input.action, { locked, attemptId, exit }, input.documentReference);

    await insertCustodyEventTx(tx, actor.tenantId, processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: REQUESTED_EVENT,
      payload: { action: input.action, reason: input.reason, document_reference: input.documentReference },
      occurredAt: this.now(),
      actorId: actor.userId,
    });
    await this.writeRequestAuditTx(tx, actor, processId, input);
    return { processId, action: input.action };
  }

  private async approveTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: ApproveLegacySaleRequestBody,
  ): Promise<LegacySaleRegularizationResult> {
    // A decisão (pedido aberto / já usado / outra ação / self) vem ANTES da checagem de estado: na corrida de duas
    // aprovações o perdedor vê o pedido consumido e devolve 404 request_already_used, não 409 not_legacy_sold_state.
    const locked = await this.lockProcess(tx, actor.tenantId, processId);
    const requests = await this.listRequestEvents(tx, actor.tenantId, processId);
    const approvals = await this.listApprovalEvents(tx, actor.tenantId, processId);

    const decision = decideApprove({
      actorTenantId: actor.tenantId,
      actorUserId: actor.userId,
      processId,
      action: input.action,
      requests,
      approvals,
    });
    if (decision.outcome === "refused") throw decision.error;
    const open = decision.request;

    this.assertLegacySold(locked);
    const attemptId = await this.readAttempt(tx, actor.tenantId, processId);
    const exit = await this.readExit(tx, actor.tenantId, processId);
    const target = this.resolveTarget(open.action, { locked, attemptId, exit }, open.documentReference);
    await assertPhysicalExitAllowedTx(tx, {
      tenantId: actor.tenantId,
      processId,
      from: { status: LEGACY_SOLD_STATUS },
      to: { status: target.toStatus },
    }, new YardTransferReader(tx));
    const occurredAt = this.now();

    const approved = await insertCustodyEventTx(tx, actor.tenantId, processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: APPROVED_EVENT,
      payload: { action: open.action, reason: open.reason, document_reference: open.documentReference, request_seq: open.seq },
      occurredAt,
      actorId: actor.userId,
    });
    // Desfazer reabre uma passagem encerrada: solta a data presa da cobrança na mesma escrita. `frozen_at` fica, e
    // nenhuma diária corre até a conferência do período (T-08G-01).
    const reopened = target.toStatus === "ACTIVE_CUSTODY" ? { billing_entry_locked_at: null, billing_entered_at: null } : {};
    await tx.impoundProcess.update({ where: { tenant_id: actor.tenantId, id: processId }, data: { status: target.toStatus, ...reopened } });
    await insertCustodyEventTx(tx, actor.tenantId, processId, approved.process.custody_seq_head, approved.process.custody_hash_head, {
      type: "STATUS_CHANGE",
      payload: target.payload,
      occurredAt,
      actorId: actor.userId,
    });
    await this.writeApprovalAuditTx(tx, actor, processId, open);
    return { processId, action: open.action, fromStatus: locked.status, toStatus: target.toStatus };
  }

  private async lockProcess(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<LockedProcessRow> {
    const locked = await lockCustodyProcessTx(tx, tenantId, processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return locked;
  }

  private assertLegacySold(locked: LockedProcessRow): void {
    if (locked.status !== LEGACY_SOLD_STATUS) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "not_legacy_sold_state", "A venda importada a regularizar não está no estado leiloado.");
    }
  }

  private async readAttempt(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<string> {
    const attempt = await tx.auctionAttempt.findFirst({
      where: { tenant_id: tenantId, process_id: processId, origin: "LEGACY_IMPORT", outcome: "SOLD" },
      orderBy: { round_number: "desc" },
      select: { id: true },
    });
    if (!attempt) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "legacy_sale_not_found", "Venda importada não encontrada para este processo.");
    }
    return attempt.id;
  }

  private async readExit(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<boolean> {
    const exit = await tx.processExit.findFirst({ where: { tenant_id: tenantId, process_id: processId } });
    return exit !== null;
  }

  private resolveTarget(
    action: LegacySaleRegularizationAction,
    context: TransitionContext,
    documentReference: string | null,
  ): { readonly toStatus: "ACTIVE_CUSTODY" | "CLOSED"; readonly reason: string; readonly payload: Record<string, string | null> } {
    const { locked, attemptId, exit } = context;
    if (action === "undo") {
      if (exit) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "already_retired_requires_close", "Veículo já retirado: a venda só pode ser encerrada, não desfeita.");
      }
      return {
        toStatus: "ACTIVE_CUSTODY",
        reason: "legacy_sale_undone",
        payload: { from: locked.status, to: "ACTIVE_CUSTODY", reason: "legacy_sale_undone", auction_attempt_id: attemptId },
      };
    }
    if (!exit) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "not_retired_requires_undo", "Veículo ainda no pátio: a venda só pode ser desfeita, não encerrada.");
    }
    return {
      toStatus: "CLOSED",
      reason: "legacy_sale_closed",
      payload: { from: locked.status, to: "CLOSED", reason: "legacy_sale_closed", auction_attempt_id: attemptId, document_reference: documentReference },
    };
  }

  private async listRequestEvents(
    tx: Prisma.TransactionClient,
    tenantId: string,
    processId: string,
  ): Promise<RegularizationRequestEvent[]> {
    const rows = await tx.custodyEvent.findMany({
      where: { tenant_id: tenantId, process_id: processId, type: REQUESTED_EVENT },
      orderBy: { seq: "asc" },
      select: { seq: true, actor_id: true, payload: true },
    });
    return rows.map((row) => {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      return {
        tenantId,
        processId,
        seq: row.seq,
        action: payload.action === "close" ? "close" : "undo",
        requesterId: row.actor_id ?? "",
        reason: typeof payload.reason === "string" ? payload.reason : "",
        documentReference: typeof payload.document_reference === "string" ? payload.document_reference : null,
      };
    });
  }

  private async listApprovalEvents(
    tx: Prisma.TransactionClient,
    tenantId: string,
    processId: string,
  ): Promise<RegularizationApprovalEvent[]> {
    const rows = await tx.custodyEvent.findMany({
      where: { tenant_id: tenantId, process_id: processId, type: APPROVED_EVENT },
      orderBy: { seq: "asc" },
      select: { payload: true },
    });
    const approvals: RegularizationApprovalEvent[] = [];
    for (const row of rows) {
      const requestSeq = (row.payload ?? {}) as { readonly request_seq?: unknown };
      if (typeof requestSeq.request_seq === "number") {
        approvals.push({ tenantId, processId, requestSeq: requestSeq.request_seq });
      }
    }
    return approvals;
  }

  private async writeRequestAuditTx(
    tx: Prisma.TransactionClient,
    actor: LegacySaleRegularizationActor,
    processId: string,
    input: RegularizeLegacySaleRequestBody,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        tenant_id: actor.tenantId,
        actor_user_id: actor.userId,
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
    request: RegularizationRequestEvent,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        tenant_id: actor.tenantId,
        actor_user_id: actor.userId,
        action: "impound.legacy_sale_regularization.approved",
        entity: "impound_process",
        entity_id: processId,
        metadata: {
          action: request.action,
          requested_by_user_id: request.requesterId,
          request_seq: request.seq,
          reason: request.reason,
          document_reference: request.documentReference,
        },
      },
    });
  }
}