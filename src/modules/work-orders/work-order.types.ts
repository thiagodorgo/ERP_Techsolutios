import type { Permission, Role } from "../core-saas/permissions/catalog.js";
// `import type` (apagado na compilação) — work-order-checklists.types.ts importa o WorkOrderError daqui, e um
// import de VALOR fecharia o ciclo em runtime.
import type { WorkOrderChecklistLinkInput } from "./work-order-checklists.types.js";
// B-SAN3-26 — `import type` pela mesma razão: work-order.checkin.ts importa o WorkOrderError daqui.
import type { CheckinVerdict } from "./work-order.checkin.js";
// B-LEG-M10-03 (G-1/R4.4) — tipo do payload normalizado da pré-entrada (idempotência + contrato).
import type { TowIntakePayload } from "./work-order.tow-intake.js";

export const WORK_ORDER_STATUSES = [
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
] as const;

export const WORK_ORDER_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

// B-LEG-M04-07 07e — a situação de faturamento da OS na lista/detalhe de GET /work-orders (regra e
// permissão em work-order-billing.ts): "invoiced" = existe Título a receber VÁLIDO sobre a OS (vivo,
// status ≠ cancelled; complementar conta, parcialmente pago conta); "not_invoiced" = não existe. O
// FILTRO `billing_status=not_invoiced` exige ainda status "completed" (o corte da tela irmã).
export const WORK_ORDER_BILLING_STATUSES = ["not_invoiced", "invoiced"] as const;
export type WorkOrderBillingStatus = (typeof WORK_ORDER_BILLING_STATUSES)[number];

/** B-LEG-M04-07 07e — soma e contagem do MESMO recorte da lista (organização, pátios e filtros), no
 * servidor. O dinheiro sai AGRUPADO POR MOEDA — moedas diferentes nunca se somam. `amount` = Σ dos itens
 * faturáveis (ativos e ainda não faturados) das OS do recorte. */
export type WorkOrderBillingTotals = {
  readonly count: number;
  readonly byCurrency: readonly { readonly currency: string; readonly amount: number }[];
};

// Ω3F-6 (D-Ω3F-6-CANCEL) — decisão financeira obrigatória ao cancelar:
//   keep        → mantém os itens financeiros e a cobrança (serviço prestado antes do cancelamento);
//   keep_unpaid → mantém os itens no extrato, mas a OS não deve gerar recebimento/comissão;
//   zero        → soft-delete dos itens ATIVOS: o total agregado vira 0 e as linhas persistem com
//                 deleted_at (auditoria). NÃO "zera valores" (que deixaria linhas 0,00 poluindo a aba).
// A decisão gravada na OS é a FONTE DE VERDADE para o módulo de comissões honrar depois; este bloco
// NÃO mexe em comissões (P-Ω3F6-COMISSAO).
export const WORK_ORDER_FINANCIAL_CANCELLATION_DECISIONS = ["keep", "keep_unpaid", "zero"] as const;

export const WORK_ORDER_EVENTS = [
  "work_order_created",
  "work_order_updated",
  "work_order_assigned",
  "work_order_status_changed",
  "work_order_cancelled",
  "work_order_completed",
  // B-REQUISITOS-DE-CRIACAO F3 — o pátio responsável foi completado ou trocado (também quando a unidade troca o padrão).
  "work_order_yard_changed",
  // Ω3F-7a — quilometragem (km) da OS atualizada (app preenche / base corrige). Audit trail de sistema.
  "work_order_mileage_updated",
  // CHECKLIST P1 PR-04c-A — o CONJUNTO de vistorias da ordem tem história própria, e ela chega ao guincheiro
  // SEM uma linha de Dart: `loadTimeline` do app busca a timeline REMOTA da ordem e o cartão já renderiza a
  // `message`. Escrever aqui É escrever na tela do campo — que é o que impede "o operador ajusta no envio" de
  // ser uma promessa que o campo não pode auditar.
  // `work_order_events.event_type` não tem CHECK no banco (medido nas migrações) — nenhuma migração aqui.
  "work_order_checklist_added",
  "work_order_checklist_removed",
  "work_order_checklists_cleared",
  // Emitidos pelo DESPACHO (§7.5 do plano): a vistoria não-primária fica registrada mas só vai a campo na
  // fatia do app; e o modelo despublicado entre a criação e o despacho deixa de sumir em silêncio.
  "work_order_checklist_run_deferred",
  "work_order_checklist_missing_at_dispatch",
  // Ω3-b (LEGADO, D-Ω3F-5-COMMENT) — o comentário NÃO é mais gravado como evento (virou o agregado
  // WorkOrderComment). Este membro fica só para os eventos `work_order_comment` HISTÓRICOS já
  // persistidos (inertes, sem backfill) e para o filtro P-034 do dashboard, que segue os excluindo.
  "work_order_comment",
  // B-SAN3-16 (item 5) — os dois pedidos do técnico que chegam pela fila do app (`work_order.approval_request` e
  // `work_order.unable_to_start`): ficam gravados de forma durável na linha do tempo da OS. O status da OS não muda.
  // O app já traduz o primeiro ("Aprovação solicitada"); o segundo mostra a mensagem do evento. Sem migração (sem CHECK).
  "work_order_approval_requested",
  "work_order_unable_to_start",
  // B-APP-PONTA-A-PONTA FP-3 — o guincheiro chegou ao pátio (`work_order.yard_arrival`). É registro: a situação da OS não
  // muda, e a entrada do veículo no pátio continua sendo do operador, na web.
  "work_order_yard_arrival",
] as const;

/** B-SAN3-16 — o pedido (ou registro) do técnico pela fila do app, gravado por `WorkOrderService.recordFieldRequest`. */
export type FieldRequestKind = "approval_request" | "unable_to_start" | "yard_arrival";

export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];
export type WorkOrderPriority = (typeof WORK_ORDER_PRIORITIES)[number];
export type WorkOrderFinancialCancellationDecision = (typeof WORK_ORDER_FINANCIAL_CANCELLATION_DECISIONS)[number];
export type WorkOrderEventType = (typeof WORK_ORDER_EVENTS)[number];
export type JsonRecord = Record<string, unknown>;

