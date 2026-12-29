import type {
  WorkOrderChecklistLink,
  WorkOrderChecklistRole,
  WorkOrderChecklistSource,
  WorkOrderDetail,
  WorkOrderEvent,
  WorkOrderFinancialCancellationDecision,
  WorkOrderLinkedCustomer,
  WorkOrderLinkedServiceCatalog,
  WorkOrderLinkedTeam,
  WorkOrderLinkedVehicle,
  WorkOrderListItem,
  WorkOrderPriority,
  WorkOrderRegistryLinks,
  WorkOrderRegistryLinksDetail,
  WorkOrdersData,
  WorkOrdersFilters,
  WorkOrdersPagination,
  WorkOrdersSummary,
  WorkOrderStatus,
  WorkOrderYardOption,
} from "./work-orders.types";

// B1 (OS integrada): converte os vínculos selecionados (camelCase) no recorte snake_case
// do payload POST /work-orders. Apenas os vínculos preenchidos entram — vazio é omitido.
export type WorkOrderRegistryLinksPayload = {
  customer_id?: string;
  vehicle_id?: string;
  team_id?: string;
  service_catalog_id?: string;
};

export function buildRegistryLinksPayload(links: WorkOrderRegistryLinks): WorkOrderRegistryLinksPayload {
  const payload: WorkOrderRegistryLinksPayload = {};
  const customerId = links.customerId?.trim();
  const vehicleId = links.vehicleId?.trim();
  const teamId = links.teamId?.trim();
  const serviceCatalogId = links.serviceCatalogId?.trim();
  if (customerId) payload.customer_id = customerId;
  if (vehicleId) payload.vehicle_id = vehicleId;
  if (teamId) payload.team_id = teamId;
  if (serviceCatalogId) payload.service_catalog_id = serviceCatalogId;
  return payload;
}

const statusLabels: Record<WorkOrderStatus, string> = {
  open: "Aberta",
  assigned: "Atribuída",
  accepted: "Aceita",
  on_route: "Em deslocamento",
  on_site: "No local",
  in_progress: "Em atendimento",
  paused: "Pausada",
  completed: "Concluída",
  cancelled: "Cancelada",
  rejected: "Recusada",
};

const priorityLabels: Record<WorkOrderPriority, string> = {
  low: "Baixa",
  medium: "Média",
  high: "Alta",
  urgent: "Urgente",
};

// CHECKLIST P1 PR-04c-A · §3 — a UI nunca lê a chave técnica. Os rótulos são os do protótipo do dono
// ("Vistoria de coleta", card "Checklists vinculados" — docs/claude-code-handoff/ERP Web.dc.html:1944-1945);
// a etapa genérica é "geral" porque é a vistoria que vale para a ordem inteira, sem etapa declarada.
const checklistRoleLabels: Record<WorkOrderChecklistRole, string> = {
  collection: "Vistoria de coleta",
  delivery: "Vistoria de entrega",
  generic: "Vistoria geral",
};

// Proveniência em linguagem de negócio — e o rótulo diz SÓ o que o dado prova.
//
// `resolved` é afirmação segura: o banco carrega o CHECK biconditional
// `(checklist_source = 'resolved') = (rule_id IS NOT NULL)`, então existe uma regra registrada por trás da
// linha e ela pode ser apontada.
//
// `manual` NÃO é "alguém escolheu à mão" — é o BALDE DO RESTO. A definição do domínio o diz com todas as
// letras (src/modules/work-orders/work-order-checklists.types.ts): override no create/update, ajuste do
// operador, cópia do duplicate — e, além disso, a VISÃO SINTÉTICA de toda ordem anterior ao 04c (sem backfill,
// promoção preguiçosa: `role: "generic", source: "manual"`), que é o estado de TODA ordem que existe hoje.
// Duplicar uma OS também carimba `manual` em cada linha copiada, inclusive nas que eram `resolved`.
// O único fato comum a esses casos é a AUSÊNCIA de regra registrada; autoria humana não está entre eles.
// Este chip é lido no dossiê que o §12.1 invoca — escrever "adicionada manualmente" ali seria fabricar autoria.
const checklistSourceLabels: Record<WorkOrderChecklistSource, string> = {
  resolved: "definida por regra",
  manual: "sem regra registrada",
};

