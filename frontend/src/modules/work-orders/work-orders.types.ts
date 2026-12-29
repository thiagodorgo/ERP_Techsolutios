export type WorkOrderStatus =
  | "open"
  | "assigned"
  | "accepted"
  | "on_route"
  | "on_site"
  | "in_progress"
  | "paused"
  | "completed"
  | "cancelled"
  | "rejected";

export type WorkOrderPriority = "low" | "medium" | "high" | "urgent";

// Ω3F-6a — destino do dinheiro no cancelamento. Valores TÉCNICOS: só payload/DTO, NUNCA texto de UI
// (§3 / C2 da J-Ω3F-6A). Os rótulos de negócio moram em CancelWorkOrderModal.
export type WorkOrderFinancialCancellationDecision = "keep" | "keep_unpaid" | "zero";

export type WorkOrderListItem = {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description?: string | null;
  readonly status: WorkOrderStatus;
  readonly priority: WorkOrderPriority;
  readonly customerName?: string | null;
  readonly customerPhone?: string | null;
  /** Placa do veículo atendido, quando a OS a informa. */
  readonly vehiclePlate?: string;
  readonly serviceAddress?: string | null;
  readonly serviceCity?: string | null;
  readonly serviceState?: string | null;
  readonly serviceZipCode?: string | null;
  readonly serviceLatitude?: number | null;
  readonly serviceLongitude?: number | null;
  readonly assignedOperatorId?: string | null;
  readonly assignedUserId?: string | null;
  // F6 (Mapa): viatura vinculada à OS (B1). O adapter lê vehicleId/vehicle_id de forma
  // defensiva — o DTO de lista pode omitir o campo; nesse caso fica null e o Mapa
  // simplesmente não exibe badges de Frota para esta OS.
  readonly vehicleId?: string | null;
  // Pátio responsável pela OS. `null` = a OS não tem pátio (só as antigas). AUSENTE = o servidor não informou: a resposta
  // de escrita não traz `yardName`, e isso não é "Sem pátio" (rótulo em `workOrderYardLabel`).
  readonly yardId?: string | null;
  readonly yardName?: string | null;
  // O detalhe informa se o papel do ator pode trocar pátio; permissão e alcance continuam verificados à parte.
  readonly mayChangeYard?: boolean;
  // OS de antes, sem pátio gravado. A sugestão é o padrão da unidade do órgão: só informa, nunca vem marcada.
  readonly yardPending?: boolean;
  readonly suggestedYardName?: string;
  readonly checklistId?: string | null;
  readonly scheduledFor?: string | null;
  // M-7 (J-MAPAS-8) — prazo de SLA REAL derivado pelo backend (PR-A, aditivo tenant-scoped). ISO/TIMESTAMPTZ
  // completo quando há política de SLA aplicável; `null`/ausente quando não há prazo. NUNCA fabricar: o mapa
  // só troca o SLA-PROXY por countdown honesto ("vence em"/"vencido há") quando este campo vem preenchido.
  // NÃO confundir com o `slaDueAt`/`slaState` MOCK de work-orders/types.ts (dado fabricado da tela estática).
  readonly slaDueAt?: string | null;
  readonly startedAt?: string | null;
  readonly arrivedAt?: string | null;
  readonly completedAt?: string | null;
  readonly cancelledAt?: string | null;
  readonly cancellationReason?: string | null;
  // Ω3F-6a — decisão financeira gravada no cancelamento. `null` em OS não cancelada e também em OS
  // cancelada pelo caminho legado (PATCH /status), que não grava decisão.
  readonly financialCancellationDecision?: WorkOrderFinancialCancellationDecision | null;
  readonly createdAt: string;
  readonly updatedAt?: string;
};

