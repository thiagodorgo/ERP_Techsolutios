import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { resolveUserNames, type UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import { createDefaultChargeCommentsService } from "./charge.comments.js";
import { listEntryChargeOptions } from "./charge.entry-options.js";
import { createDefaultEntryChargeOptionPorts } from "./charge.service.js";
import {
  toChargeStatementDto,
  toSettlementPreviewDto,
  toEntryCompositionDto,
  toManualSettlementDto,
  toManualSettlementReceiptDetailDto,
  toProcessChargeDto,
  toProcessChargeListDto,
  toSettlementReversalDto,
  toSettlementReceiptListItemDto,
} from "./charge.dto.js";
import { ChargeEntryItemError } from "./charge.entry.js";
import type { ChargeService } from "./charge.service.js";
import { SettlementBlockedByStuckNfseError, type ProcessCharge } from "./charge.types.js";

export type ChargeServiceResolver = () => Promise<ChargeService>;

export class ChargeController {
  constructor(
    private readonly resolveService: ChargeServiceResolver,
    private readonly resolveUserName?: UserNameResolver,
  ) {}

  private resolveAuthorNames(tenantId: string, charges: readonly ProcessCharge[], extraUserIds: readonly string[] = []) {
    return resolveUserNames(this.resolveUserName, tenantId, [...charges.map((charge) => charge.createdBy), ...extraUserIds]);
  }

  async entryOptions(request: Request) {
    const actor = requireTenantContext(request);
    const options = await listEntryChargeOptions(actor, readRouteParam(request.params.processId), await createDefaultEntryChargeOptionPorts());
    return { body: { data: options } };
  }

  async listComments(request: Request) {
    const actor = requireTenantContext(request);
    const service = await createDefaultChargeCommentsService();
    const comments = await service.list(actor, readRouteParam(request.params.processId), request.query.chargeId);
    return { body: { data: comments } };
  }

  async createComment(request: Request) {
    const actor = requireTenantContext(request);
    const service = await createDefaultChargeCommentsService();
    const comment = await service.create(actor, readRouteParam(request.params.processId), request.body);
    await recordRequestAuditBestEffort(request, {
      action: "charging.comment.created",
      resourceType: "process_charge_comment",
      resourceId: comment.id,
      outcome: "success",
      severity: "info",
      metadata: { hasChargeId: comment.chargeId !== null, alert: comment.alert },
    });
    return { status: 201, data: comment };
  }

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const charges = await service.list(actor, readRouteParam(request.params.processId));
    return { body: toProcessChargeListDto(charges, await this.resolveAuthorNames(actor.tenantId, charges)) };
  }

  async getEntryComposition(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.getEntryComposition(actor, readRouteParam(request.params.processId)) };
  }

  async registerEntryComposition(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    let result;
    try {
      result = await service.registerEntryComposition(actor, readRouteParam(request.params.processId), request.body ?? {});
    } catch (error) {
      if (!(error instanceof ChargeEntryItemError)) throw error;
      return {
        status: error.statusCode,
        body: { error: { code: error.code, reason: error.reason, message: "O item da composição de entrada é inválido.", details: {
          itemIndex: error.itemIndex, ...(error.serviceCatalogId ? { serviceCatalogId: error.serviceCatalogId } : {}),
        } } },
      };
    }
    const itemCount = result.charges.length;
    const kinds = [...new Set(result.charges.map((charge) => charge.kind))].sort();
    const idempotentReplay = result.idempotentReplay;
    await recordRequestAuditBestEffort(request, result.receipt.exempt ? {
      action: "charging.entry_exemption.registered", resourceType: "charge_entry_receipt", resourceId: result.receipt.processId,
      outcome: "success", severity: "info", metadata: { hasExemption: true },
    } : {
      action: "charging.entry_composition.registered", resourceType: "charge_entry_receipt", resourceId: result.receipt.processId,
      outcome: "success", severity: "info",
      metadata: { itemCount, kinds, idempotentReplay }, // M03-03c audit allowlist
    });
    return {
      status: result.idempotentReplay ? 200 : 201,
      data: toEntryCompositionDto(result, await this.resolveAuthorNames(actor.tenantId, result.charges)),
    };
  }

  async statement(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-LEG-M03-03b (R-9): ?asOf=YYYY-MM-DD simula a retirada (o portão charging:project já foi aplicado na rota).
    // Valor repetido ou não textual vira "" e cai no 400 invalid_date do serviço.
    const rawAsOf = request.query?.asOf;
    const asOf = rawAsOf === undefined ? undefined : typeof rawAsOf === "string" ? rawAsOf : "";
    const processId = readRouteParam(request.params.processId);
    let statement;
    try {
      statement = await service.getStatement(actor, processId, new Date(), asOf, { withdrawalProjection: true });
    } catch (error) {
      if (!(error instanceof SettlementBlockedByStuckNfseError)) throw error;
      const { statusCode, code, reason, message, count } = error;
      return { status: statusCode, body: { error: { code, reason, message, count } } };
    }
    if (asOf !== undefined) {
      // Auditoria §6: só a data simulada (nunca valor, quantidade nem dado pessoal).
      await recordRequestAuditBestEffort(request, {
        action: "charging.statement.projected",
        resourceType: "process_charge_statement",
        resourceId: processId,
        outcome: "success",
        severity: "info",
        metadata: { asOfDate: asOf },
      });
    }
    return { body: toChargeStatementDto(statement, await this.resolveAuthorNames(actor.tenantId, statement.lines, statement.exemption ? [statement.exemption.actorUserId] : [])) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = request.body ?? {};
    // B-LEG-M03-03b: com serviceCatalogId → lançamento com item do catálogo (R-1 a R-3); sem → manual, como hoje.
    const catalogField = body.serviceCatalogId ?? body.service_catalog_id;
    const hasItem = catalogField !== undefined && catalogField !== null;
    const { charge, replayed } = await service.submitManual(actor, readRouteParam(request.params.processId), body, hasItem);
    if (replayed) {
      // B-GRV-COBRANCA-MANUAL-REENVIO: reenvio do mesmo pedido. Nada foi gravado, então nada é auditado de novo.
      return { status: 200, body: { data: toProcessChargeDto(charge, await this.resolveAuthorNames(actor.tenantId, [charge])), replayed: true } };
    }
    await recordRequestAuditBestEffort(request, {
      action: "charging.charge.created",
      resourceType: "process_charge",
      resourceId: charge.id,
      outcome: "success",
      severity: "info",
      // Auditoria §2.8/§6: só kind e a presença do item (nunca valor, quantidade, tarifa, placa nem origem).
      metadata: { kind: charge.kind, hasCatalogItem: hasItem },
    });
    return { status: 201, data: toProcessChargeDto(charge, await this.resolveAuthorNames(actor.tenantId, [charge])) };
  }

  async createRemoval(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const charge = await service.createRemoval(actor, readRouteParam(request.params.processId), request.body ?? {});
    return { status: 201, data: toProcessChargeDto(charge, await this.resolveAuthorNames(actor.tenantId, [charge])) };
  }

  // B-FECHA-BALCAO-QUITACAO-TELA — prévia da quitação: não grava nada, nem na trilha (o ato é que é auditado).
  async settlementPreview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const preview = await service.getSettlementPreview(actor, readRouteParam(request.params.processId));
    return { body: { data: toSettlementPreviewDto(preview) } };
  }

  // POST /impound-processes/:id/charges/settle — QUITAÇÃO manual (charging:settle; B-LEG-M03-04a). Auditoria
  // §2.8: só contagens/flag de replay (nunca valor, placa/origem/PII, tenant_id de body).
  async settle(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.settle(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "charging.settled",
      resourceType: "process_charge_settlement",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "info",
      // §2.8 allowlist: só contagens, flags de estado e o MEIO do ato de dinheiro (rótulo fechado
      // cash|pix|boleto|card|transfer, nunca valor). `reconciliation: true` marca o ato de devido zero
      // (nenhum dinheiro, nenhum meio), para a auditoria distingui-lo de um pagamento. B-GRV-PATIO-INTEGRACOES:
      // o meio é complementar; a fonte autoritativa e atômica continua `impound_manual_settlements.payment_method`.
      metadata:
        result.kind === "reconciliation"
          ? {
              settledCount: result.settledCount,
              estornoCount: result.estornoCount,
              replayed: false,
              reconciliation: true,
            }
          : {
              settledCount: result.receipt.settledCount,
              estornoCount: result.receipt.estornoCount,
              replayed: result.replayed,
              paymentMethod: result.receipt.paymentMethod,
            },
    });
    return { body: { data: toManualSettlementDto(result) } };
  }

  // B-LEG-M03-08a — estorno da quitação. Auditoria por allowlist: só a contagem e a repetição (motivo e valor ficam na
  // tabela do estorno).
  async reverseSettlement(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const settlementId = readRouteParam(request.params.id);
    const result = await service.reverseSettlement(actor, processId, settlementId, request.body);
    if (!result.replayed) {
      await recordRequestAuditBestEffort(request, {
        action: "charging.settlement_reversed",
        resourceType: "process_charge_settlement",
        resourceId: settlementId,
        outcome: "success",
        severity: "warning",
        metadata: { reopenedCount: result.reversal.reopenedChargeCount, replayed: result.replayed },
      });
    }
    const names = await resolveUserNames(this.resolveUserName, actor.tenantId, [result.reversal.actorUserId]);
    return {
      status: result.replayed ? 200 : 201,
      data: toSettlementReversalDto(result, names.get(result.reversal.actorUserId) ?? null),
    };
  }

  async listSettlementReversalSpots(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const settlementId = readRouteParam(request.params.id);
    return { data: await service.listSettlementReversalSpots(actor, processId, settlementId) };
  }

  // B-LEG-M03-04d — lista de recibos do processo. Auditoria por allowlist: só a contagem.
  async listSettlementReceipts(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const items = await service.listSettlementReceipts(actor, processId);
    await recordRequestAuditBestEffort(request, {
      action: "charging.settlement_receipt.list",
      resourceType: "process_charge_settlement",
      resourceId: processId,
      outcome: "success",
      severity: "info",
      metadata: { count: items.length },
    });
    return { body: { data: items.map(toSettlementReceiptListItemDto) } };
  }

  async getSettlementReceipt(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const settlementId = readRouteParam(request.params.id);
    const { receipt, reversal } = await service.getSettlementReceiptDetail(actor, processId, settlementId);
    await recordRequestAuditBestEffort(request, {
      action: "charging.settlement_receipt.read",
      resourceType: "process_charge_settlement",
      resourceId: settlementId,
      outcome: "success",
      severity: "info",
      metadata: { version: receipt.version, lineCount: receipt.lines.length },
    });
    const names = await resolveUserNames(this.resolveUserName, actor.tenantId, [reversal?.actorUserId]);
    const reversedByName = reversal ? names.get(reversal.actorUserId) ?? null : null;
    return { body: { data: toManualSettlementReceiptDetailDto(receipt, reversal, reversedByName) } };
  }

  // B-LEG-M03-04b (F2b) — binário do logo congelado no recibo. Auditoria por allowlist: só o id do ato.
  async getSettlementReceiptLogo(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const settlementId = readRouteParam(request.params.id);
    const file = await service.getSettlementReceiptLogo(actor, processId, settlementId);
    await recordRequestAuditBestEffort(request, {
      action: "charging.settlement_receipt.logo_read",
      resourceType: "process_charge_settlement",
      resourceId: settlementId,
      outcome: "success",
      severity: "info",
    });
    return { file };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