export type WorkOrderActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// B-O6R-07a (Ω6R-SEC-002, §3.3) — ESCOPO POR OBJETO na mutação de OS.
//
// O achado: `work-order.service.ts` filtrava só tenant + id + estado. Um técnico de campo com
// `work_orders:update`/`:status` mutava QUALQUER ordem da organização, inclusive a de outro técnico.
// A permissão diz "pode editar ordem"; ela nunca disse "pode editar a ordem DE QUEM".
//
// A decisão é tomada UMA vez, papel a papel, aqui — e por INCLUSÃO, no idioma de `ROLE_AUTHORITY`
// (catalog.ts): `satisfies Record<Role, …>` faz papel novo sem entrada REPROVAR o `npm run check`.
// Derivar por exclusão ("todo mundo menos os de campo") é o desenho que faz o membro não previsto
// nascer permitido.
//
//   tenant_wide   → gestão/despacho: muta a organização inteira (RBAC_MATRIX l.45, full/create-edit).
//                   É quem redistribui trabalho — travá-lo na própria atribuição quebraria o despacho.
//   assigned_only → CAMPO: muta só a ordem atribuída a si. É a classe que o achado nomeia.
//   no_mutation   → papel que HOJE não tem `work_orders:update` nem `:status` no catálogo (medido:
//                   viewer e auditor têm só `work_orders:read`; finance, inventory e support não têm
//                   nenhuma chave `work_orders:*`). A classificação é honesta, não um "outros": se um
//                   destes vier a ganhar mutação, esta linha é o lugar onde a decisão de escopo tem de
//                   ser tomada, em vez de herdada em silêncio.
export const WORK_ORDER_MUTATION_SCOPE = {
  super_admin: "tenant_wide",
  platform_admin: "tenant_wide",
  tenant_admin: "tenant_wide",
  manager: "tenant_wide",
  operator: "tenant_wide",
  field_dispatcher: "tenant_wide",
  technician: "assigned_only",
  field_technician: "assigned_only",
  viewer: "no_mutation",
  finance: "no_mutation",
  inventory: "no_mutation",
  auditor: "no_mutation",
  support: "no_mutation",
  legacy_consultation: "no_mutation",
  legacy_management_consultation: "no_mutation",
  legacy_yard_operator: "no_mutation",
  legacy_release_operator: "no_mutation",
  legacy_yard_supervisor: "no_mutation",
  legacy_unit_manager: "no_mutation",
  legacy_unit_authority_manager: "no_mutation",
  legacy_finance: "no_mutation",
  legacy_complement_void_impound: "no_mutation",
  legacy_complement_revert_release: "no_mutation",
  legacy_complement_issue_fiscal_document: "no_mutation",
  legacy_complement_manage_fiscal_documents: "no_mutation",
  legacy_complement_read_fiscal_documents: "no_mutation",
  legacy_complement_manage_financial_titles: "no_mutation",
  legacy_complement_manage_users: "no_mutation",
  legacy_complement_notify_presentations: "no_mutation",
  legacy_complement_transport_authorizations: "no_mutation",
  legacy_complement_management_reports: "no_mutation",
  organization_view: "no_mutation", // B-USERS-CONCESSAO:mutacao
} as const satisfies Record<Role, "tenant_wide" | "assigned_only" | "no_mutation">;

export type WorkOrderMutationScope = (typeof WORK_ORDER_MUTATION_SCOPE)[Role];

/**
 * O ator alcança esta ordem SÓ por papel de campo — e portanto só pode mutar a que é dele?
 *
 * A regra é de PRESENÇA, nos dois lados, como o §3.3 do plano a enuncia: o ator tem papel de campo
 * **e** não tem papel de gestão. Não é "todo mundo menos a gestão".
 *
 * RESOLUÇÃO POR UNIÃO — o padrão da casa (um usuário com `manager` + `technician` tem a união das
 * permissões dos dois, `resolvePermissionsForRoles`). Basta UM papel `tenant_wide` para o ator NÃO
 * cair no escopo por objeto: o guard existe para o técnico que é SÓ técnico, não para punir quem
 * acumula função. O caso de dois papéis tem teste próprio.
 *
 * Por que a regra NÃO é "ausência de papel de gestão": chamadores internos do serviço passam contexto
 * sem papel nenhum (`roles: []` — medido em tests/work-order-checklists-sticky*.test.ts), e o
 * middleware HTTP já recusa `roles.length === 0` com 403 `role_required` antes do serviço. Fazer
 * "sem papel ⇒ escopado" não fecharia buraco de HTTP nenhum e quebraria composição interna.
 */
export function actorMutatesAssignedOnly(actor: WorkOrderActorContext): boolean {
  const scopes: Record<string, WorkOrderMutationScope | undefined> = WORK_ORDER_MUTATION_SCOPE;
  const hasTenantWide = actor.roles.some((role) => scopes[role] === "tenant_wide");
  const hasFieldRole = actor.roles.some((role) => scopes[role] === "assigned_only");
  return hasFieldRole && !hasTenantWide;
}