// CHECKLIST P1 PR-04c-A — a ordem de serviço passa a carregar um CONJUNTO de vistorias, não uma só.
// Estes tipos espelham o DTO da junção (`toWorkOrderChecklistDto`): modelo, etapa, proveniência e posição
// na fila. O DTO NÃO manda o nome do modelo, então a tela NÃO tem como escrever um nome — e não inventa
// nenhum (D-007); o rótulo que ela mostra é derivado da etapa, que o DTO manda de verdade.
//
// Valores TÉCNICOS: só payload/adapter, NUNCA texto de UI (§3) — os rótulos de negócio moram em
// `work-orders.adapter.ts` (getWorkOrderChecklistRoleLabel / getWorkOrderChecklistSourceLabel).
export type WorkOrderChecklistRole = "collection" | "delivery" | "generic";

export type WorkOrderChecklistSource = "resolved" | "manual";

export type WorkOrderChecklistLink = {
  /** Id do MODELO de vistoria. Nunca renderizado (UUID não é rótulo). */
  readonly checklistId: string;
  /**
   * Etapa da vistoria dentro da ordem. `null` quando o servidor manda uma etapa que ESTE build ainda não
   * conhece — o vocabulário vai crescer (custódia já foi nomeada pelo dono), e uma vistoria que existe no
   * banco não pode sumir da tela por causa de uma palavra nova. Ela aparece sem etapa, dizendo isso.
   */
  readonly role: WorkOrderChecklistRole | null;
  /** Proveniência: regra de aplicabilidade × escolha manual. `null` quando o servidor não informou. */
  readonly source: WorkOrderChecklistSource | null;
  readonly ruleId?: string | null;
  readonly orderIndex: number;
};

// B-GUI-02 — o corpo do `PATCH /work-orders/:id/checklists` (Emenda 1, §2; Emenda 1.1, §2.1): UMA linha por chamada,
// sempre em camelCase e sempre com a etapa. A lista vazia é omitida. Montado só por `buildChecklistAdjustmentBody`.
export type WorkOrderChecklistAdjustmentBody = {
  readonly add?: readonly { readonly checklistId: string; readonly role: "collection" | "delivery" }[];
  readonly remove?: readonly { readonly checklistId: string; readonly role: WorkOrderChecklistRole; readonly reason: string }[];
};

// C2 (Detalhe de OS enriquecido): vínculos resolvidos que o backend anexa ao
// GET /work-orders/:id. Cada campo é null quando a FK está ausente/irresolúvel.
export type WorkOrderLinkedCustomer = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
};

export type WorkOrderLinkedVehicle = {
  readonly id: string;
  readonly plate: string;
  readonly model: string | null;
};

export type WorkOrderLinkedTeam = {
  readonly id: string;
  readonly name: string;
};

export type WorkOrderLinkedServiceCatalog = {
  readonly id: string;
  readonly name: string;
  readonly basePrice: number | null;
};

export type WorkOrderRegistryLinksDetail = {
  readonly customer: WorkOrderLinkedCustomer | null;
  readonly vehicle: WorkOrderLinkedVehicle | null;
  readonly team: WorkOrderLinkedTeam | null;
  readonly serviceCatalog: WorkOrderLinkedServiceCatalog | null;
};

export type WorkOrderDetail = WorkOrderListItem & {
  readonly customerDocument?: string | null;
  // F25 — o serviço da OS e o que ela já declarou sobre o veículo (a cópia só pergunta o que falta).
  readonly serviceCatalogId?: string | null;
  readonly storedIsVehicle?: boolean;
  readonly storedPlate?: string | null;
  readonly createdBy?: string | null;
  readonly updatedBy?: string | null;
  // Ω3F-8b — destino da OS (endereço; coordenadas vêm do read minimizado do mapa). `null`/ausente
  // quando o tipo de serviço não exige destino. A aba Mapa usa o endereço para o CTA "geocodificar destino".
  readonly destinationAddress?: string | null;
  // C2: vínculos resolvidos com os Cadastros (A1-A4). Ausente em OS antigas
  // ou em backend sem C2 — a tela degrada para o snapshot do cliente.
  readonly links?: WorkOrderRegistryLinksDetail | null;
  // Ω3F-7a — quilometragem da OS (app + correção da base). `null` quando o app não informou.
  // `mileageSource`: "app" (preenchido no campo) | "base" (corrigido no escritório).
  readonly mileageStart?: number | null;
  readonly mileageEnd?: number | null;
  readonly mileageSource?: string | null;
  readonly mileageCorrectedAt?: string | null;
  // Ω3F-7a — molde de checklist congelado que o técnico preencheu no app (JSON opaco).
  // `null`/ausente quando nenhum checklist foi preenchido. Renderizado de forma defensiva na aba Mobile.
  readonly checklistSnapshot?: unknown;
  // CHECKLIST P1 PR-04c-A — conjunto de vistorias da ordem (chave `checklists` do DTO de detalhe).
  // ADITIVO, como `links`: só o caminho de detalhe manda a chave. `undefined` significa "o servidor NÃO
  // informou" (backend anterior ao 04c, DTO de lista, sync) — NÃO significa "esta ordem não tem vistoria".
  // Quem lê cai, nesse caso, no campo legado `checklistId`, que é a mesma precedência do backend
  // (`effectiveChecklistSet`: junção viva → visão sintética da ordem legada → vazio).
  readonly checklists?: readonly WorkOrderChecklistLink[];
};

