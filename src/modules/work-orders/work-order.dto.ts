import type {
  ListWorkOrdersResult,
  WorkOrder,
  WorkOrderBillingStatus,
  WorkOrderEvent,
  WorkOrderLinks,
  WorkOrderMapStartPoints,
} from "./work-order.types.js";
import type { WorkOrderChecklistRole, WorkOrderChecklistSource } from "./work-order-checklists.types.js";
import type { CheckinListDescription } from "./work-order.checkin.js";
import { toAttendedVehicleDto } from "./work-order.attended-vehicle.js";
import type { FieldServiceKind } from "./work-order.field-kind.js";

/**
 * CHECKLIST P1 PR-04c-A — a projeção pública de uma linha do conjunto de vistorias.
 *
 * §2.8 (allowlist): sai o que a operação precisa para entender e ajustar o conjunto — modelo, etapa,
 * proveniência e posição na fila. NÃO sai o snapshot da linha (payload pesado; o congelado da primária já vive
 * em `checklistSnapshot`), nem `tenant_id`, nem quem adicionou/removeu.
 */
export type WorkOrderChecklistView = {
  readonly checklistId: string;
  readonly role: WorkOrderChecklistRole;
  readonly source: WorkOrderChecklistSource;
  readonly ruleId?: string;
  readonly orderIndex: number;
};

/**
 * Serializes a work order. On the single-detail path (`GET /:id`) the caller
 * passes the resolved cadastro summaries, which are exposed under `links`. Every
 * other path (list, create, update, status, assign, mobile sync) omits the
 * argument, so the response keeps its pre-C2 shape with no `links` key.
 *
 * CHECKLIST P1 PR-04c-A — `checklists` é ADITIVO e segue a mesma disciplina de `links`: quem não passa o
 * argumento não ganha a chave, e `checklistId`/`checklistSnapshot` continuam exatamente onde estavam, com o
 * mesmo significado (a vistoria primária). É o que mantém o app de campo e as integrações antigas intactos —
 * o parser do aplicativo lê chaves nomeadas e ignora as demais.
 */