// B-WO-LEITURA — ESCOPO POR OBJETO na LEITURA de OS (OS, lista, vistoria, despacho, aprovação e painel). Mapa PRÓPRIO,
// separado do de mutação. Três valores:
//   tenant_wide   → lê a organização inteira, e ALARGA quem também tem papel de campo (gestão e despacho).
//   assigned_only → o papel de CAMPO: lê só a OS atribuída a si (l.45 execute/update-assigned; l.34 Dashboard scoped).
//   nao_alarga    → lê a organização inteira quando está SOZINHO (a l.45 dá read · material-view · support-view), mas NÃO
//                   alarga quem também tem papel de campo: suporte, estoque, financeiro, visualizador e auditor. Decisões
//                   do dono (18/11, D-DONO-1811-71-MESMA-REGRA e D-DONO-1811-71-VISAO-SO-COM-PERMISSAO): sem a concessão
//                   de um superior, o técnico que acumula um desses vê só as OS e os despachos dele em TODA leitura; o
//                   módulo próprio do outro papel (a Auditoria, `GET /audit-events`) não passa por este mapa e segue como é.
//                   A concessão é o papel `organization_view` ("Visão da organização"), dado por quem tem `users:grant_organization_view`.
// `satisfies Record<Role,…>`: papel novo sem entrada reprova o `npm run check` (o idioma do 07a).
export const WORK_ORDER_READ_SCOPE = {
  super_admin: "tenant_wide",
  platform_admin: "tenant_wide",
  tenant_admin: "tenant_wide",
  manager: "tenant_wide",
  operator: "tenant_wide",
  field_dispatcher: "tenant_wide",
  technician: "assigned_only",
  field_technician: "assigned_only",
  viewer: "nao_alarga",
  finance: "nao_alarga",
  inventory: "nao_alarga",
  auditor: "nao_alarga",
  support: "nao_alarga",
  legacy_consultation: "nao_alarga",
  legacy_management_consultation: "nao_alarga",
  legacy_yard_operator: "nao_alarga",
  legacy_release_operator: "nao_alarga",
  legacy_yard_supervisor: "nao_alarga",
  legacy_unit_manager: "nao_alarga",
  legacy_unit_authority_manager: "nao_alarga",
  legacy_finance: "nao_alarga",
  legacy_complement_void_impound: "nao_alarga",
  legacy_complement_revert_release: "nao_alarga",
  legacy_complement_issue_fiscal_document: "nao_alarga",
  legacy_complement_manage_fiscal_documents: "nao_alarga",
  legacy_complement_read_fiscal_documents: "nao_alarga",
  legacy_complement_manage_financial_titles: "nao_alarga",
  legacy_complement_manage_users: "nao_alarga",
  legacy_complement_notify_presentations: "nao_alarga",
  legacy_complement_transport_authorizations: "nao_alarga",
  legacy_complement_management_reports: "nao_alarga",
  organization_view: "tenant_wide", // B-USERS-CONCESSAO:leitura
} as const satisfies Record<Role, "tenant_wide" | "assigned_only" | "nao_alarga">;

// B-USERS-CONCESSAO-PAINEL (P-WO-LEITURA-DESPACHANTE-VISTORIA) — a leitura tem eixo de MÓDULO só onde a função difere: o
// despachante lê a OS da organização (o console dele, Emenda 3.2 §1.2), mas NÃO a vistoria (sozinho não tem
// `checklist_runs:read`). Somado ao técnico, ele não alarga a vistoria. Todos os outros módulos usam "os".
// O tipo só admite "nao_alarga": uma exceção só pode ESTREITAR; alargar (`"tenant_wide"`) não compila.
export type WorkOrderReadModule = "os" | "vistoria";
const WORK_ORDER_READ_SCOPE_EXCEPTIONS: Readonly<Record<WorkOrderReadModule, Partial<Record<Role, "nao_alarga">>>> = {
  os: {},
  vistoria: { field_dispatcher: "nao_alarga" }, // B-USERS-CONCESSAO:vistoria-excecao
};

/** O escopo de leitura do papel no módulo: a exceção do módulo, se houver, senão o mapa base. Papel fora do mapa → `undefined`. */
function readScopeForRole(role: string, modulo: WorkOrderReadModule): "tenant_wide" | "assigned_only" | "nao_alarga" | undefined {
  const exceptions: Partial<Record<string, "nao_alarga">> = WORK_ORDER_READ_SCOPE_EXCEPTIONS[modulo];
  const base: Record<string, "tenant_wide" | "assigned_only" | "nao_alarga" | undefined> = WORK_ORDER_READ_SCOPE;
  return exceptions[role] ?? base[role];
}

/**
 * B-WO-LEITURA — o ator lê só a OS atribuída a ele? Regra de PRESENÇA, a mesma de `actorMutatesAssignedOnly`:
 * verdadeiro quando o ator tem pelo menos um papel `assigned_only` E nenhum papel `tenant_wide`; `nao_alarga` não conta
 * para nenhum lado (suporte, estoque, financeiro, visualizador e auditor não escopam sozinhos e não alargam o técnico). Resolução por
 * UNIÃO, como `resolvePermissionsForRoles`: um papel `tenant_wide` basta para ler a organização inteira. Papel fora
 * do mapa não conta como `tenant_wide` (fail-closed: `[field_technician, desconhecido]` fica escopado); `roles: []`
 * (chamador interno) não cai no escopo, pelo mesmo motivo do 07a. Sem a exceção do módulo, isto coincide com
 * "todos os papéis são assigned_only".
 */
export function actorReadsAssignedOnly(actor: WorkOrderActorContext, modulo: WorkOrderReadModule = "os"): boolean {
  const roles = actor.roles ?? [];
  const hasFieldRole = roles.some((role) => readScopeForRole(role, modulo) === "assigned_only");
  const hasTenantWide = roles.some((role) => readScopeForRole(role, modulo) === "tenant_wide");
  return hasFieldRole && !hasTenantWide; // B-WO-LEITURA:predicado
}

export type WorkOrderRequestSource = "whatsapp" | "telefone" | "presencial" | "portal_autoridade" | "outro";