/**
 * B-SAN3-01 ciclo 2 (emenda 3 (r), C2-N2) — o corpo 2xx TRAZ uma lista? (`[]`, `{ items: [] }`, `{ data: [] }` ou
 * `{ data: { items: [] } }` — as formas que `adaptWorkOrdersResponse` lê). Sem lista nenhuma a resposta não prova
 * "a organização não tem OS": é resposta que a web não reconhece, e o service a trata como FALHA (propriedade P2 —
 * o desconhecido cai no erro, nunca no vazio com KPIs "0").
 */
export function hasWorkOrdersList(response: unknown): boolean {
  if (Array.isArray(response)) return true;
  const payload = readRecord(response);
  return (readArray(payload?.items) ?? readArray(payload?.data) ?? readArray(readRecord(payload?.data)?.items)) !== undefined;
}

export function adaptWorkOrdersResponse(response: unknown, source: WorkOrdersData["source"] = "api", fallbackReason?: string): WorkOrdersData {
  const payload = readRecord(response);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(payload?.items) ?? readArray(payload?.data) ?? readArray(readRecord(payload?.data)?.items) ?? [];
  const items = itemsSource.map((item) => adaptWorkOrderItem(item)).filter((item): item is WorkOrderListItem => Boolean(item));
  const pagination = adaptPagination(payload, items.length);

  return {
    items,
    pagination,
    source,
    fallbackReason,
  };
}

export function adaptWorkOrderResponse(response: unknown): WorkOrderDetail | null {
  const payload = readRecord(response);
  return adaptWorkOrderItem(readRecord(payload?.data) ?? response);
}

export function adaptWorkOrderTimelineResponse(response: unknown): WorkOrderEvent[] {
  const payload = readRecord(response);
  const items = readArray(payload?.data) ?? readArray(response) ?? [];

  return items
    .map((item) => adaptWorkOrderEvent(item))
    .filter((item): item is WorkOrderEvent => Boolean(item))
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
}