export function toWorkOrderDto(
  workOrder: WorkOrder,
  links?: WorkOrderLinks,
  checklists?: readonly WorkOrderChecklistView[],
  // B-SAN3-15b (P7) — só o handler `get` passa o tipo; as outras respostas de OS não ganham a chave (o `server_state`
  // do lote do app sai daqui sem ela, e um "unknown" ali poderia apagar o tipo no aparelho).
  serviceKind?: FieldServiceKind,
  // B-LEG-M04-07 07e — só o handler `get` passa (e só quando o ator tem `work_order_financials:read`):
  // aditivo como `serviceKind`, quem não passa não ganha a chave.
  billingStatus?: WorkOrderBillingStatus,
) {
  return {
    id: workOrder.id,
    code: workOrder.code,
    title: workOrder.title,
    description: workOrder.description,
    customerName: workOrder.customerName,
    customerDocument: workOrder.customerDocument,
    customerPhone: workOrder.customerPhone,
    requestSource: workOrder.requestSource,
    requestSourceDescription: workOrder.requestSourceDescription,
    requesterPhone: workOrder.requesterPhone,
    serviceAddress: workOrder.serviceAddress,
    serviceCity: workOrder.serviceCity,
    serviceState: workOrder.serviceState,
    serviceZipCode: workOrder.serviceZipCode,
    serviceLatitude: workOrder.serviceLatitude,
    serviceLongitude: workOrder.serviceLongitude,
    // Ω1b-2 — rastreabilidade do geocode (quando/fonte); null enquanto não geocodificada.
    serviceGeocodedAt: workOrder.serviceGeocodedAt?.toISOString() ?? null,
    serviceGeocodeSource: workOrder.serviceGeocodeSource ?? null,
    // Ω3F-2a — destino (espelho da origem) + campos dinâmicos por tipo. serviceDetails é payload
    // FUNCIONAL que o operador vê (pode conter senha de acesso do residencial) — §2.8: fica no DTO de
    // detalhe, NUNCA em metadata de evento/auditoria/log.
    destinationAddress: workOrder.destinationAddress ?? null,
    destinationCity: workOrder.destinationCity ?? null,
    destinationState: workOrder.destinationState ?? null,
    destinationZipCode: workOrder.destinationZipCode ?? null,
    destinationLatitude: workOrder.destinationLatitude ?? null,
    destinationLongitude: workOrder.destinationLongitude ?? null,
    destinationGeocodedAt: workOrder.destinationGeocodedAt?.toISOString() ?? null,
    destinationGeocodeSource: workOrder.destinationGeocodeSource ?? null,
    serviceDetails: workOrder.serviceDetails ?? null,
    // B-REQUISITOS-DE-CRIACAO — o nome só sai no detalhe: ausente nas respostas de escrita não quer dizer "sem pátio".
    ...(workOrder.yardId === undefined && links === undefined ? {} : { yardId: workOrder.yardId ?? null }),
    ...(links === undefined ? {} : { yardName: workOrder.yardName ?? null }),
    ...yardPendingFields(workOrder),
    priority: workOrder.priority,
    status: workOrder.status,
    assignedOperatorId: workOrder.assignedOperatorId,
    assignedUserId: workOrder.assignedUserId,
    checklistId: workOrder.checklistId,
    // Ω3-c — snapshot imutável do checklist congelado no despacho; null antes do despacho. Aditivo:
    // chega ao GET /work-orders/:id E ao server_state do sync mobile (mobile-work-order-sync). Fora do
    // list DTO (payload enxuto). O consumo (createRun a partir do snapshot) é Ω3-c.1.
    checklistSnapshot: workOrder.checklistSnapshot ?? null,
    customerId: workOrder.customerId ?? null,
    vehicleId: workOrder.vehicleId ?? null,
    ...(workOrder.operationalVehicle !== undefined ? { vehicle: workOrder.operationalVehicle } : {}),
    teamId: workOrder.teamId ?? null,
    serviceCatalogId: workOrder.serviceCatalogId ?? null,
    scheduledFor: workOrder.scheduledFor?.toISOString() ?? null,
    // M-7 (J-MAPAS-8 · SLA real do mapa) — prazo de SLA (ISO) ou null. §2.8: dado FUNCIONAL (prazo), não
    // sensível → ok expor. O changedFields do evento de update lista só a CHAVE (sem valor).
    slaDueAt: workOrder.slaDueAt?.toISOString() ?? null,
    startedAt: workOrder.startedAt?.toISOString() ?? null,
    arrivedAt: workOrder.arrivedAt?.toISOString() ?? null,
    completedAt: workOrder.completedAt?.toISOString() ?? null,
    cancelledAt: workOrder.cancelledAt?.toISOString() ?? null,
    cancellationReason: workOrder.cancellationReason,
    // Ω3F-6 (D-Ω3F-6-CANCEL) — decisão financeira do cancelamento; null quando a OS não foi cancelada
    // por este fluxo. O front mostra o desfecho do dinheiro no cabeçalho da OS cancelada.
    // `clientActionId` fica FORA do DTO de propósito: é chave de idempotência do cliente, não dado da OS.
    financialCancellationDecision: workOrder.financialCancellationDecision ?? null,
    // Ω3F-7a — quilometragem (km) da OS: app preenche / base corrige. A aba KM lê do DETAIL (o list DTO
    // omite, payload enxuto). mileageCorrectedAt = ISO da correção da base, ou null. Aditivo.
    mileageStart: workOrder.mileageStart ?? null,
    mileageEnd: workOrder.mileageEnd ?? null,
    mileageSource: workOrder.mileageSource ?? null,
    mileageCorrectedAt: workOrder.mileageCorrectedAt?.toISOString() ?? null,
    createdBy: workOrder.createdBy,
    updatedBy: workOrder.updatedBy,
    createdAt: workOrder.createdAt.toISOString(),
    updatedAt: workOrder.updatedAt.toISOString(),
    ...(links === undefined ? {} : { links }),
    ...(checklists === undefined ? {} : { checklists: checklists.map(toWorkOrderChecklistDto) }),
    ...(serviceKind === undefined ? {} : { serviceKind }),
    // B-LEG-M04-07 07e — "invoiced" | "not_invoiced"; a chave SÓ existe para quem tem a leitura financeira.
    ...(billingStatus === undefined ? {} : { billingStatus }),
  };
}