export type WorkOrder = {
  readonly id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly title: string;
  readonly description?: string;
  readonly customerName?: string;
  readonly customerDocument?: string;
  readonly customerPhone?: string;
  readonly requestSource?: WorkOrderRequestSource;
  readonly requestSourceDescription?: string;
  readonly requesterPhone?: string;
  readonly serviceAddress?: string;
  readonly serviceCity?: string;
  readonly serviceState?: string;
  readonly serviceZipCode?: string;
  readonly serviceLatitude?: number;
  readonly serviceLongitude?: number;
  // Ω1b-2 — metadados do cache de geocodificação (null enquanto a OS não foi geocodificada).
  readonly serviceGeocodedAt?: Date;
  readonly serviceGeocodeSource?: string;
  // Ω3F-2a — DESTINO (a origem = os campos service_* acima). Espelho simétrico, preenchido quando o
  // tipo do serviço exige destino (ex.: reboque). Aditivo/opcional; retrocompat mantida.
  readonly destinationAddress?: string;
  readonly destinationCity?: string;
  readonly destinationState?: string;
  readonly destinationZipCode?: string;
  readonly destinationLatitude?: number;
  readonly destinationLongitude?: number;
  readonly destinationGeocodedAt?: Date;
  readonly destinationGeocodeSource?: string;
  // Ω3F-2a — campos dinâmicos por tipo (socorro {plate,vehicle,color}; residencial {access_code,object,
  // description}). §2.8: access_code é SENSÍVEL — vive aqui (payload funcional), NUNCA em metadata/log.
  readonly serviceDetails?: Record<string, unknown>;
  // B-LEG-M09-04a — campos do CHAMADO importados na OS originada pela autoridade (aditivos/opcionais).
  readonly occurrenceType?: string;
  readonly removalTowType?: string;
  readonly removalRequestedAt?: Date;
  readonly authorityUnitId?: string;
  // B-REQUISITOS-DE-CRIACAO — o pátio da OS (o gravado ou, nas de antes, o padrão da unidade). `null` = sem pátio; ausente =
  // esta leitura não o resolveu. `yardName` só vem na lista e no detalhe.
  readonly yardId?: string | null;
  readonly yardName?: string | null;
  // F3 — só nas OS de antes, sem pátio gravado (lidas com as relações). `suggestedYard` é o padrão da unidade: só informa.
  readonly yardPending?: true;
  readonly suggestedYard?: { readonly id: string; readonly name: string };
  readonly priority: WorkOrderPriority;
  readonly status: WorkOrderStatus;
  readonly assignedOperatorId?: string;
  readonly assignedUserId?: string;
  readonly checklistId?: string;
  // Ω3-c — snapshot imutável do template de checklist, congelado no despacho. null antes do despacho.
  readonly checklistSnapshot?: Record<string, unknown> | null;
  readonly customerId?: string;
  readonly vehicleId?: string;
  readonly operationalVehicle?: WorkOrderVehicleLink | null;
  readonly teamId?: string;
  readonly serviceCatalogId?: string;
  readonly scheduledFor?: Date;
  // M-7 (J-MAPAS-8 · SLA real do mapa) — prazo-alvo do SLA da OS. undefined enquanto a OS não tem prazo.
  // Livre como scheduledFor (a OS pode nascer já vencida); alimenta a fila/heatmap do Mapa Operacional.
  readonly slaDueAt?: Date;
  readonly startedAt?: Date;
  readonly arrivedAt?: Date;
  readonly completedAt?: Date;
  /** Quem concluiu, gravado junto com `completedAt`; ausente na OS concluída antes da coluna. */
  readonly completedBy?: string;
  readonly cancelledAt?: Date;
  readonly cancellationReason?: string;
  // Ω3F-6 (D-Ω3F-6-CANCEL) — decisão financeira do cancelamento. undefined = OS nunca cancelada por
  // este fluxo (inclui as canceladas pelo endpoint de status legado, anterior ao bloco).
  readonly financialCancellationDecision?: WorkOrderFinancialCancellationDecision;
  // Ω3F-6 (D-Ω3F-6-DUPLICATE) — chave de idempotência do duplicate (unique PARCIAL tenant-scoped no
  // banco). undefined no create normal de OS: só o duplicate carimba. NUNCA vai ao DTO público.
  readonly clientActionId?: string;
  // Ω3F-7a — quilometragem (km): o app PREENCHE (via sync), a base CORRIGE (via PATCH). Merge por-campo
  // (app pode mandar só o inicial e depois só o final). mileageSource = "app" | "base"; mileageCorrectedAt
  // carimba a correção da base. undefined enquanto a OS não tem km. Aditivo/opcional.
  readonly mileageStart?: number;
  readonly mileageEnd?: number;
  readonly mileageSource?: string;
  readonly mileageCorrectedAt?: Date;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * Resolved cadastro summaries attached to the OS detail response (C2). Each is a
 * small, tenant-scoped projection of the linked entity, or null when the FK is
 * absent or no longer resolves. Never carries tenant_id or other internal fields.
 */
export type WorkOrderCustomerLink = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
};

export type WorkOrderVehicleLink = {
  readonly id: string;
  readonly plate: string;
  readonly model: string;
};

export type WorkOrderTeamLink = {
  readonly id: string;
  readonly name: string;
};

export type WorkOrderServiceCatalogLink = {
  readonly id: string;
  readonly name: string;
  readonly basePrice: number | null;
};

export type WorkOrderLinks = {
  readonly customer: WorkOrderCustomerLink | null;
  readonly vehicle: WorkOrderVehicleLink | null;
  readonly team: WorkOrderTeamLink | null;
  readonly serviceCatalog: WorkOrderServiceCatalogLink | null;
};

export type WorkOrderEvent = {
  readonly id: string;
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly eventType: WorkOrderEventType;
  readonly fromStatus?: WorkOrderStatus;
  readonly toStatus?: WorkOrderStatus;
  readonly actorUserId?: string;
  readonly message: string;
  readonly metadata: JsonRecord;
  readonly createdAt: Date;
};

export type WorkOrderAssignment = {
  readonly id: string;
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly operatorId: string;
  readonly userId?: string;
  readonly status: "assigned" | "accepted" | "rejected" | "completed" | "cancelled";
  readonly assignedBy?: string;
  readonly assignedAt: Date;
  readonly acceptedAt?: Date;
  readonly rejectedAt?: Date;
  readonly completedAt?: Date;
  readonly metadata: JsonRecord;
};

