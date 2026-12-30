import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { centavosToAmount } from "../financial-titles/financial-title.installments.js";
import { toInsurancePolicyDto, toInsurancePolicyListDto } from "./insurance-policy.dto.js";
import type { InsurancePolicyService } from "./insurance-policy.service.js";

export type InsurancePolicyServiceResolver = () => Promise<InsurancePolicyService>;

export class InsurancePolicyController {
  constructor(private readonly resolveService: InsurancePolicyServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);

    return {
      body: toInsurancePolicyListDto(result),
    };
  }

  async listPayableReview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { body: await service.listPayableReview(actor, request.query as Record<string, unknown>) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const policy = await service.create(actor, request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "insurance_policy.created",
      resourceType: "insurance_policy",
      resourceId: policy.id,
      outcome: "success",
      severity: "info",
      metadata: {
        vehicleId: policy.vehicleId,
        status: policy.status,
      },
    });

    // Ω4C PR-07 (SEG-01) — trilha do agendamento do vencimento. metadata NÃO-PII: só notify_at (a data-alvo).
    await recordRequestAuditBestEffort(request, {
      action: "insurance_policy.expiry_scheduled",
      resourceType: "insurance_policy",
      resourceId: policy.id,
      outcome: "success",
      severity: "info",
      metadata: {
        notifyAt: policy.vigenciaFim.toISOString(),
      },
    });

    return {
      status: 201,
      data: toInsurancePolicyDto(policy),
    };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const policy = await service.get(actor, readRouteParam(request.params.insurancePolicyId));

    return {
      data: toInsurancePolicyDto(policy),
    };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const policy = await service.update(actor, readRouteParam(request.params.insurancePolicyId), body);

    const deactivating = body.is_active === false || body.isActive === false;
    const statusChanged = body.status !== undefined && body.status !== null && body.status !== "";

    await recordRequestAuditBestEffort(request, {
      action: deactivating ? "insurance_policy.deactivated" : "insurance_policy.updated",
      resourceType: "insurance_policy",
      resourceId: policy.id,
      outcome: "success",
      severity: "info",
      metadata: {
        vehicleId: policy.vehicleId,
        status: policy.status,
        ...(statusChanged ? { statusChanged: true } : {}),
        ...(deactivating ? { isActive: policy.isActive } : {}),
      },
    });

    return {
      data: toInsurancePolicyDto(policy),
    };
  }

  // B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — prévia da agenda: o SERVIDOR sugere
  // datas e valores (a tela não faz conta de dinheiro); nada é gravado aqui.
  async previewPayableSchedule(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const data = await service.previewPayableSchedule(actor, readRouteParam(request.params.id), request.query as Record<string, unknown>);
    return { data };
  }

  // Lançamento da agenda: uma conta a pagar por parcela, uma vez só. Trilha por título (mesma forma da
  // porta única: metadata sem tenant_id nem valores sensíveis) + o ato agregado da apólice.
  async launchPayableSchedule(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const sourceId = readRouteParam(request.params.id);
    const result = await service.launchPayableSchedule(actor, sourceId, (request.body ?? {}) as Record<string, unknown>);
    for (const title of result.titles) {
      await recordRequestAuditBestEffort(request, {
        action: "financial_title.source_launched",
        resourceType: "financial_title",
        resourceId: title.id,
        outcome: "success",
        severity: "info",
        metadata: { direction: title.direction, status: title.status, party_type: title.partyType, source_type: "insurance_policy" },
      });
    }
    await recordRequestAuditBestEffort(request, {
      action: "insurance_policy.payable_schedule_launched",
      resourceType: "insurance_policy",
      resourceId: sourceId,
      outcome: "success",
      severity: "info",
      metadata: { installments: result.titles.length },
    });
    return {
      status: 201,
      body: {
        data: {
          totalAmount: centavosToAmount(result.premiumCents),
          installments: result.titles.map((title, index) => ({
            titleId: title.id,
            number: result.grades[index].number,
            label: result.grades[index].label,
            dueDate: title.dueDate.toISOString(),
            amount: title.amount,
            status: title.status,
            competencia: title.competencia,
          })),
        },
      },
    };
  }

  async listPayableSchedule(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.listPayableSchedule(actor, readRouteParam(request.params.id)) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