export function toWorkOrderChecklistDto(link: WorkOrderChecklistView) {
  return {
    checklistId: link.checklistId,
    role: link.role,
    source: link.source,
    ruleId: link.ruleId ?? null,
    orderIndex: link.orderIndex,
  };
}

export function toWorkOrderListDto(
  result: ListWorkOrdersResult,
  // B-SAN3-26 (C26-03) — o modo do check-in por OS (`WorkOrderService.describeCheckinForList`). Item sem entrada no
  // mapa vale `reference_missing`, que é fail-closed (o app não confirma a chegada dessa OS).
  checkinByWorkOrder?: ReadonlyMap<string, CheckinListDescription>,
  // B-SAN3-15b (P7) — o tipo de atendimento por OS (`WorkOrderService.describeServiceKindForList`). Item sem entrada no
  // mapa vale `unknown`, que é fail-closed (o app não abre porta especializada).
  serviceKindByWorkOrder?: ReadonlyMap<string, FieldServiceKind>,
  // B-LEG-M04-07 07e — a situação de faturamento por OS (`describeBillingStatusForList`). `undefined` = o
  // ator não tem `work_order_financials:read`: a chave não sai em NENHUM item (sem permissão, não aparece).
  billingStatusByWorkOrder?: ReadonlyMap<string, WorkOrderBillingStatus>,
  // A vistoria que o app pode terminar, por OS (`describeChecklistIdForList`). OS sem entrada no mapa sai `null`.
  checklistIdByWorkOrder?: ReadonlyMap<string, string>,
) {
  return {
    items: result.items.map((workOrder) => {
      const checkin = checkinByWorkOrder?.get(workOrder.id);
      const billingStatus = billingStatusByWorkOrder?.get(workOrder.id);
      return {
        id: workOrder.id,
        code: workOrder.code,
        title: workOrder.title,
        status: workOrder.status,
        priority: workOrder.priority,
        customerName: workOrder.customerName,
        yardId: workOrder.yardId ?? null,
        yardName: workOrder.yardName ?? null,
        ...yardPendingFields(workOrder),
        serviceAddress: workOrder.serviceAddress,
        // Ω1b (Mapa · pins de chamado): coordenadas da OS para o Mapa Operacional posicionar o pin.
        // `null` quando ainda não geocodificada — o mapa lista a OS no painel "Sem localização".
        serviceLatitude: workOrder.serviceLatitude ?? null,
        serviceLongitude: workOrder.serviceLongitude ?? null,
        assignedOperatorId: workOrder.assignedOperatorId ?? null,
        assignedUserId: workOrder.assignedUserId ?? null,
        // O app de campo só baixa a lista: este id abre a vistoria e trava o "Concluir OS". Não é "a OS tem modelo
        // vinculado" (isso é o detalhe), e sim "há vistoria que esta pessoa termina no app".
        checklistId: checklistIdByWorkOrder?.get(workOrder.id) ?? null,
        // F6 (Mapa real): badges de manutencao/seguro no pin precisam da viatura da OS
        vehicleId: workOrder.vehicleId ?? null,
        ...(workOrder.operationalVehicle !== undefined ? { vehicle: workOrder.operationalVehicle } : {}),
        scheduledFor: workOrder.scheduledFor?.toISOString() ?? null,
        // M-7 (J-MAPAS-8 · SLA real do mapa) — CHAVE: o Mapa Operacional lê o prazo de SLA da lista para
        // colorir/ordenar a fila (client-side). null quando a OS não tem prazo. Dado funcional, não sensível.
        slaDueAt: workOrder.slaDueAt?.toISOString() ?? null,
        // B-GUI-D1 — o destino (endereço e coordenada) e o veículo atendido, para o app de campo. Sempre presentes (valor
        // ou null). `attendedVehicle` sai por lista FECHADA de 3 chaves de `serviceDetails` (a placa mascarada pela
        // referência do check-in, o modelo e a cor); o resto de `serviceDetails` continua só no detalhe.
        destinationAddress: workOrder.destinationAddress ?? null, // B-GUI-D1
        destinationLatitude: workOrder.destinationLatitude ?? null, // B-GUI-D1
        destinationLongitude: workOrder.destinationLongitude ?? null, // B-GUI-D1
        attendedVehicle: toAttendedVehicleDto(workOrder.serviceDetails), // B-GUI-D1
        createdAt: workOrder.createdAt.toISOString(),
        // B-SAN3-26 — só o modo e os 2 caracteres finais da placa; a placa inteira e o `serviceDetails` (que tem a
        // senha de acesso do residencial) ficam no detalhe.
        checkinMode: checkin?.mode ?? "reference_missing",
        checkinPlateTail: checkin?.plateTail ?? null,
        serviceKind: serviceKindByWorkOrder?.get(workOrder.id) ?? "unknown",
        // B-LEG-M04-07 07e — aditivo: só sai para quem tem `work_order_financials:read`.
        ...(billingStatus === undefined ? {} : { billingStatus }),
      };
    }),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
      // B-SAN3-13 — opaco: o cliente devolve em `?cursor=` tal como recebeu; `null` = acabou.
      nextCursor: result.nextCursor,
    },
    // B-LEG-M04-07 07e — só com `billing_status=not_invoiced`: soma e contagem do MESMO recorte da lista
    // INTEIRA (organização, pátios do usuário e demais filtros), calculadas no servidor; dinheiro agrupado
    // por moeda (nunca se somam moedas diferentes).
    ...(result.billingTotals === undefined
      ? {}
      : {
          billingTotals: {
            count: result.billingTotals.count,
            byCurrency: result.billingTotals.byCurrency.map(({ currency, amount }) => ({ currency, amount })),
          },
        }),
  };
}