export function filterWorkOrders(items: readonly WorkOrderListItem[], filters: WorkOrdersFilters): WorkOrderListItem[] {
  const search = normalize(filters.search);
  const fromTime = parseOptionalDate(filters.from);
  const toTime = parseOptionalDate(filters.to);
  const operator = filters.assignedOperatorId.trim();

  return items.filter((item) => {
    if (filters.status !== "all" && item.status !== filters.status) return false;
    if (filters.priority !== "all" && item.priority !== filters.priority) return false;
    if (operator && item.assignedOperatorId !== operator && item.assignedUserId !== operator) return false;

    const createdTime = parseOptionalDate(item.createdAt);
    if (fromTime && createdTime && createdTime < fromTime) return false;
    if (toTime && createdTime && createdTime > toTime) return false;

    if (!search) return true;
    return [item.code, item.title, item.customerName, item.serviceAddress, item.assignedOperatorId, item.assignedUserId]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

export function calculateWorkOrdersSummary(items: readonly WorkOrderListItem[]): WorkOrdersSummary {
  return {
    total: items.length,
    open: items.filter((item) => item.status === "open").length,
    assigned: items.filter((item) => item.status === "assigned" || item.status === "accepted").length,
    inService: items.filter((item) => item.status === "on_route" || item.status === "on_site" || item.status === "in_progress" || item.status === "paused").length,
    completed: items.filter((item) => item.status === "completed").length,
    cancelled: items.filter((item) => item.status === "cancelled" || item.status === "rejected").length,
    urgent: items.filter((item) => item.priority === "urgent").length,
  };
}

export function getWorkOrderStatusLabel(status: WorkOrderStatus): string {
  return statusLabels[status];
}

export function getWorkOrderPriorityLabel(priority: WorkOrderPriority): string {
  return priorityLabels[priority];
}

/**
 * CHECKLIST P1 PR-04c-A — rótulo de uma linha do conjunto de vistorias.
 *
 * Etapa desconhecida (ou ausente) devolve "Vistoria", sem adjetivo: o DTO não manda o nome do modelo, então
 * inventar um nome — ou chutar uma etapa — seria fabricar prova (D-007). A tela mostra a linha assim e
 * declara, ao lado, que a etapa não veio.
 */
export function getWorkOrderChecklistRoleLabel(role: WorkOrderChecklistRole | null | undefined): string {
  return role ? checklistRoleLabels[role] : "Vistoria";
}

/** Origem da linha. `null` quando o servidor não informou — a tela simplesmente não mostra o chip. */
export function getWorkOrderChecklistSourceLabel(source: WorkOrderChecklistSource | null | undefined): string | null {
  return source ? checklistSourceLabels[source] : null;
}

/**
 * CHECKLIST P1 PR-04c-A — chave de lista (React `key`) de uma linha do conjunto de vistorias.
 *
 * O DTO da junção NÃO manda o id da linha (`toWorkOrderChecklistDto` expõe modelo/etapa/origem/fila), então a
 * tela não tem chave primária para usar — compõe a que dá. A identidade do domínio é `(modelo, etapa)`, única
 * entre as linhas VIVAS por índice parcial no banco; só que a tela normaliza para `null` toda etapa que ESTE
 * build não conhece, e o eixo VAI crescer (`custody_field`/`custody_yard` já foram nomeados pelo dono). Duas
 * linhas do MESMO modelo em duas etapas novas colidiriam numa chave feita só de `(modelo, etapa)`.
 *
 * Por isso a POSIÇÃO na lista entra na chave quando — e só quando — a etapa não é conhecida: é o que resta de
 * único ali, e o caso de etapa conhecida continua com chave estável, independente da posição. `orderIndex`
 * sozinho não resolveria: o banco não o declara único entre as linhas vivas (só `(modelo, etapa)` é).
 */
export function getWorkOrderChecklistLinkKey(
  link: Pick<WorkOrderChecklistLink, "checklistId" | "role">,
  position: number,
): string {
  return link.role ? `${link.checklistId}:${link.role}` : `${link.checklistId}:sem-etapa#${position}`;
}

export function getWorkOrderStatusTone(status: WorkOrderStatus) {
  if (status === "completed") return "success" as const;
  if (status === "cancelled" || status === "rejected") return "danger" as const;
  if (status === "paused") return "warning" as const;
  if (status === "open" || status === "assigned" || status === "accepted") return "info" as const;
  return "pending" as const;
}

export function getWorkOrderPriorityTone(priority: WorkOrderPriority) {
  if (priority === "urgent") return "danger" as const;
  if (priority === "high") return "warning" as const;
  if (priority === "medium") return "info" as const;
  return "default" as const;
}

export function formatWorkOrderDate(value: string | null | undefined): string {
  if (!value) return "Não informado";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Data inválida";

  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** Pátio na lista e no detalhe. `null` = o servidor não informou (nunca lido como "Sem pátio"). */
export function workOrderYardLabel(order: Pick<WorkOrderListItem, "yardId" | "yardName" | "yardPending" | "suggestedYardName">): string | null {
  if (order.yardPending) return order.suggestedYardName ? `Sem pátio · sugerido: ${order.suggestedYardName}` : "Sem pátio";
  if (order.yardName) return order.yardName;
  return order.yardId === null && order.yardName === null ? "Sem pátio" : null;
}

export const WORK_ORDER_YARD_REQUIRED_MESSAGE = "Escolha o pátio responsável por esta ordem de serviço.";

/** Recusas do servidor ligadas ao pátio, em texto de negócio. `undefined` = a recusa é outra. */
export function workOrderYardRefusal(reason: string | undefined): { readonly message: string; readonly reloadYards: boolean } | undefined {
  if (reason === "yard_required") return { message: WORK_ORDER_YARD_REQUIRED_MESSAGE, reloadYards: true };
  if (reason === "yard_not_available") return { message: "Este pátio não está disponível para você. Escolha outro pátio.", reloadYards: true };
  if (reason === "work_order_create_busy") {
    return { message: "O pátio ou o seu acesso está sendo alterado neste momento. Nada foi gravado. Tente de novo em instantes.", reloadYards: false };
  }
  return undefined;
}

/** Lista de pátios da resposta; `null` quando o corpo não é o combinado (falha, nunca "nenhum pátio"). */
export function adaptWorkOrderYardOptions(response: unknown): WorkOrderYardOption[] | null {
  const rows = readArray(readRecord(readRecord(response)?.data)?.yards);
  if (!rows) return null;
  const yards: WorkOrderYardOption[] = [];
  for (const row of rows) {
    const record = readRecord(row);
    const id = record ? readString(record, ["id"]) : undefined;
    const name = record ? readString(record, ["name"]) : undefined;
    if (!id || !name) return null;
    yards.push({ id, name });
  }
  return yards;
}

export function validateWorkOrderForm(input: {
  readonly title: string;
  readonly priority: string;
  readonly serviceLatitude?: string;
  readonly serviceLongitude?: string;
  readonly scheduledFor?: string;
  // Ω3F-2b — espelho client-side do 422 destination_required (backend é a autoridade).
  readonly requiresDestination?: boolean;
  readonly destinationAddress?: string;
  readonly destinationLatitude?: string;
  readonly destinationLongitude?: string;
}): string[] {
  const errors: string[] = [];
  if (!input.title.trim()) errors.push("Título obrigatório.");
  if (!input.priority.trim()) errors.push("Prioridade obrigatória.");
  if (input.serviceLatitude && !isValidLatitude(Number(input.serviceLatitude))) errors.push("Latitude inválida.");
  if (input.serviceLongitude && !isValidLongitude(Number(input.serviceLongitude))) errors.push("Longitude inválida.");
  if (input.scheduledFor && Number.isNaN(Date.parse(input.scheduledFor))) errors.push("Agendamento inválido.");
  if (input.destinationLatitude && !isValidLatitude(Number(input.destinationLatitude))) errors.push("Latitude do destino inválida.");
  if (input.destinationLongitude && !isValidLongitude(Number(input.destinationLongitude))) errors.push("Longitude do destino inválida.");
  // Destino real = endereço OU coordenada completa não-sentinela (mesma regra do backend/mapa; 0/0 não vale).
  if (input.requiresDestination) {
    const hasAddress = Boolean(input.destinationAddress?.trim());
    const lat = input.destinationLatitude?.trim() ? Number(input.destinationLatitude) : undefined;
    const lng = input.destinationLongitude?.trim() ? Number(input.destinationLongitude) : undefined;
    const hasPin = lat !== undefined && lng !== undefined && isValidLatitude(lat) && isValidLongitude(lng) && !(lat === 0 && lng === 0);
    if (!hasAddress && !hasPin) errors.push("Endereço de destino obrigatório para este tipo de serviço.");
  }
  return errors;
}

// Ω3F-2b — monta o objeto plano `service_details` só com valores preenchidos (chaves por tipo:
// socorro {plate,vehicle,color}; residencial {access_code,object,description}). Tudo vazio → undefined.
export function buildServiceDetails(fields: Record<string, string>): Record<string, string> | undefined {
  const entries = Object.entries(fields)
    .map(([key, value]) => [key, value.trim()] as const)
    .filter(([, value]) => value.length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function toApiDateTime(value: string): string | null {
  if (!value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Placa do veículo atendido (campo por tipo de serviço); a chave só existe quando o servidor a mandou. */
function readVehiclePlate(item: Record<string, unknown>): { vehiclePlate?: string } {
  const plate = readString(readRecord(item.serviceDetails ?? item.service_details) ?? {}, ["plate"]);
  return plate ? { vehiclePlate: plate } : {};
}

function adaptWorkOrderItem(input: unknown): WorkOrderDetail | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const title = readString(item, ["title"]);
  const status = normalizeStatus(readString(item, ["status"]));
  const priority = normalizePriority(readString(item, ["priority"]));
  const createdAt = readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString();

  if (!id || !title || !status || !priority) return null;

  return {
    id,
    code: readString(item, ["code"]) ?? id,
    title,
    description: readNullableString(item, ["description"]),
    status,
    priority,
    customerName: readNullableString(item, ["customerName", "customer_name"]),
    customerDocument: readNullableString(item, ["customerDocument", "customer_document"]),
    customerPhone: readNullableString(item, ["customerPhone", "customer_phone"]),
    ...readVehiclePlate(item),
    serviceAddress: readNullableString(item, ["serviceAddress", "service_address"]),
    serviceCity: readNullableString(item, ["serviceCity", "service_city"]),
    serviceState: readNullableString(item, ["serviceState", "service_state"]),
    serviceZipCode: readNullableString(item, ["serviceZipCode", "service_zip_code"]),
    serviceLatitude: readNullableNumber(item, ["serviceLatitude", "service_latitude"]),
    serviceLongitude: readNullableNumber(item, ["serviceLongitude", "service_longitude"]),
    // Ω3F-8b — endereço de destino (a aba Mapa usa para o CTA "geocodificar destino").
    destinationAddress: readNullableString(item, ["destinationAddress", "destination_address"]),
    assignedOperatorId: readNullableString(item, ["assignedOperatorId", "assigned_operator_id"]),
    assignedUserId: readNullableString(item, ["assignedUserId", "assigned_user_id"]),
    vehicleId: readNullableString(item, ["vehicleId", "vehicle_id"]),
    serviceCatalogId: readNullableString(item, ["serviceCatalogId", "service_catalog_id"]),
    ...adaptStoredVehicle(item.serviceDetails ?? item.service_details),
    yardId: readInformedString(item, ["yardId", "yard_id"]),
    yardName: readInformedString(item, ["yardName", "yard_name"]),
    mayChangeYard: item.mayChangeYard === true,
    ...(item.yardPending === true
      ? { yardPending: true, suggestedYardName: readString(readRecord(item.suggestedYard) ?? {}, ["name"]) ?? undefined }
      : {}),
    checklistId: readNullableString(item, ["checklistId", "checklist_id"]),
    scheduledFor: readNullableString(item, ["scheduledFor", "scheduled_for"]),
    // M-7 (J-MAPAS-8) — prazo de SLA real do DTO (PR-A). Leitura defensiva camel/snake; ausência → null
    // (o mapa cai no SLA-PROXY honesto). Nunca inventamos prazo que o backend não derivou.
    slaDueAt: readNullableString(item, ["slaDueAt", "sla_due_at"]),
    startedAt: readNullableString(item, ["startedAt", "started_at"]),
    arrivedAt: readNullableString(item, ["arrivedAt", "arrived_at"]),
    completedAt: readNullableString(item, ["completedAt", "completed_at"]),
    cancelledAt: readNullableString(item, ["cancelledAt", "cancelled_at"]),
    cancellationReason: readNullableString(item, ["cancellationReason", "cancellation_reason"]),
    financialCancellationDecision: normalizeFinancialCancellationDecision(
      readString(item, ["financialCancellationDecision", "financial_cancellation_decision"]),
    ),
    createdBy: readNullableString(item, ["createdBy", "created_by"]),
    updatedBy: readNullableString(item, ["updatedBy", "updated_by"]),
    createdAt,
    updatedAt: readString(item, ["updatedAt", "updated_at"]),
    links: adaptWorkOrderRegistryLinks(item.links ?? item.registryLinks ?? item.registry_links),
    // Ω3F-7a — quilometragem + molde de checklist congelado. Leitura defensiva (camel/snake);
    // ausência vira null/undefined e a UI degrada para o estado vazio honesto.
    mileageStart: readNullableNumber(item, ["mileageStart", "mileage_start"]),
    mileageEnd: readNullableNumber(item, ["mileageEnd", "mileage_end"]),
    mileageSource: readNullableString(item, ["mileageSource", "mileage_source"]),
    mileageCorrectedAt: readNullableString(item, ["mileageCorrectedAt", "mileage_corrected_at"]),
    checklistSnapshot: item.checklistSnapshot ?? item.checklist_snapshot ?? null,
    // CHECKLIST P1 PR-04c-A — conjunto de vistorias (aditivo; só o detalhe manda a chave).
    checklists: adaptWorkOrderChecklistSet(item.checklists ?? item.work_order_checklists),
  };
}

function adaptStoredVehicle(input: unknown): { storedIsVehicle?: boolean; storedPlate?: string } {
  const details = readRecord(input);
  if (!details) return {};
  const plate = readString(details, ["plate"]);
  return { ...(typeof details.is_vehicle === "boolean" ? { storedIsVehicle: details.is_vehicle } : {}), ...(plate ? { storedPlate: plate } : {}) };
}

/**
 * CHECKLIST P1 PR-04c-A — lê o conjunto de vistorias do detalhe da OS.
 *
 * D-007, e é a regra inteira desta função: **chave ausente ≠ conjunto vazio**. Ausente devolve `undefined`
 * (o servidor não informou → a tela cai no campo legado `checklistId`); um array vazio de verdade devolve
 * `[]`. Colapsar os dois casos em `[]` faria uma ordem antiga, ainda não promovida na junção, aparecer como
 * "sem vistoria" — que é exatamente o sumiço silencioso que este bloco existe para acabar.
 *
 * Linha com etapa/origem fora do vocabulário conhecido NÃO é descartada: o eixo de etapas vai crescer, e uma
 * vistoria gravada no banco não pode desaparecer da tela porque este build não conhece a palavra. Ela entra
 * com `role: null`/`source: null` e a UI declara a ausência. Só cai a linha sem `checklistId` — sem o modelo
 * não há vistoria nenhuma para representar.
 */
export function adaptWorkOrderChecklistSet(input: unknown): WorkOrderChecklistLink[] | undefined {
  const items = readArray(input);
  if (!items) return undefined;

  return items
    .map((entry): WorkOrderChecklistLink | null => {
      const record = readRecord(entry);
      if (!record) return null;
      const checklistId = readString(record, ["checklistId", "checklist_id"]);
      if (!checklistId) return null;

      return {
        checklistId,
        role: normalizeChecklistRole(readString(record, ["role"])),
        source: normalizeChecklistSource(readString(record, ["source", "checklistSource", "checklist_source"])),
        ruleId: readNullableString(record, ["ruleId", "rule_id"]),
        orderIndex: readNumber(record, ["orderIndex", "order_index"]) ?? 0,
      };
    })
    .filter((link): link is WorkOrderChecklistLink => link !== null)
    .sort((left, right) => left.orderIndex - right.orderIndex);
}

function normalizeChecklistRole(value: string | undefined): WorkOrderChecklistRole | null {
  if (value === "collection" || value === "delivery" || value === "generic") return value;
  return null;
}

function normalizeChecklistSource(value: string | undefined): WorkOrderChecklistSource | null {
  if (value === "resolved" || value === "manual") return value;
  return null;
}

// C2 (Detalhe de OS enriquecido): interpreta o objeto `links` do detalhe.
// Defensivo: tolera camel/snake, aceita ausência (null) e resolve cada vínculo
// só quando traz um identificador humano (nome/placa) — nunca expõe UUID cru.
export function adaptWorkOrderRegistryLinks(input: unknown): WorkOrderRegistryLinksDetail | null {
  const links = readRecord(input);
  if (!links) return null;

  return {
    customer: adaptLinkedCustomer(links.customer),
    vehicle: adaptLinkedVehicle(links.vehicle),
    team: adaptLinkedTeam(links.team),
    serviceCatalog: adaptLinkedServiceCatalog(links.serviceCatalog ?? links.service_catalog),
  };
}

function adaptLinkedCustomer(input: unknown): WorkOrderLinkedCustomer | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  const name = readString(record, ["name"]);
  if (!id || !name) return null;
  return { id, name, isActive: readBoolean(record, ["isActive", "is_active"]) ?? true };
}

function adaptLinkedVehicle(input: unknown): WorkOrderLinkedVehicle | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  const plate = readString(record, ["plate"]);
  if (!id || !plate) return null;
  return { id, plate, model: readNullableString(record, ["model"]) };
}

function adaptLinkedTeam(input: unknown): WorkOrderLinkedTeam | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  const name = readString(record, ["name"]);
  if (!id || !name) return null;
  return { id, name };
}

function adaptLinkedServiceCatalog(input: unknown): WorkOrderLinkedServiceCatalog | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  const name = readString(record, ["name"]);
  if (!id || !name) return null;
  return { id, name, basePrice: readNullableNumber(record, ["basePrice", "base_price"]) };
}

function adaptWorkOrderEvent(input: unknown): WorkOrderEvent | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const eventType = readString(item, ["eventType", "event_type"]);
  const message = readString(item, ["message"]);
  const createdAt = readString(item, ["createdAt", "created_at"]);
  if (!id || !eventType || !message || !createdAt) return null;

  return {
    id,
    workOrderId: readString(item, ["workOrderId", "work_order_id"]),
    eventType,
    fromStatus: normalizeStatus(readString(item, ["fromStatus", "from_status"])),
    toStatus: normalizeStatus(readString(item, ["toStatus", "to_status"])),
    actorUserId: readNullableString(item, ["actorUserId", "actor_user_id"]),
    message,
    metadata: readRecord(item.metadata) ?? null,
    createdAt,
  };
}

function adaptPagination(payload: Record<string, unknown> | undefined, fallbackTotal: number): WorkOrdersPagination {
  const pagination = readRecord(payload?.pagination) ?? readRecord(readRecord(payload?.data)?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNullableString(input: Record<string, unknown>, keys: readonly string[]): string | null {
  return readString(input, keys) ?? null;
}

/** Como `readNullableString`, mas separa "veio vazio" (`null`) de "não veio" (`undefined`). */
function readInformedString(input: Record<string, unknown>, keys: readonly string[]): string | null | undefined {
  return keys.some((key) => input[key] !== undefined) ? readNullableString(input, keys) : undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readNullableNumber(input: Record<string, unknown>, keys: readonly string[]): number | null {
  return readNumber(input, keys) ?? null;
}

function readBoolean(input: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function normalizeStatus(value: string | undefined): WorkOrderStatus | null {
  if (
    value === "open" ||
    value === "assigned" ||
    value === "accepted" ||
    value === "on_route" ||
    value === "on_site" ||
    value === "in_progress" ||
    value === "paused" ||
    value === "completed" ||
    value === "cancelled" ||
    value === "rejected"
  ) {
    return value;
  }
  return null;
}

// Ω3F-6b — decisão financeira do cancelamento (DTO). Valor fora do conjunto conhecido → null
// (leitura defensiva: o front nunca inventa uma decisão que o backend não gravou).
function normalizeFinancialCancellationDecision(value: string | undefined): WorkOrderFinancialCancellationDecision | null {
  if (value === "keep" || value === "keep_unpaid" || value === "zero") return value;
  return null;
}

function normalizePriority(value: string | undefined): WorkOrderPriority | null {
  if (value === "low" || value === "medium" || value === "high" || value === "urgent") return value;
  return null;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function parseOptionalDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function isValidLatitude(value: number): boolean {
  return Number.isFinite(value) && value >= -90 && value <= 90;
}

function isValidLongitude(value: number): boolean {
  return Number.isFinite(value) && value >= -180 && value <= 180;
}