export type ListWorkOrdersInput = {
  readonly tenantId: string;
  readonly status?: WorkOrderStatus;
  readonly priority?: WorkOrderPriority;
  readonly assignedOperatorId?: string;
  readonly assignedUserId?: string;
  // B-LEG-M04-07 (07e) — só as OS deste cadastro de cliente; soma-se aos recortes de organização, pátio e atribuição.
  readonly customerId?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly search?: string;
  readonly dispatchSearch?: string;
  readonly limit: number;
  readonly offset: number;
  // B-SAN3-13 (#32) — "só as minhas": o predicado DO GUARD de mutação (ver `matchesAssignedToActor`). Imposto pelo
  // serviço ao ator `actorMutatesAssignedOnly`; oferecido a todos por `scope=assigned`. Os demais filtros RESTRINGEM.
  readonly assignedToActor?: WorkOrderAssignedToActorScope;
  // B-SAN3-13 (E1 do dono, "Só as abertas") — só OS com status FORA de `WORK_ORDER_TERMINAL_STATUSES`.
  readonly openOnly?: boolean;
  // B-SAN3-13 (R2-1 + Emenda E2) — modo de paginação EXPLÍCITO. `paginate: "cursor"` em TODA página da caminhada,
  // inclusive a 1ª: ordem `id desc` (uuid, PK: ordem total e comparação EXATA — o `created_at` é µs no Postgres e ms
  // no JS, e um cursor por ele pulava OS). O modo NUNCA vem da presença de `cursor`: com a 1ª página em
  // `created_at desc` e as seguintes em `id < cursor`, a caminhada pulava OS (F-1, B14-db `FALTARAM=[2]`).
  readonly paginate?: "cursor";
  // `id` da última OS da página anterior (só no modo cursor; ausente na 1ª página) → página `id < cursor`.
  readonly cursorId?: string;
  // B-SEG-OS-PATIO — recorte de quem não vê a empresa inteira: as OS dos pátios da pessoa e as atribuídas a ela. Imposto
  // pelo serviço (`yardReadScopeFor`); nunca vem do pedido.
  readonly yardRead?: WorkOrderYardReadScope;
  // B-SEG-OS-PATIO — só estas OS: a porta do detalhe confere a OS pela própria lista, com o mesmo filtro.
  readonly workOrderIds?: readonly string[];
  // F3 — só as OS sem pátio gravado (`yard=none`); o serviço exige a empresa inteira.
  readonly yardPendingOnly?: boolean;
  // B-LEG-M04-07 07e — `billing_status=not_invoiced`: só as CONCLUÍDAS sem Título de faturamento válido
  // (título cancelado não conta como faturado). O serviço só o aceita de quem tem `work_order_financials:read`
  // (a leitura da tela irmã) e responde junto `billingTotals` (soma e contagem do mesmo recorte).
  readonly billingNotInvoicedOnly?: boolean;
};

