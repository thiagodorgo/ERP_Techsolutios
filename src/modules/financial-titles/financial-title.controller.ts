import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toFinancialTitleDto,
  toFinancialTitleHistoryDto,
  toFinancialTitleLaunchDto,
  toFinancialTitleListDto,
  toPartyBridgeDto,
} from "./financial-title.dto.js";
import { titleOperationScreenDirections, titleScreenDirections } from "./financial-title.access.js";
import type { FinancialTitle } from "./financial-title.types.js";
import type { FinancialTitleService } from "./financial-title.service.js";
import { parseOptionalClientActionId } from "./financial-title.validators.js";

export type FinancialTitleServiceResolver = () => Promise<FinancialTitleService>;

export class FinancialTitleController {
  constructor(private readonly resolveService: FinancialTitleServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toFinancialTitleListDto(result, actor.permissions.includes("parties:read_personal")) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request, true);
    const body = (request.body ?? {}) as Record<string, unknown>;
    // B-LEG-M04-01 — cadastro rápido de pessoa no ato: devolve o título E a entidade vinculada (party),
    // para o formulário em curso manter o lançamento sem perder dado (financeiro-004).
    // B-LEG-M04-02b (§3.5) — COM `client_action_id` o título nasce dentro de um lançamento e a
    // repetição do MESMO pedido devolve o título existente com 200 e o corpo igual ao do 201 (sem
    // campo novo, sem `party` — o vínculo está no partyId do título). Replay NÃO audita: não houve
    // criação nova.
    // §3.5 — "Sem client_action_id, nada muda (…) vale para o caminho com party também": o atalho
    // SEM chave preserva o despacho direto original (createWithParty); COM chave, a entrada única
    // createTitle (lançamento 1/1, replay 200, conflito 409).
    if (
      parseOptionalClientActionId(body.client_action_id ?? body.clientActionId) === undefined &&
      body.party !== undefined &&
      body.party !== null
    ) {
      const { title, party } = await service.createWithParty(actor, body);
      await this.auditTitle(request, "financial_title.created", title);
      if (party.created) {
        const resourceType = party.type === "customer" ? "customer" : "supplier";
        await this.auditResource(request, `${resourceType}.created`, resourceType, party.id, { party_type: party.type });
      }
      return { status: 201, body: { data: toFinancialTitleDto(title, actor.permissions.includes("parties:read_personal")), party: toPartyBridgeDto(party, actor.permissions.includes("parties:read_personal")) } };
    }
    const { title, party, replayed } = await service.createTitle(actor, body);
    if (!replayed) {
      await this.auditTitle(request, "financial_title.created", title);
      // B-LEG-M04-01 (A-04) — auditoria da PESSOA criada pelo atalho: o fluxo normal emite
      // customer.created/supplier.created, e o atalho só emitia o título. Reuso não é criação; falha/rollback
      // não chega aqui. Metadados em allowlist mínima (sem documento/e-mail/nome).
      if (party?.created) {
        const resourceType = party.type === "customer" ? "customer" : "supplier";
        await this.auditResource(request, `${resourceType}.created`, resourceType, party.id, { party_type: party.type });
      }
    }
    if (party && !replayed) {
      return { status: 201, body: { data: toFinancialTitleDto(title, actor.permissions.includes("parties:read_personal")), party: toPartyBridgeDto(party, actor.permissions.includes("parties:read_personal")) } };
    }
    return { status: replayed ? 200 : 201, data: toFinancialTitleDto(title, actor.permissions.includes("parties:read_personal")) };
  }

  /**
   * B-LEG-M04-02b (§3.4) — `POST /financial-titles/installments`: N parcelas, UM lançamento, UMA
   * chave. 201 no lançamento novo; 200 `replayed: true` na repetição do mesmo pedido (mesmos ids);
   * 409 `client_action_conflict` quando a chave já pertence a um pedido diferente.
   */
  async createInstallments(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await service.createInstallments(actor, body);
    const titles = result.titles.map((title) => toFinancialTitleDto(title, actor.permissions.includes("parties:read_personal")));
    const launchDto = toFinancialTitleLaunchDto(result.launch, result.titles[0]?.document ?? null);
    if (!result.replayed) {
      // UM evento por ato de lançar (§2.8, allowlist): metadados só com a "forma" — direção e
      // quantidade de parcelas. Nada de valor, nome de pessoa, documento ou tenant_id.
      await this.auditResource(request, "financial_title_launch.created", "financial_title_launch", result.launch.id, {
        direction: result.launch.direction,
        installments_count: String(result.launch.installmentsCount),
      });
      if (result.party?.created) {
        const resourceType = result.party.type === "customer" ? "customer" : "supplier";
        await this.auditResource(request, `${resourceType}.created`, resourceType, result.party.id, {
          party_type: result.party.type,
        });
      }
    }
    const payload: Record<string, unknown> = { data: { launch: launchDto, titles }, replayed: result.replayed };
    if (result.party && !result.replayed) {
      payload.party = toPartyBridgeDto(result.party, actor.permissions.includes("parties:read_personal"));
    }
    return { status: result.replayed ? 200 : 201, body: payload };
  }

  /** B-LEG-M04-02b (§3.4) — prévia da grade: não escreve nada, não valida período. */
  async previewInstallments(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    return { data: await service.previewInstallments(actor, body) };
  }

  /** B-LEG-M04-02b (§3.4) — sugestão do próximo documento numérico por organização e direção. */
  async nextDocument(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request, true);
    return { data: await service.nextDocument(actor, request.query as Record<string, unknown>) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const item = await service.get(actor, readRouteParam(request.params.financialTitleId));
    return { data: toFinancialTitleDto(item, actor.permissions.includes("parties:read_personal")) };
  }

  /** B-LEG-M04-02c (§3.8) — histórico do título (leitura; vale também para o título excluído). */
  async history(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listHistory(
      actor,
      readRouteParam(request.params.financialTitleId),
      request.query as Record<string, unknown>,
    );
    return { body: toFinancialTitleHistoryDto(result) };
  }

  async classify(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.classify(actor, readRouteParam(request.params.financialTitleId), (request.body ?? {}) as Record<string, unknown>);
    return { data: { title_id: result.titleId, cost_center_id: result.costCenterId, origin_category_id: result.originCategoryId, created_at: result.createdAt.toISOString() } };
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
      return { body: { data: toFinancialTitleDto(title, actor.permissions.includes("parties:read_personal")), party: toPartyBridgeDto(party, actor.permissions.includes("parties:read_personal")) } };
    }
    const item = await service.update(actor, readRouteParam(request.params.financialTitleId), body);
    await this.auditTitle(request, "financial_title.updated", item);
    return { data: toFinancialTitleDto(item, actor.permissions.includes("parties:read_personal")) };
  }

  async changeStatus(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const item = await service.changeStatus(actor, readRouteParam(request.params.financialTitleId), body);
    await this.auditTitle(request, "financial_title.status_changed", item);
    return { data: toFinancialTitleDto(item, actor.permissions.includes("parties:read_personal")) };
  }

  async delete(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // DELETE = exclusão LÓGICA: 200 com o registro já com deleted_at carimbado (active=false).
    const item = await service.delete(actor, readRouteParam(request.params.financialTitleId));
    await this.auditTitle(request, "financial_title.deleted", item);
    return { data: toFinancialTitleDto(item, actor.permissions.includes("parties:read_personal")) };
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

  private async resolveServiceWithActor(request: Request, screenByDirection = false) {
    const context = requireTenantContext(request);
    // B-LEG-M04-02a (§3.1) — o ator leva as negações vigentes para a regra por lado do serviço.
    const actor = { ...context, deniedPermissions: readDeniedPermissions(context) };
    const screenedDirections = screenByDirection
      ? titleOperationScreenDirections(actor)
      : titleScreenDirections(actor, request.get("X-Screen-Path"),
        request.method === "GET" || request.method === "HEAD" || (request.method === "POST" && request.route?.path !== "/financial-titles/:financialTitleId/classification"));
    return [await this.resolveService(), { ...actor, screenedDirections }] as const;
  }
}