// Ω3F-7b — correção de quilometragem pela BASE (PATCH /work-orders/:id/mileage). Ambos opcionais,
// mas ao menos um é obrigatório (o backend recusa 400 mileage_required quando o corpo vem vazio).
export type WorkOrderMileageCorrectionPayload = {
  readonly mileageStart?: number;
  readonly mileageEnd?: number;
};

export type WorkOrderEvent = {
  readonly id: string;
  readonly workOrderId?: string;
  readonly eventType: string;
  readonly fromStatus?: WorkOrderStatus | null;
  readonly toStatus?: WorkOrderStatus | null;
  readonly actorUserId?: string | null;
  readonly message: string;
  readonly metadata?: Record<string, unknown> | null;
  readonly createdAt: string;
};

export type WorkOrdersPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type WorkOrdersSource = "api" | "mock" | "fallback";

export type WorkOrdersData = {
  readonly items: WorkOrderListItem[];
  readonly pagination: WorkOrdersPagination;
  readonly source: WorkOrdersSource;
  readonly fallbackReason?: string;
  // B-SAN3-01 — 403 distinto de erro de sistema (§7 "acesso não permitido"). Só o caminho real preenche;
  // `source: "fallback"` + `forbidden: true` = a lista está vazia porque o ator não pode vê-la, não porque falhou.
  readonly forbidden?: boolean;
};

// B-SAN3-01 (P-008) — resultado do detalhe SEM OS fabricada. `workOrder: null` com a razão discriminada:
// `notFound` (404 — inclusive cross-tenant, o backend não vaza existência), `forbidden` (403) ou `fallbackReason`
// (5xx/rede/2xx sem OS). Espelho de `platform-tenant-detail.types.ts`. O service NUNCA lança.
export type WorkOrderDetailResult = {
  readonly workOrder: WorkOrderDetail | null;
  readonly source: WorkOrdersSource;
  readonly fallbackReason?: string;
  readonly notFound?: boolean;
  readonly forbidden?: boolean;
};

export type WorkOrdersFilters = {
  readonly search: string;
  readonly status: WorkOrderStatus | "all";
  readonly priority: WorkOrderPriority | "all";
  readonly assignedOperatorId: string;
  readonly from: string;
  readonly to: string;
  /** Só as OS sem pátio gravado (o servidor recusa a quem não vê a empresa inteira). */
  readonly yard?: "none";
  /** Só as OS deste cadastro de cliente. */
  readonly customerId?: string;
  /** Concluídas sem título a receber: o servidor decide e devolve a soma do recorte inteiro. */
  readonly billingStatus?: "not_invoiced";
};