export type ListWorkOrdersResult = {
  readonly items: readonly WorkOrder[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  // B-SAN3-13 (E2) — só no modo cursor: `id` do último item quando a página veio cheia (`items.length === limit`);
  // senão `null`. No modo offset é sempre `null`. O cliente o devolve TAL COMO veio (opaco).
  readonly nextCursor: string | null;
  // B-LEG-M04-07 07e — só com `billingNotInvoicedOnly`: soma e contagem do MESMO where da lista inteira
  // (não só da página), calculadas no servidor.
  readonly billingTotals?: WorkOrderBillingTotals;
};

/** B-SAN3-13 — quem é "o ator" para o predicado da lista: o user id e, se existir, o PERFIL de campo dele. */
export type WorkOrderAssignedToActorScope = {
  readonly userId: string;
  readonly operatorProfileId?: string;
};

/** B-SEG-OS-PATIO — o que lê quem não vê a empresa inteira: os pátios gravados para a pessoa e quem ela é como técnico. */
export type WorkOrderYardReadScope = {
  readonly yardIds: readonly string[];
  readonly assignedToActor: WorkOrderAssignedToActorScope;
};

/** B-SEG-OS-PATIO (F2) — o recorte da lista para um ator: um dos dois, ou nenhum (a organização inteira). */
export type WorkOrderListReadScope = Pick<ListWorkOrdersInput, "assignedToActor" | "yardRead">;

/**
 * B-SAN3-13 (#32, plano v3 §3) — a OS é "do ator" na LISTA exatamente quando o guard de mutação
 * (`assertMutationObjectScope`) a deixaria mutar: `assigned_operator_id` = user id do ator OU = o perfil de campo
 * dele. SEM o ramo `assigned_user_id` (CRIT-2: a via mista `{operatorId: P_B, userId: A}` entra no guard de B, não
 * no de A) — "lista = mutáveis", por construção. O Prisma constrói o MESMO predicado a partir de
 * `assignedToActorOperatorIds` (`buildWhere`).
 */
export function matchesAssignedToActor(
  workOrder: { readonly assignedOperatorId?: string },
  scope: WorkOrderAssignedToActorScope,
): boolean {
  return workOrder.assignedOperatorId !== undefined && assignedToActorOperatorIds(scope).includes(workOrder.assignedOperatorId);
}

/** Os valores de `assigned_operator_id` que casam o ator: 1 elemento (sem perfil) ou 2 — nunca `undefined`. */
export function assignedToActorOperatorIds(scope: WorkOrderAssignedToActorScope): readonly string[] {
  return scope.operatorProfileId ? [scope.userId, scope.operatorProfileId] : [scope.userId];
}

export type CreateWorkOrderInput = Omit<
  WorkOrder,
  "id" | "status" | "createdAt" | "updatedAt" | "yardId" | "yardName"
> & {
  // B-REQUISITOS-DE-CRIACAO — obrigatório de propósito: porta nova que esquecer o pátio não compila. `null` só o servidor em
  // memória grava; com banco, o repositório recusa.
  readonly yardId: string | null;
  // B-SAN3-26 (C26-08) — ninguém CRIA uma OS já em "No local": `on_site` só nasce de um veredito de check-in, pelo
  // `changeStatus` (só no tipo; uma suíte semeia `on_site` com `as never`, e o create não tem guarda em execução).
  readonly status?: Exclude<WorkOrderStatus, "on_site">;
  /**
   * CHECKLIST P1 PR-04c-A — o CONJUNTO de vistorias resolvido/declarado na CRIAÇÃO (sticky). Gravado na mesma
   * transação da ordem; `checklist_id`/`checklist_snapshot` passam a ser DERIVADOS da linha primária.
   * `undefined` = caminho legado (nenhuma linha de junção; as colunas do input valem como sempre valeram).
   * `[]` = conjunto deliberadamente vazio (ordem sem vistoria — estado legítimo).
   */
  readonly checklists?: readonly WorkOrderChecklistLinkInput[];
};

// Ω5P PR-18b — entrada do método SYSTEM-only que ORIGINA a OS de remoção a partir da solicitação da autoridade
// credenciada (authority-portal). NÃO passa pelo create REST (nenhuma validação de cliente/veículo/tarifa se
// aplica): a OS nasce 'open', vinculada ao catálogo de remoção, veículo NÃO identificado (só a placa), ator
// SISTEMA (created_by NULL). A custódia NÃO abre aqui — só quando o operador de campo CONCLUI a OS (o sweep
// dispara). White-label: o título carrega a placa, NUNCA o nome do órgão. Ver originateSystemRemovalWorkOrder.
export type SystemRemovalWorkOrderInput = {
  readonly tenantId: string;
  readonly plate: string; // normalizada (maiúsculas/alfanumérica) — a mesma chave anti-spam da solicitação
  readonly serviceCatalogId: string; // catálogo de remoção resolvido server-side (D-Ω5P-AUTH-06); nunca do corpo
  // B-LEG-M09-04a — campos do contrato E-204 copiados para a OS na mesma transação (server-side).
  readonly serviceAddress?: string;
  readonly serviceCity?: string;
  readonly serviceState?: string;
  readonly serviceLatitude?: number;
  readonly serviceLongitude?: number;
  readonly occurrenceType?: string;
  readonly removalTowType?: string;
  readonly removalRequestedAt?: Date;
  readonly authorityUnitId?: string | null;
  readonly yardId: string | null;
  readonly vehicleDetail?: { readonly kind?: string; readonly make?: string; readonly model?: string; readonly note?: string };
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly vehicleQuantity?: number;
};

export type UpdateWorkOrderInput = Partial<
  Pick<
    WorkOrder,
    | "title"
    | "description"
    | "customerName"
    | "customerDocument"
    | "customerPhone"
    | "serviceAddress"
    | "serviceCity"
    | "serviceState"
    | "serviceZipCode"
    | "serviceLatitude"
    | "serviceLongitude"
    | "destinationAddress"
    | "destinationCity"
    | "destinationState"
    | "destinationZipCode"
    | "destinationLatitude"
    | "destinationLongitude"
    | "serviceDetails"
    | "priority"
    | "checklistId"
    | "scheduledFor"
    // M-7 (J-MAPAS-8) — prazo de SLA editável pela trilha de update padrão (espelho de scheduledFor).
    | "slaDueAt"
    // Ω3F-7a — km persistida pela mesma trilha de update (só os campos fornecidos; compactRecord/
    // definedFields descartam undefined). setMileage é o ÚNICO caminho que preenche estes campos.
    | "mileageStart"
    | "mileageEnd"
    | "mileageSource"
    | "mileageCorrectedAt"
    | "updatedBy"
  >
> & {
  readonly tenantId: string;
  readonly workOrderId: string;
};

type ChangeWorkOrderStatusCommon = {
  /** P01: written with the status, including the recovered acceptance of an old dispatch. */
  readonly statusEvent?: Omit<WorkOrderEvent, "id" | "createdAt">;
  readonly recoverDispatchAcceptance?: boolean;
  /** Acceptance must match the technician validated by the dispatch, as well as the status. */
  readonly expectedAssignedUserId?: string;
  readonly expectedAssignedOperatorId?: string;
  readonly tenantId: string;
  readonly workOrderId: string;
  // B-SAN3-23 (P-23.4, Q1 = A) — CAS: a situação que o serviço VALIDOU. O repositório só grava se a OS ainda estiver
  // nela; senão devolve `undefined` e o serviço relê (409/404). OBRIGATÓRIO de propósito (C23R2-06): no Prisma,
  // `undefined` no `where` descarta o predicado, e um chamador que esquecesse o campo gravaria sem CAS em silêncio.
  // O `status` mora na união abaixo (B-SAN3-26): `on_site` exige o veredito (Emenda 3 da junção, item 3).
  readonly expectedStatus: WorkOrderStatus;
  readonly message: string;
  readonly cancellationReason?: string;
  // Ω3F-6 — só o `cancel` (D-Ω3F-6-CANCEL) preenche. O endpoint de status legado segue sem decisão
  // (undefined → coluna intocada), então cancelar por lá NÃO forja uma decisão financeira.
  readonly financialCancellationDecision?: WorkOrderFinancialCancellationDecision;
  readonly actorUserId?: string;
  // B-APROVACOES-DURAVEIS (item 67) — o pedido de validação da CONCLUSÃO, gravado pelo repositório na mesma unidade do
  // status (no banco, a mesma transação; em memória, o mesmo tique). Aceito só com `status: "completed"`: os dois
  // repositórios recusam o campo com qualquer outro destino.
  readonly approvalRequest?: {
    readonly requestedByUserId: string;
    readonly pendingReason: string;
  };
};

// B-SAN3-26 (C26-08, P-CHECKIN-1) — escrever `on_site` no repositório EXIGE um veredito de check-in, e o veredito tem
// marca: só `verifyCheckin` (work-order.checkin.ts) o cria. Os dois repositórios ainda recusam em execução o veredito
// que não saiu de lá (`assertCheckinVerdictForStatus`). O guard de tipo é work-order.checkin.typecheck.ts.
export type ChangeWorkOrderStatusInput =
  | (ChangeWorkOrderStatusCommon & {
      readonly status: Exclude<WorkOrderStatus, "on_site">;
      readonly checkin?: undefined;
      readonly checkinEvent?: undefined;
    })
  | (ChangeWorkOrderStatusCommon & {
      readonly status: "on_site";
      readonly checkin: CheckinVerdict;
      readonly checkinEvent?: Omit<WorkOrderEvent, "id" | "createdAt">;
    });

// B-SAN3-26 — por onde o pedido de status chegou. Só a rota HTTP de status (`work-order.controller.ts`) passa
// `http_status_route`, a única porta em que a base marca "No local" sem os dígitos. Sem o parâmetro vale `internal`,
// que é estrita.
export type CheckinEntry = "http_status_route" | "mobile_sync" | "internal";

// B-SAN3-23 (P-23.1) — o cancelamento como UNIDADE no repositório: trava exclusiva da OS → a regra de transição do
// serviço sobre a situação lida sob a trava → no `zero`, "há item ativo faturado?" e o zerar → a situação → o evento.
// Tudo commita junto, ou nada. O serviço continua dono da regra (D-1): passa a transição e os dados do evento.
export type CancelWorkOrderWithFinancialDecisionInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly decision: WorkOrderFinancialCancellationDecision;
  readonly cancellationReason: string;
  readonly actorUserId: string;
  readonly assertCancellable: (fromStatus: WorkOrderStatus) => void;
  readonly event: { readonly message: string; readonly metadata: JsonRecord };
  // D-2 — SÓ o dublê de memória usa: o financeiro da OS em memória, pelo import dinâmico do serviço. O repositório
  // Prisma confere e zera os itens na própria transação, sob a trava, e nunca chama esta porta.
  readonly memoryFinancials: {
    readonly hasActiveInvoiced: () => Promise<boolean>;
    readonly zeroActive: () => Promise<number>;
  };
};

