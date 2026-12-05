import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toFinancialTitleDto, toFinancialTitleListDto, toPartyBridgeDto } from "./financial-title.dto.js";
import type { FinancialTitle } from "./financial-title.types.js";
import type { FinancialTitleService } from "./financial-title.service.js";

export type FinancialTitleServiceResolver = () => Promise<FinancialTitleService>;

export class FinancialTitleController {
  constructor(private readonly resolveService: FinancialTitleServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toFinancialTitleListDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    // B-LEG-M04-01 — cadastro rápido de pessoa no ato: devolve o título E a entidade vinculada (party),
    // para o formulário em curso manter o lançamento sem perder dado (financeiro-004).
    if (body.party !== undefined && body.party !== null) {
      const { title, party } = await service.createWithParty(actor, body);
      await this.auditTitle(request, "financial_title.created", title);
      // B-LEG-M04-01 (A-04) — auditoria da PESSOA criada pelo atalho: o fluxo normal emite
      // customer.created/supplier.created, e o atalho só emitia o título. Reuso não é criação; falha/rollback
      // não chega aqui. Metadados em allowlist mínima (sem documento/e-mail/nome).
      if (party.created) {
        const resourceType = party.type === "customer" ? "customer" : "supplier";
        await this.auditResource(request, `${resourceType}.created`, resourceType, party.id, { party_type: party.type });
      }
      return { status: 201, body: { data: toFinancialTitleDto(title), party: toPartyBridgeDto(party) } };
    }
    const item = await service.create(actor, body);
    await this.auditTitle(request, "financial_title.created", item);
    return { status: 201, data: toFinancialTitleDto(item) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.financialTitleId));
    return { data: toFinancialTitleDto(item) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.party !== undefined && body.party !== null) {
      const { title, party } = await service.updateWithParty(actor, readRouteParam(request.params.financialTitleId), body);
      await this.auditTitle(request, "financial_title.updated", title);
      if (party.created) {
        const resourceType = party.type === "customer" ? "customer" : "supplier";
        await this.auditResource(request, `${resourceType}.created`, resourceType, party.id, { party_type: party.type });
      }
      return { body: { data: toFinancialTitleDto(title), party: toPartyBridgeDto(party) } };
    }
    const item = await service.update(actor, readRouteParam(request.params.financialTitleId), body);
    await this.auditTitle(request, "financial_title.updated", item);
    return { data: toFinancialTitleDto(item) };
  }

  async changeStatus(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.changeStatus(actor, readRouteParam(request.params.financialTitleId), body);
    await this.auditTitle(request, "financial_title.status_changed", item);
    return { data: toFinancialTitleDto(item) };
  }

  async delete(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // DELETE = exclusão LÓGICA: 200 com o registro já com deleted_at carimbado (active=false).
    const item = await service.delete(actor, readRouteParam(request.params.financialTitleId));
    await this.auditTitle(request, "financial_title.deleted", item);
    return { data: toFinancialTitleDto(item) };
  }

  // §2.8 — metadados SEM tenant_id nem valores sensíveis (nada de party_name/document/amount/valores).
  // Só a "forma" do título: {direction, status, party_type}.
  private async auditTitle(request: Request, action: string, item: FinancialTitle): Promise<void> {
    await this.auditResource(request, action, "financial_title", item.id, {
      direction: item.direction,
      status: item.status,
      party_type: item.partyType,
    });
  }

  private async auditResource(
    request: Request,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    await recordRequestAuditBestEffort(request, {
      action,
      resourceType,
      resourceId,
      outcome: "success",
      severity: "info",
      metadata,
    });
  }

  private async resolveServiceWithActor(request: Request) {
    const context = requireTenantContext(request);
    // B-LEG-M04-02a (§3.1) — o ator leva as negações vigentes para a regra por lado do serviço.
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    return [await this.resolveService(), actor] as const;
  }
}
