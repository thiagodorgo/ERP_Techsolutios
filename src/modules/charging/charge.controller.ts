import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultChargeCommentsService } from "./charge.comments.js";
import { listEntryChargeOptions } from "./charge.entry-options.js";
import { createDefaultEntryChargeOptionPorts } from "./charge.service.js";
import {
  toChargeStatementDto,
  toManualSettlementDto,
  toManualSettlementReceiptDto,
  toProcessChargeDto,
  toProcessChargeListDto,
} from "./charge.dto.js";
import type { ChargeService } from "./charge.service.js";

export type ChargeServiceResolver = () => Promise<ChargeService>;

export class ChargeController {
  constructor(private readonly resolveService: ChargeServiceResolver) {}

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
    return { body: toProcessChargeListDto(charges) };
  }

  async statement(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-LEG-M03-03b (R-9): ?asOf=YYYY-MM-DD simula a retirada (o portão charging:project já foi aplicado na rota).
    // Valor repetido ou não textual vira "" e cai no 400 invalid_date do serviço.
    const rawAsOf = request.query?.asOf;
    const asOf = rawAsOf === undefined ? undefined : typeof rawAsOf === "string" ? rawAsOf : "";
    const processId = readRouteParam(request.params.processId);
    const statement = await service.getStatement(actor, processId, new Date(), asOf);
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
    return { body: toChargeStatementDto(statement) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = request.body ?? {};
    // B-LEG-M03-03b: com serviceCatalogId → lançamento com item do catálogo (R-1 a R-3); sem → manual, como hoje.
    const catalogField = body.serviceCatalogId ?? body.service_catalog_id;
    const hasItem = catalogField !== undefined && catalogField !== null;
    const charge = hasItem
      ? await service.createWithItem(actor, readRouteParam(request.params.processId), body)
      : await service.createManual(actor, readRouteParam(request.params.processId), body);
    await recordRequestAuditBestEffort(request, {
      action: "charging.charge.created",
      resourceType: "process_charge",
      resourceId: charge.id,
      outcome: "success",
      severity: "info",
      // Auditoria §2.8/§6: só kind e a presença do item (nunca valor, quantidade, tarifa, placa nem origem).
      metadata: { kind: charge.kind, hasCatalogItem: hasItem },
    });
    return { status: 201, data: toProcessChargeDto(charge) };
  }

  async createRemoval(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const charge = await service.createRemoval(actor, readRouteParam(request.params.processId), request.body ?? {});
    return { status: 201, data: toProcessChargeDto(charge) };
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
      // §2.8 allowlist: só contagens e flags de estado. `reconciliation: true` marca o ato de devido zero
      // (nenhum dinheiro), para a auditoria distingui-lo de um pagamento.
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
            },
    });
    return { body: { data: toManualSettlementDto(result) } };
  }

  async getSettlementReceipt(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const settlementId = readRouteParam(request.params.id);
    const receipt = await service.getSettlementReceipt(actor, processId, settlementId);
    await recordRequestAuditBestEffort(request, {
      action: "charging.settlement_receipt.read",
      resourceType: "process_charge_settlement",
      resourceId: settlementId,
      outcome: "success",
      severity: "info",
      metadata: { version: receipt.version, lineCount: receipt.lines.length },
    });
    return { body: { data: toManualSettlementReceiptDto(receipt) } };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