// `fromStatus` é a situação lida SOB A TRAVA: é ela que vai para o evento e para o `publishDomainEvent`.
export type CancelWorkOrderWithFinancialDecisionResult = {
  readonly workOrder: WorkOrder;
  readonly fromStatus: WorkOrderStatus;
};

// B-LEG-M10-03 (G-1/R4.4) — o recibo durável da pré-entrada. Chave composta por tenant + usuário + ação do
// cliente: a mesma `client_action_id` reenviada pelo mesmo usuário é idempotente; por OUTRO usuário ou tenant
// é outra ação. O `payload_hash` é a impressão digital canônica do payload normalizado.
export type TowIntakeReceipt = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly payloadHash: string;
};

// B-LEG-M10-03 (G-1/R4.4) — a conclusão com pré-entrada como UNIDADE no repositório (status + serviceDetails +
// evento num só commit). O repositório trava a OS (`FOR UPDATE`), relê o recibo/a situação e aplica tudo ou nada.
export type RunTowIntakeCompletionUnitInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly actorUserId: string;
  readonly clientActionId: string;
  readonly payloadHash: string;
  readonly parsed: TowIntakePayload;
  readonly assertCompletable: (fromStatus: WorkOrderStatus) => void;
  readonly event: { readonly message: string; readonly metadata: JsonRecord };
  // B-LEG-M10-03 (G-1/R4.4) — o pedido de validação da conclusão nasce DENTRO da unidade (status + serviceDetails +
  // evento + aprovação + recibo num commit só): a falha dele reverte a conclusão inteira (prova DB04).
  readonly approvalRequest: { readonly requestedByUserId: string; readonly pendingReason: string };
};

// `fromStatus` é a situação lida SOB A TRAVA, como no cancelamento (§4.4). O replay sob a trava devolve
// `outcome: "already_applied"` com a OS como ficou no commit original (sem reescrever nada).
export type RunTowIntakeCompletionUnitResult =
  | { readonly outcome: "completed"; readonly workOrder: WorkOrder; readonly fromStatus: WorkOrderStatus }
  | { readonly outcome: "already_applied"; readonly workOrder: WorkOrder; readonly fromStatus: WorkOrderStatus };

// Ω1b-2 — grava a coordenada geocodificada + metadados do cache na OS (tenant-scoped).
export type UpdateWorkOrderGeocodeInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly source: string;
  readonly geocodedAt: Date;
  readonly actorUserId?: string;
};

// Ω3F-8b (J-MAPAS-5) — read MINIMIZADO dos pontos de partida do mapa da OS. LGPD: só o técnico
// ATRIBUÍDO (nunca a frota); §2.8: nunca tenant_id/place_id/segredo; coordenada NUNCA vai a log.
export type WorkOrderMapPoint = {
  readonly latitude: number;
  readonly longitude: number;
  readonly address?: string;
};

// Base = POI de categoria "base" (Ω2-d; zero migration — não somamos lat/lng ao Branch).
export type WorkOrderMapBase = {
  readonly id: string;
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
};

// Posição REAL = última FieldOperatorLocation do técnico atribuído, com carimbo de idade (staleness).
export type WorkOrderMapTechnicianPoint = {
  readonly latitude: number;
  readonly longitude: number;
  readonly capturedAt: Date;
};

export type WorkOrderMapStartPoints = {
  readonly origin: WorkOrderMapPoint | null;
  readonly destination: WorkOrderMapPoint | null;
  readonly technician: WorkOrderMapTechnicianPoint | null;
  readonly bases: readonly WorkOrderMapBase[];
};

// Ω3-c — congela (ou limpa) o snapshot de checklist na OS. tenant-scoped (OS de outro tenant → undefined).
export type FreezeChecklistSnapshotInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly checklistSnapshot: Record<string, unknown> | null;
  readonly actorUserId?: string;
};

export type AssignWorkOrderInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly operatorId: string;
  readonly userId?: string;
  // D1 — optional viatura/equipe selection. When present the OS vehicle_id/team_id
  // FKs (added in B1) are set; when absent they are left untouched.
  readonly vehicleId?: string;
  readonly teamId?: string;
  readonly message: string;
  readonly assignedBy?: string;
  // B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — o evento `work_order_assigned` é gravado DENTRO da mesma transação da OS e
  // da linha de atribuição (ver `WorkOrderAssignmentEventInput`).
  readonly event: WorkOrderAssignmentEventInput;
};

// B-O6R-07c-b1 ciclo 2 (P-ATOMICA) — os campos do evento `work_order_assigned` que o serviço conhece antes da escrita.
// O repositório completa o resto dentro da transação: `toStatus` = o status gravado na OS, e `metadata.assignmentId` =
// o id da linha de `work_order_assignments` recém-criada. OS, linha e evento nascem juntos ou não nascem.
export type WorkOrderAssignmentEventInput = {
  readonly fromStatus: WorkOrderStatus;
  readonly actorUserId: string;
  readonly message: string;
  readonly metadata: JsonRecord;
};

