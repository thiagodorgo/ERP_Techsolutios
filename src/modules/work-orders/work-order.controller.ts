import type { Request } from "express";

import { extractAuditRequestContext, recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { readFleetConsumption } from "../fleet-finance/fleet-consumption-read.js";
import { allowedTitleDirections, titleOperationScreenDirections } from "../financial-titles/financial-title.access.js";
import {
  toWorkOrderDto,
  toWorkOrderEventDto,
  toWorkOrderListDto,
  toWorkOrderMapStartPointsDto,
} from "./work-order.dto.js";
import { WORK_ORDER_YARD_CHANGED_MESSAGE } from "./work-order-yard-change.js";
import type { WorkOrderService } from "./work-order.service.js";
import { WorkOrderError } from "./work-order.types.js";

export type WorkOrderServiceResolver = () => Promise<WorkOrderService>;

export class WorkOrderController {
  constructor(
    private readonly resolveService: WorkOrderServiceResolver,
    private readonly readConsumption: typeof readFleetConsumption = readFleetConsumption,
  ) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    // B-SAN3-26 (C26-03) — o modo do check-in de cada OS, calculado pelo servidor (o app não decide isenção).
    const checkin = await service.describeCheckinForList(actor, result.items);
    // B-SAN3-15b (P7) — guincho ou prestador, decidido pelo servidor (o app não deduz o tipo).
    const serviceKind = await service.describeServiceKindForList(actor, result.items);
    // A vistoria no app: o id só vai quando o técnico tem como terminá-la (senão o "Concluir OS" do app travaria).
    const checklistIds = await service.describeChecklistIdForList(actor, result.items, serviceKind);
    // B-LEG-M04-07 07e — faturado ou não, decidido pelo servidor (a tela não deduz). `undefined` sem a
    // leitura financeira da tela irmã → a chave `billingStatus` não aparece (sem permissão, não aparece).
    const billingStatus = await service.describeBillingStatusForList(actor, result.items);

    return {
      body: toWorkOrderListDto(result, checkin, serviceKind, billingStatus, checklistIds),
    };
  }

  // B-REQUISITOS-DE-CRIACAO — os pátios que a própria criação aceita para esta pessoa: a tela não oferece o que o servidor recusa.
  async listYardOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const yards = (await service.creatableYards(actor)) ?? []; // OS-PATIO-CRIA:opcoes
    return { data: { yards: yards.map(({ id, name }) => ({ id, name })) } };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.create(actor, request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.created",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: workOrder.code,
        priority: workOrder.priority,
        status: workOrder.status,
      },
    });

    return {
      status: 201,
      data: toWorkOrderDto(workOrder),
    };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { workOrder, links, checklists, mayChangeYard } = await service.getWithLinks(actor, readRouteParam(request.params.workOrderId));
    // B-SAN3-15b (P7) — o detalhe leva o tipo pela mesma regra da lista; só este handler passa a chave.
    const serviceKind = await service.describeServiceKind(actor, workOrder);
    // B-LEG-M04-07 07e — o detalhe leva a situação de faturamento pela MESMA regra da lista.
    const billingStatus = await service.describeBillingStatus(actor, workOrder);

    return {
      data: { ...toWorkOrderDto(workOrder, links, checklists, serviceKind, billingStatus), mayChangeYard },
    };
  }

  async fleetCost(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.getForRead(actor, readRouteParam(request.params.workOrderId));
    const deniedPermissions = readDeniedPermissions(actor);
    const has = (permission: (typeof actor.permissions)[number]) =>
      actor.permissions.includes(permission) && !deniedPermissions.includes(permission);
    const titleActor = { ...actor, deniedPermissions };
    const canReadAmounts = (has("fuel_logs:read") && has("screen:fleet.fuel"))
      || has("financial_entries:read")
      || allowedTitleDirections({ ...titleActor, screenedDirections: titleOperationScreenDirections(titleActor) }, "read").length > 0;
    const expenseLinks = has("expense_report:read") ? "all" : has("expense_report:read_own") ? "own" : "none";
    const result = await this.readConsumption(actor, {}, {
      id: workOrder.id, yardId: workOrder.yardId ?? null, expenseLinks,
    }).catch(() => {
      throw new WorkOrderError(503, "FLEET_COST_UNAVAILABLE", "fleet_cost_unavailable",
        "Não foi possível consultar a composição de frota da ordem.");
    });
    const cost = result.workOrder;
    if (!cost) throw new Error("Composição de frota da ordem indisponível.");
    if (canReadAmounts) return { data: cost };
    return { data: {
      byType: cost.byType.map(({ id, label }) => ({ id, label })),
      lines: cost.lines.map(({ sourceType, sourceId, label, reportId }) => ({
        sourceType, sourceId, label, ...(reportId ? { reportId } : {}),
      })),
    } };
  }

  /**
   * CHECKLIST P1 PR-04c-A (§10) — o AJUSTE do conjunto de vistorias antes do envio ao técnico.
   *
   * Gate: `field_dispatch:create` (na rota). Quem despacha é quem decide o que vai a campo — reusar a
   * permissão que já governa o envio evita inventar chave nova para o mesmo ato operacional. A auditoria
   * registra o QUE mudou; §2.8: o motivo digitado fica na timeline da ordem (sob RBAC), não na auditoria, e o
   * id do cliente da regra nunca sai — só o fato `ruleCustomerScoped`.
   */
  async adjustChecklists(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.adjustChecklists(actor, readRouteParam(request.params.workOrderId), request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.checklists_adjusted",
      resourceType: "work_order",
      resourceId: result.workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: result.workOrder.code,
        added: result.added.map((link) => ({ checklistId: link.checklistId, role: link.role })),
        removed: result.removed.map((link) => ({ checklistId: link.checklistId, role: link.role, source: link.source })),
      },
    });

    return {
      data: toWorkOrderDto(result.workOrder, undefined, result.checklists),
    };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.update(actor, readRouteParam(request.params.workOrderId), request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.updated",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: workOrder.code,
      },
    });

    return {
      data: toWorkOrderDto(workOrder),
    };
  }

  // F3 — a auditoria sai junto da gravação, na mesma transação: aqui só vai o contexto do pedido.
  async changeYard(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.changeYard(
      actor,
      readRouteParam(request.params.workOrderId),
      request.body ?? {},
      extractAuditRequestContext(request),
    );

    if (result.kind === "yard_changed") {
      return {
        status: 409,
        body: {
          error: {
            code: "WORK_ORDER_CONFLICT",
            reason: "yard_changed",
            message: WORK_ORDER_YARD_CHANGED_MESSAGE,
            currentYard: result.currentYard,
          },
        },
      };
    }

    return {
      data: toWorkOrderDto(result.workOrder),
    };
  }

  async changeStatus(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // B-SAN3-26 — a única porta em que a base marca "No local" sem os dígitos (a fila do app exige de todos).
    const workOrder = await service.changeStatus(actor, readRouteParam(request.params.workOrderId), request.body ?? {}, {
      entry: "http_status_route",
    });

    await recordRequestAuditBestEffort(request, {
      action: statusAuditAction(workOrder.status),
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: workOrder.code,
        status: workOrder.status,
      },
    });

    return {
      data: toWorkOrderDto(workOrder),
    };
  }

  // Ω3F-6a (D-Ω3F-6-CANCEL) — cancelar com decisão financeira (usa work_orders:cancel, a permissão que
  // existia no catálogo sem nenhuma rota consumindo).
  async cancel(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.cancel(actor, readRouteParam(request.params.workOrderId), request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.cancelled",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      // Allowlist (§2.8): o MOTIVO fica fora — é texto livre do operador e pode carregar PII (nome,
      // telefone, placa de terceiro). Ele vive na timeline da OS, sob RBAC; a auditoria guarda só o
      // fato e a decisão do dinheiro.
      metadata: {
        code: workOrder.code,
        status: workOrder.status,
        financialDecision: workOrder.financialCancellationDecision ?? null,
      },
    });

    return {
      data: toWorkOrderDto(workOrder),
    };
  }

  // Ω3F-6a (D-Ω3F-6-DUPLICATE) — duplica a OS (perm work_orders:create; a cópia é uma OS nova).
  async duplicate(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.duplicate(actor, readRouteParam(request.params.workOrderId), request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.duplicated",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: workOrder.code,
        priority: workOrder.priority,
        duplicatedFrom: readRouteParam(request.params.workOrderId),
      },
    });

    return {
      status: 201,
      data: toWorkOrderDto(workOrder),
    };
  }

  async assign(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    // D1 — the body may carry optional vehicleId/teamId (or vehicle_id/team_id); the
    // service validates them tenant-scoped and sets the OS FKs when present.
    const workOrder = await service.assign(actor, readRouteParam(request.params.workOrderId), request.body ?? {});

    await recordRequestAuditBestEffort(request, {
      action: "work_order.assigned",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      metadata: {
        code: workOrder.code,
        assignedOperatorId: workOrder.assignedOperatorId,
        assignedUserId: workOrder.assignedUserId,
        vehicleId: workOrder.vehicleId,
        teamId: workOrder.teamId,
      },
    });

    return {
      data: toWorkOrderDto(workOrder),
    };
  }

  // Ω3F-7a — a BASE corrige a quilometragem (km) da OS (PATCH /:id/mileage, perm work_orders:mileage_correct
  // — dedicada, o técnico de campo NÃO a tem). O app preenche pela fila offline (source="app"); aqui é
  // sempre source="base".
  async setMileage(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const workOrder = await service.setMileage(actor, readRouteParam(request.params.workOrderId), request.body ?? {}, "base");

    await recordRequestAuditBestEffort(request, {
      action: "work_order.mileage_updated",
      resourceType: "work_order",
      resourceId: workOrder.id,
      outcome: "success",
      severity: "info",
      // Allowlist (§2.8): código + origem + km (operacional, não é PII/segredo). Sem tenant_id.
      metadata: {
        code: workOrder.code,
        source: workOrder.mileageSource ?? null,
        mileageStart: workOrder.mileageStart ?? null,
        mileageEnd: workOrder.mileageEnd ?? null,
      },
    });

    return {
      data: toWorkOrderDto(workOrder),
    };
  }

  async timeline(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const events = await service.timeline(actor, readRouteParam(request.params.workOrderId));

    return {
      data: events.map(toWorkOrderEventDto),
    };
  }

  // Ω1b-2 — geocodifica o endereço da OS sob demanda (botão "Localizar no mapa").
  async geocode(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as { force?: unknown };
    const force = body.force === true || request.query.force === "true";
    const result = await service.geocodeById(actor, readRouteParam(request.params.workOrderId), force);

    if (!result.geocoded || !result.workOrder) {
      return { data: { geocoded: false, reason: result.reason ?? "Endereço não localizado pelo provedor." } };
    }

    await recordRequestAuditBestEffort(request, {
      action: "work_order.geocoded",
      resourceType: "work_order",
      resourceId: result.workOrder.id,
      outcome: "success",
      severity: "info",
      // Allowlist: nunca logamos a coordenada (dado sensível de localização) — só código e fonte.
      metadata: { code: result.workOrder.code, source: result.workOrder.serviceGeocodeSource ?? null },
    });

    return { data: { geocoded: true, workOrder: toWorkOrderDto(result.workOrder) } };
  }

  // Ω3F-8b (J-MAPAS-5) — geocodifica o DESTINO da OS sob demanda (espelho do geocode de origem).
  async geocodeDestination(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as { force?: unknown };
    const force = body.force === true || request.query.force === "true";
    const result = await service.geocodeDestinationById(actor, readRouteParam(request.params.workOrderId), force);

    if (!result.geocoded || !result.workOrder) {
      return { data: { geocoded: false, reason: result.reason ?? "Endereço de destino não localizado pelo provedor." } };
    }

    await recordRequestAuditBestEffort(request, {
      action: "work_order.destination_geocoded",
      resourceType: "work_order",
      resourceId: result.workOrder.id,
      outcome: "success",
      severity: "info",
      // Allowlist (LGPD/§2.8): NUNCA a coordenada (dado sensível de localização) — só código e fonte.
      metadata: { code: result.workOrder.code, source: result.workOrder.destinationGeocodeSource ?? null },
    });

    return { data: { geocoded: true, workOrder: toWorkOrderDto(result.workOrder) } };
  }

  // Ω3F-8b (J-MAPAS-5) — read minimizado dos pontos de partida do mapa da OS (perm work_orders:read).
  // SEM auditoria: é leitura, e a allowlist proíbe coordenada em log/auditoria (LGPD — item de veto).
  async mapStartPoints(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const points = await service.listMapStartPoints(actor, readRouteParam(request.params.workOrderId));

    return { data: toWorkOrderMapStartPointsDto(points) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}

function statusAuditAction(status: string): string {
  if (status === "cancelled") return "work_order.cancelled";
  if (status === "completed") return "work_order.completed";
  return "work_order.status_changed";
}