export type WorkOrdersApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type WorkOrderCreatePayload = {
  readonly title: string;
  readonly requestSource?: "whatsapp" | "telefone" | "presencial" | "portal_autoridade" | "outro";
  readonly requestSourceDescription?: string;
  readonly requesterPhone?: string;
  readonly description?: string;
  readonly customerName?: string;
  readonly customerPhone?: string;
  readonly serviceAddress?: string;
  readonly serviceCity?: string;
  readonly serviceState?: string;
  readonly serviceZipCode?: string;
  readonly serviceLatitude?: number | null;
  readonly serviceLongitude?: number | null;
  // Ω3F-2b — destino (#24, tipos que exigem: reboque) + campos dinâmicos por tipo (#23).
  // Backend é a autoridade (422 destination_required); a UI só espelha. service_details = objeto plano.
  readonly destinationAddress?: string;
  readonly destinationCity?: string;
  readonly destinationState?: string;
  readonly destinationZipCode?: string;
  readonly destinationLatitude?: number | null;
  readonly destinationLongitude?: number | null;
  readonly service_details?: Record<string, string | boolean>;
  readonly priority: WorkOrderPriority;
  readonly scheduledFor?: string | null;
  // B1 (OS integrada): vínculos opcionais com os Cadastros (A1-A4).
  // Enviados em snake_case, exatamente como o contrato POST /work-orders espera.
  // Quando customer_id é enviado, o backend deriva o snapshot do cliente (nome/documento/telefone).
  readonly customer_id?: string;
  readonly vehicle_id?: string;
  readonly team_id?: string;
  readonly service_catalog_id?: string;
  // Pátio responsável. O servidor é a autoridade (422 sem pátio ou com pátio fora do alcance).
  readonly yard_id?: string;
};

// Completar ou trocar o pátio. `expected_yard_id` é o que a tela mostrava (`null` = sem pátio).
export type WorkOrderYardChangePayload = {
  readonly yard_id: string;
  readonly expected_yard_id: string | null;
  readonly reason?: string;
};

// Um pátio que a pessoa pode pôr numa OS nova (GET /work-orders/options/yards): só id e nome.
export type WorkOrderYardOption = { readonly id: string; readonly name: string };

// Vínculos de cadastro selecionados na UI (ids camelCase internos do formulário).
export type WorkOrderRegistryLinks = {
  readonly customerId?: string;
  readonly vehicleId?: string;
  readonly teamId?: string;
  readonly serviceCatalogId?: string;
};

export type WorkOrderUpdatePayload = Partial<Omit<WorkOrderCreatePayload, "yard_id">> & {
  readonly checklistId?: string | null;
};

export type WorkOrderStatusPayload = {
  readonly status: WorkOrderStatus;
  readonly message?: string;
  readonly cancellationReason?: string;
};

// Ω3F-6b — POST /work-orders/:id/cancel. A decisão é OBRIGATÓRIA (o backend recusa 422
// invalid_financial_decision quando ausente/inválida) e o motivo também (400 cancellation_reason_required).
export type WorkOrderCancelPayload = {
  readonly financialDecision: WorkOrderFinancialCancellationDecision;
  readonly reason: string;
};

// Ω3F-6b — POST /work-orders/:id/duplicate. NÃO existe "copiar orçamento": a OS duplicada nasce sem
// valores/preço congelado (invariante do domínio). `clientActionId` blinda o duplo-clique (409 no replay).
export type WorkOrderDuplicatePayload = {
  readonly copyComments?: boolean;
  readonly copyChecklist?: boolean;
  readonly clientActionId?: string;
  readonly yardId?: string;
  readonly serviceDetails?: { readonly is_vehicle?: boolean; readonly plate?: string };
};

export type WorkOrderAssignPayload = {
  readonly operatorId: string;
  readonly userId?: string;
  readonly message?: string;
};

export type WorkOrdersSummary = {
  readonly total: number;
  readonly open: number;
  readonly assigned: number;
  readonly inService: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly urgent: number;
};

export const WORK_ORDER_STATUSES: readonly WorkOrderStatus[] = [
  "open",
  "assigned",
  "accepted",
  "on_route",
  "on_site",
  "in_progress",
  "paused",
  "completed",
  "cancelled",
  "rejected",
];

export const WORK_ORDER_PRIORITIES: readonly WorkOrderPriority[] = ["low", "medium", "high", "urgent"];

/** Quantas OS concluídas estão sem faturar e quanto falta faturar nelas, por moeda. Contas do servidor. */
export type WorkOrderBillingPending = {
  readonly count: number;
  readonly byCurrency: readonly { readonly currency: string; readonly amount: number }[];
};