// O que `assign` e `assignFromDispatch` devolvem: a OS, a linha de atribuição e o evento, todos da MESMA transação.
export type WorkOrderAssignmentWriteResult = {
  readonly workOrder: WorkOrder;
  readonly assignment: WorkOrderAssignment;
  readonly event: WorkOrderEvent;
};

// B-O6R-07c-b1 ciclo 2 (P-TRAVA) — "atendimento iniciado" pela máquina da OS: "No local" (`on_site`) e o que vem
// depois (`in_progress`, `paused`). O outro lado do predicado é o despacho ATIVO desta OS em `arrived`/`in_service`,
// que o `WorkOrderService` pergunta ao despacho por `hasActiveDispatchAtSite` (resolver injetado).
export const WORK_ORDER_SERVICE_STARTED: ReadonlySet<WorkOrderStatus> = new Set<WorkOrderStatus>([
  "on_site",
  "in_progress",
  "paused",
]);

// B-O6R-07c-b1 ciclo 2 (P-TRAVA) — a pergunta que só o despacho sabe responder: existe despacho ATIVO desta OS em
// "No local" (`arrived`) ou depois (`in_service`)? Falha de leitura PROPAGA (nunca vira "não há").
export type ActiveDispatchAtSiteResolver = (tenantId: string, workOrderId: string) => Promise<boolean>;

// B-O6R-07c-b1 (Ω6R-SEC-002, `D1-07c` = (c)) — atribuição originada pelo despacho (`FieldDispatchService`:
// `create`, `draft → assigned`, `reassign`, e a devolução ao despacho ativo restante quando um é cancelado ou
// falha). Grava `assigned_operator_id` (perfil, ou o user id sem perfil) e `assigned_user_id`, e cria uma linha
// em `work_order_assignments` com `metadata {source, dispatchId}`. OS em `open` vai a `assigned`; em outro
// status não terminal, o status fica.
export type AssignWorkOrderFromDispatchInput = {
  readonly tenantId: string;
  readonly workOrderId: string;
  readonly operatorId: string;
  readonly userId: string;
  readonly assignedBy: string;
  readonly dispatchId: string;
  readonly source: "field_dispatch" | "field_dispatch_reassign";
  readonly message: string;
  readonly event: WorkOrderAssignmentEventInput;
};

export class WorkOrderError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly wasPreviouslyAssigned = false,
  ) {
    super(message);
    this.name = "WorkOrderError";
  }
}

// P-Ω3F6-STATUS-BYPASS → B-SAN3-23 — `zero` com item JÁ FATURADO (lastro de Título, D-Ω4-C1) é contraditório: 422 e o
// gestor usa `keep`. Agora decidido DENTRO da unidade do cancelamento, sob a trava da OS (R-01).
export function hasInvoicedItemsError(): WorkOrderError {
  return new WorkOrderError(
    422,
    "WORK_ORDER_UNPROCESSABLE",
    "has_invoiced_items",
    "Cannot zero the financials of a work order with invoiced items; the receivable title already exists. Use keep.",
  );
}

// B-SAN3-23 (R-08) — o cancelamento espera a trava exclusiva da OS; espera acima do prazo da transação, impasse ou
// conflito de serialização: a transação já desfez (nada persistiu) e repetir é seguro. 503, a forma da casa.
export function cancelTransientConflictError(): WorkOrderError {
  return new WorkOrderError(
    503,
    "WORK_ORDER_UNAVAILABLE",
    "work_order_cancel_transient_conflict",
    "Cancelling hit a transient database conflict and nothing was saved. Retry the operation.",
  );
}

// B-O6R-07c-b1 (D2-07c (d)) — a recusa de escopo por objeto do 07a, com a marca "o ator JÁ FOI técnico desta OS"
// (linha em `work_order_assignments`). A recusa HTTP é a mesma 403; a marca só muda o balde nos lotes do app.
export function workOrderNotAssignedError(wasPreviouslyAssigned = false): WorkOrderError {
  return new WorkOrderError(
    403,
    "WORK_ORDER_NOT_ASSIGNED",
    "not_assigned_to_actor",
    "Field actors can only change work orders assigned to them.",
    wasPreviouslyAssigned,
  );
}

// B-WO-LEITURA — o 404 da OS, num lugar só: o `get` (id inexistente) e a porta de leitura (`getForRead`, OS que não é
// do papel de campo) lançam ESTE erro, e o texto do alheio não tem como divergir do inexistente.
export function workOrderNotFoundError(): WorkOrderError {
  return new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
}

// B-LEG-M10-03 (G-1/R4.4) — a `client_action_id` já foi aplicada com OUTRO payload (hash canônico difere). 409:
// o sync traduz para `conflict`, sem escrita. Repetir a MESMA ação seria `already_applied`, nunca isto.
export function towIntakePayloadMismatch(): WorkOrderError {
  return new WorkOrderError(
    409,
    "MOBILE_SYNC_CONFLICT",
    "tow_intake_payload_mismatch",
    "client_action_id was already applied with a different tow intake payload.",
  );
}

// O tipo de conflito que os lotes do app devolvem ao ex-técnico (`conflicts[]`), e quem decide o que fazer com o
// trabalho: um superior (`D2-07c`). A fila durável e a decisão são do `B-O6R-07c-b2`; até lá, a ação fica em
// conflito no aparelho, sem se perder.
export const ASSIGNMENT_CHANGED_CONFLICT_TYPE = "assignment_changed_pending_review";
export const ASSIGNMENT_CHANGED_NEXT_ACTION = "await_supervisor_review";

// A recusa é a de escopo por objeto E o ator já foi técnico da OS? Lido pelos lotes (OS, vistoria, evidência)
// e pelo upload de evidência. Estrutural de propósito: o checklist relança a recusa como `ChecklistError`.
export function isPreviouslyAssignedRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { readonly reason?: unknown; readonly wasPreviouslyAssigned?: unknown };
  return candidate.reason === "not_assigned_to_actor" && candidate.wasPreviouslyAssigned === true;
}