/**
 * Ω3F-8b (J-MAPAS-5) — serializa o read minimizado do mapa da OS. §2.8: expõe SÓ coordenadas (dado
 * próprio do tenant) + rótulos de exibição; NUNCA tenant_id, place_id, chave ou id de operador. O
 * técnico vem SEM userId (minimização LGPD — a aba não precisa identificar quem, só a posição/idade).
 */
export function toWorkOrderMapStartPointsDto(points: WorkOrderMapStartPoints) {
  return {
    origin: points.origin
      ? { latitude: points.origin.latitude, longitude: points.origin.longitude, address: points.origin.address ?? null }
      : null,
    destination: points.destination
      ? {
          latitude: points.destination.latitude,
          longitude: points.destination.longitude,
          address: points.destination.address ?? null,
        }
      : null,
    technician: points.technician
      ? {
          latitude: points.technician.latitude,
          longitude: points.technician.longitude,
          capturedAt: points.technician.capturedAt.toISOString(),
        }
      : null,
    bases: points.bases.map((base) => ({
      id: base.id,
      name: base.name,
      latitude: base.latitude,
      longitude: base.longitude,
    })),
  };
}

export function toWorkOrderEventDto(event: WorkOrderEvent) {
  return {
    id: event.id,
    workOrderId: event.workOrderId,
    eventType: event.eventType,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorUserId: event.actorUserId,
    message: event.message,
    metadata: event.metadata,
    createdAt: event.createdAt.toISOString(),
  };
}

// F3 — só nas OS de antes, sem pátio gravado: a tela oferece "Completar pátio" e mostra o padrão da unidade como sugestão.
function yardPendingFields(workOrder: WorkOrder) {
  return workOrder.yardPending
    ? { yardPending: true, ...(workOrder.suggestedYard ? { suggestedYard: workOrder.suggestedYard } : {}) }
    : {};
}
