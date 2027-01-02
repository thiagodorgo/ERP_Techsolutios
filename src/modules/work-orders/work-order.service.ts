import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { readFieldPhotoOrigins, selectStoredAuthorityRemovalPhotos } from "../authority/authority-removal-photo-read.js";
import { publishDomainEvent } from "../../infra/events/domain-event.publisher.js";
import {
  resolveActorAccessScope,
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultCustomerService } from "../customers/customer.service.js";
import { createDefaultFieldLocationService } from "../field-location/field-location.service.js";
import { createDefaultMaintenanceOrderService } from "../maintenance-orders/maintenance-order.service.js";
import { createDefaultPoiService } from "../pois/poi.service.js";
import { createDefaultServiceCatalogService } from "../service-catalog/service-catalog.service.js";
import { createApplicableTariffResolver } from "../service-quotes/service-quote.service.js";
import { createDefaultTeamService } from "../teams/team.service.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import {
  duplicateWorkOrderError,
  InMemoryWorkOrderRepository,
  type FieldRequestUnit,
  type WorkOrderRepository,
} from "./work-order.repository.js";
import { buildGeocodeQueryString, GeocoderUnavailableError, type Geocoder } from "./geocoding/geocoder.js";
import { NoopGeocoder } from "./geocoding/noop-geocoder.js";
import { getMemoryApprovalRepository } from "./approval.repository.js";
import { createDefaultGeocoder } from "./geocoding/geocoder.factory.js";
import {
  assertCheckinReferenceUnchanged,
  checkinTimelineMessage,
  describeCheckinMode,
  isCheckinOfficeOnly,
  resolveCheckinReference,
  requireCheckinVerdict,
  verifyCheckin,
  withoutReservedOfficeMark,
  type CheckinListDescription,
  type CheckinVerdict,
} from "./work-order.checkin.js";
import {
  WORK_ORDER_YARD_REASON_MAX,
  yardChangeClosedError,
  yardChangeFieldForbiddenError,
  yardChangeReasonError,
  yardExpectedRequiredError,
  yardFilterForbiddenError,
  type ChangeWorkOrderYardResult,
} from "./work-order-yard-change.js";
import type { AuditRequestContext } from "../core-saas/audit/audit-request-context.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { canReadUserTarget, isSamePerson, canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { fieldServiceKindOf, type FieldServiceKind } from "./work-order.field-kind.js";
import { canonicalTowIntakeHash, parseTowIntakeV1, TOW_INTAKE_VERSION, type TowIntakePayload } from "./work-order.tow-intake.js";
import type {
  ActiveDispatchAtSiteResolver,
  AssignWorkOrderFromDispatchInput,
  AssignWorkOrderInput,
  CancelWorkOrderWithFinancialDecisionResult,
  CheckinEntry,
  FieldRequestKind,
  ListWorkOrdersInput,
  ListWorkOrdersResult,
  UpdateWorkOrderInput,
  WorkOrderAssignedToActorScope,
  WorkOrder,
  WorkOrderBillingStatus,
  WorkOrderRequestSource,
  WorkOrderActorContext,
  WorkOrderCustomerLink,
  WorkOrderEvent,
  WorkOrderEventType,
  WorkOrderLinks,
  WorkOrderMapBase,
  WorkOrderMapStartPoints,
  WorkOrderReadModule,
  WorkOrderServiceCatalogLink,
  WorkOrderStatus,
  WorkOrderTeamLink,
  WorkOrderVehicleLink,
  WorkOrderListReadScope,
  WorkOrderYardReadScope,
} from "./work-order.types.js";
import {
  actorMutatesAssignedOnly,
  actorReadsAssignedOnly,
  cancelTransientConflictError,
  matchesAssignedToActor,
  WORK_ORDER_SERVICE_STARTED,
  WorkOrderError,
  towIntakePayloadMismatch,
  workOrderNotAssignedError,
  workOrderNotFoundError,
} from "./work-order.types.js";
// B-LEG-M04-07 07e — o portão e o predicado do faturamento vivem numa fonte só (work-order-billing.ts).
import { actorMayReadWorkOrderBilling, listInvoicedWorkOrderIds } from "./work-order-billing.js";
import {
  assertNonEmptyString,
  assertStatusTransition,
  optionalString,
  parseChecklistAdjustment,
  parseChecklistSetSelection,
  isWorkOrderUuid,
  parseCursorId,
  parseFinancialCancellationDecision,
  parsePaginate,
  parseLimit,
  parseListScope,
  parseOffset,
  parseOptionalClientActionId,
  parseOptionalCoordinate,
  parseOptionalDate,
  parseOptionalMileage,
  parseOptionalSearch,
  parseOpenOnly,
  parseOptionalUuid,
  parseRequiredUuid,
  parseServiceDetails,
  validateWorkOrderVehicleDetails,
  parseWorkOrderPriority,
  parseWorkOrderStatus,
  WORK_ORDER_STATUS_TRANSITIONS,
  WORK_ORDER_TERMINAL_STATUSES,
  type ChecklistAdjustmentRemoval,
  type ChecklistSelectionItem,
  type ChecklistSetSelection,
} from "./work-order.validators.js";
import {
  effectiveChecklistSet,
  isChecklistSetFrozen,
  liveChecklistLinks,
  syntheticChecklistSet,
  workOrderChecklistAlreadyDispatchedError,
  workOrderChecklistCollectionAfterDispatchError,
  workOrderChecklistCustomerScopedConfirmationError,
  workOrderChecklistDuplicateError,
  workOrderChecklistLinkNotFoundError,
  workOrderChecklistNotPublishedError,
  workOrderChecklistSetRequiresEndpointError,
  workOrderChecklistTerminalError,
  type FreezeChecklistLinkSnapshotsInput,
  type WorkOrderChecklistLink,
  type WorkOrderChecklistLinkInput,
  type WorkOrderChecklistRole,
} from "./work-order-checklists.types.js";
import type { ChecklistApplicabilityMatch } from "../checklists/applicability/checklist-applicability.resolution.js";
import type { MemoryWorkOrderScope, WorkOrderAssignRepository, WorkOrderWriteRepository } from "./work-order-scope.js";
import {
  buildCreateReceiptKey,
  buildCreateReceiptRef,
  isSameCreateContent,
  parseCreateReceiptRef,
  WorkOrderCreateAlreadyClaimedError,
  workOrderCreateBusyError,
  yardNotAvailableError,
  yardRequiredError,
  type FieldCreateOutcome,
} from "./work-order-create-unit.js";

type RawRecord = Record<string, unknown>;

function vehicleManagedByDispatch() {
  return new WorkOrderError(409, "WORK_ORDER_VEHICLE_MANAGED", "vehicle_managed_by_dispatch", "Troque o carro no chamado.");
}

function parseRequestContact(body: RawRecord) {
  const raw = body.requestSource;
  if (raw === undefined || raw === null || raw === "") return {};
  const sources: readonly string[] = ["whatsapp", "telefone", "presencial", "portal_autoridade", "outro"];
  if (typeof raw !== "string" || !sources.includes(raw)) {
    throw new WorkOrderError(400, "WORK_ORDER_INVALID", "invalid_request_source", "Origem do chamado inválida.");
  }
  const requestSource = raw as WorkOrderRequestSource;
  const requesterPhone = optionalString(body.requesterPhone);
  const requestSourceDescription = optionalString(body.requestSourceDescription);
  if ((requestSource === "whatsapp" || requestSource === "telefone") && !requesterPhone) {
    throw new WorkOrderError(400, "WORK_ORDER_INVALID", "requester_phone_required", "Telefone de quem pediu é obrigatório.");
  }
  if (requestSource === "outro" && !requestSourceDescription) {
    throw new WorkOrderError(400, "WORK_ORDER_INVALID", "request_source_description_required", "Descrição da origem é obrigatória.");
  }
  return { requestSource, requesterPhone, requestSourceDescription };
}

/**
 * Point-in-time customer data copied onto a work order at create time.
 * Kept even if the source customer is later renamed (snapshot semantics).
 */
export type WorkOrderCustomerSnapshot = {
  readonly name: string;
  readonly document: string | null;
  readonly phone: string | null;
};

/**
 * Tenant-scoped lookups used to validate the optional cadastro references
 * (customer/vehicle/team/service catalog) and to derive the customer snapshot.
 * Each resolver receives the acting tenant context, so a cross-tenant id
 * resolves to "not found" and is rejected as an invalid reference.
 */
export type WorkOrderReferenceResolvers = {
  readonly vehicleOfWorkOrders?: (tenantId: string, ids: readonly string[]) => Promise<ReadonlyMap<string, { vehicleId: string | null; managed: boolean }>>;
  readonly resolveCustomer?: (actor: WorkOrderActorContext, id: string) => Promise<WorkOrderCustomerSnapshot | null>;
  readonly resolveVehicle?: (actor: WorkOrderActorContext, id: string) => Promise<boolean>;
  readonly resolveTeam?: (actor: WorkOrderActorContext, id: string) => Promise<boolean>;
  readonly resolveServiceCatalog?: (actor: WorkOrderActorContext, id: string) => Promise<boolean>;
  // Ω3F-2a — tipo do catálogo persistido: dirige o 422 destination_required. Tenant-scoped; null quando
  // o id não resolve (inexistente/cross-tenant). Separado do resolveServiceCatalog (existência) porque
  // precisa do serviceType/requiresDestination, não só de um booleano.
  readonly resolveServiceCatalogTypeInfo?: (
    actor: WorkOrderActorContext,
    id: string,
  ) => Promise<ServiceCatalogTypeInfo>;
  // Ω3F-3b (#4, spec §1.2) — existe tarifa vigente na tabela do cliente para o serviço? Reusa o
  // resolveApplicableTariff (anti-refaturamento), projetado para booleano (existência) para manter o
  // módulo work-orders desacoplado do tipo Tarifa. Tenant-scoped; false quando não há tarifa aplicável.
  readonly resolveApplicableTariffForOrder?: (
    actor: WorkOrderActorContext,
    serviceCatalogId: string,
    customerId: string,
  ) => Promise<boolean>;
  // F2 R2.3 — read-only availability seam. True when the vehicle has an ACTIVE
  // maintenance order in `em_execucao`; such a vehicle cannot be bound to a NEW
  // work order (409 vehicle_in_maintenance). Additive; field-dispatch untouched.
  readonly hasActiveMaintenance?: (actor: WorkOrderActorContext, id: string) => Promise<boolean>;
  // C2 — detail-only summaries for the linked cadastros. Each returns a small,
  // tenant-scoped projection or null (missing/cross-tenant/unresolvable id).
  readonly resolveCustomerSummary?: (actor: WorkOrderActorContext, id: string) => Promise<WorkOrderCustomerLink | null>;
  readonly resolveVehicleSummary?: (actor: WorkOrderActorContext, id: string) => Promise<WorkOrderVehicleLink | null>;
  readonly resolveTeamSummary?: (actor: WorkOrderActorContext, id: string) => Promise<WorkOrderTeamLink | null>;
  readonly resolveServiceCatalogSummary?: (
    actor: WorkOrderActorContext,
    id: string,
  ) => Promise<WorkOrderServiceCatalogLink | null>;
  // Ω3F-8b (J-MAPAS-5) — última posição do técnico ATRIBUÍDO (LGPD: minimização — só ele, nunca a
  // frota). null quando não há posição válida / resolver ausente. Coordenada NUNCA vai a log.
  readonly resolveAssignedOperatorLocation?: (
    actor: WorkOrderActorContext,
    operatorUserId: string,
  ) => Promise<{ readonly latitude: number; readonly longitude: number; readonly capturedAt: Date } | null>;
  // Ω3F-8b — bases disponíveis = POIs de categoria "base" (Ω2-d; zero migration). Tenant-scoped.
  readonly listMapBases?: (actor: WorkOrderActorContext) => Promise<readonly WorkOrderMapBase[]>;
  // CHECKLIST P1 PR-04c-A — o porto da APLICABILIDADE. Dada a ordem que está nascendo (serviço, tipo e
  // cliente), quais modelos de vistoria se aplicam? Roda UMA vez, na criação, e o resultado é congelado
  // (sticky). AUSENTE nesta fatia por desenho: entre o 04c-A e o 04c-B não existe chave de permissão nem rota
  // que crie uma regra, então o conjunto resolvido é vazio POR CONSTRUÇÃO — não por promessa de que ninguém
  // usaria a API. O 04c-B liga este porto na raiz de composição.
  readonly resolveApplicableChecklists?: (
    actor: WorkOrderActorContext,
    context: { readonly serviceCatalogId?: string; readonly serviceType?: string; readonly customerId?: string },
  ) => Promise<readonly ChecklistApplicabilityMatch[]>;
  // CHECKLIST P1 PR-04c-A — devolve os ids que NÃO são modelo publicado desta organização (lista vazia = todos
  // publicados). Nunca se manda a campo um formulário que a organização não publicou — a mesma disciplina do
  // freeze do despacho, agora na porta de entrada.
  readonly assertChecklistsPublished?: (
    actor: WorkOrderActorContext,
    checklistIds: readonly string[],
  ) => Promise<readonly string[]>;
  // CHECKLIST P1 PR-04c-A (§10.2.5) — esta vistoria já foi ENVIADA ao técnico (run provisionada no despacho)?
  // Se já foi, a linha não é retirada: a vistoria pode estar sendo respondida em campo, às vezes offline, e é
  // prova. Consulta as DUAS chaves de idempotência (a com fase e a legada) — ver a raiz de composição.
  readonly hasProvisionedChecklistRun?: (
    actor: WorkOrderActorContext,
    input: { readonly workOrderId: string; readonly checklistId: string; readonly role: WorkOrderChecklistRole },
  ) => Promise<boolean>;
  // B-GUI-02 (Emenda 2.2, achado C1-01 da J-596) — esta OS já foi ENVIADA (existe despacho dela que não foi cancelado)? É a
  // irmã da referência acima, mas pela OS, não pela linha: numa OS enviada SEM vistoria nada foi congelado, e só o despacho
  // sabe que ela foi a campo. A guarda `collection_after_dispatch` a usa. Verdadeiro em erro (fail-closed, ver a raiz).
  readonly hasDispatchForWorkOrder?: (actor: WorkOrderActorContext, input: { readonly workOrderId: string }) => Promise<boolean>;
  // CHECKLIST P1 PR-04c-A (§10.2.9) — a regra que produziu esta linha nomeia um CLIENTE? Só o booleano
  // atravessa a fronteira: o id do cliente NUNCA entra em auditoria/metadata (§2.8).
  readonly isApplicabilityRuleCustomerScoped?: (
    actor: WorkOrderActorContext,
    ruleId: string,
  ) => Promise<boolean>;
  // CHECKLIST P1 PR-04c-A — rótulo do modelo, para a linha da timeline que o guincheiro lê ("Vistoria X
  // retirada..."). `null` quando não resolve; a mensagem então omite o rótulo em vez de inventá-lo (D-007).
  readonly resolveChecklistLabel?: (actor: WorkOrderActorContext, checklistId: string) => Promise<string | null>;
  // B-O6R-07a (Ω6R-SEC-002, §3.3) — o PERFIL DE CAMPO do próprio ator, para o escopo por objeto.
  // `work_orders.assigned_operator_id` guarda o id do OperatorProfile; OperatorProfile é 1:1 com
  // (tenant_id, user_id), então o mapeamento ator→perfil existe e é uma leitura só. Devolve undefined
  // quando o usuário não tem perfil profissional — e, para um ator de campo, "sem perfil" significa
  // "nenhuma ordem é dele", que é a recusa correta.
  readonly resolveActorOperatorProfileId?: (actor: WorkOrderActorContext) => Promise<string | undefined>;
  // B-SAN3-13 (#32, CRIT-3) — o MESMO mapeamento ator→perfil, mas ESTRITO: sem `catch`. Consumidor: a LISTA. Lá,
  // `undefined` por erro engolido virava 200 com MENOS OS, e o app trata pull completo como autoridade para APAGAR do
  // aparelho o que não veio. Aqui erro PROPAGA e a lista responde 503 (`WORK_ORDER_SCOPE_UNAVAILABLE`); `undefined`
  // só significa "o ator não tem perfil". O guard de mutação segue na referência acima, intocado.
  readonly resolveActorOperatorProfileIdStrict?: (actor: WorkOrderActorContext) => Promise<string | undefined>;
  // B-SEG-OS-PATIO — o alcance gravado do ator (empresa inteira, filiais, pátios), lido no banco. SEM `catch`: erro propaga
  // e a leitura responde 503. Montada só na raiz com banco; ausente com banco também é 503, nunca "vê tudo". `recorded` diz
  // se há linha de acesso gravada: a filial antiga do cadastro da pessoa entra no alcance, mas não é acesso gravado.
  readonly resolveActorReach?: (actor: {
    readonly tenantId: string;
    readonly userId: string;
  }) => Promise<{ readonly scope: EffectiveUserAccessScope; readonly recorded: boolean }>;
  // B-REQUISITOS-DE-CRIACAO — em que pátios a pessoa pode abrir OS: a conta ÚNICA do alcance efetivo (a da trava por área, com
  // o perfil do banco, nunca o do token) e os pátios ATIVOS, por nome (`undefined` = todos os da organização). Sem `catch`:
  // erro propaga e a criação responde 503. Montadas só na raiz com banco.
  readonly resolveCreationReach?: (actor: { readonly tenantId: string; readonly userId: string }) => Promise<EffectiveUserAccessScope>;
  readonly listActiveYards?: (tenantId: string, yardIds: readonly string[] | undefined) => Promise<readonly WorkOrderYardOption[]>;
  // B-O6R-07c-b1 ciclo 2 (P-TRAVA) — existe despacho ATIVO desta OS em "No local" (`arrived`/`in_service`)? É a
  // metade do predicado "atendimento iniciado" que só o despacho sabe. AUSENTE = a trava RECUSA toda troca de técnico
  // (fail-closed por composição incompleta, como `assertMutationObjectScope`). Sem `catch`: erro de leitura propaga.
  readonly hasActiveDispatchAtSite?: ActiveDispatchAtSiteResolver;
  readonly vehicleArrivalHistory?: (tenantId: string, workOrder: Pick<WorkOrder, "id" | "vehicleId">) => Promise<{ started: boolean; vehicleId: string | null }>;
  // B-SAN3-14 (R-A4; Pergunta 1 = (a), `D-DONO-TODAS-RECOMENDACOES-1111`) — as vistorias da OS, só fase e situação,
  // para a trava da conclusão. Sem `catch` na raiz: a falha de leitura propaga e a trava RECUSA (fail-closed). AUSENTE
  // (composição parcial de teste) = sem trava, como as demais referências opcionais; a raiz de produção sempre a monta.
  readonly listChecklistRunPhases?: (
    actor: WorkOrderActorContext,
    workOrderId: string,
  ) => Promise<readonly { readonly role: string | null; readonly status: string }[]>;
};

export type WorkOrderYardOption = { readonly id: string; readonly name: string };

// B-SAN3-14 (R-R2-01) — a recusa da trava da entrega é 422 ("tente de novo"), não 409. No sync do app, 409 vira
// `conflict` parado; 422 vira `rejected` → `failed`, que volta no passe seguinte com o MESMO `client_action_id`: a OS
// concluída sem sinal conclui sozinha depois que a entrega sobe (no máximo 2 passes).
const DELIVERY_CHECKLIST_PENDING_HTTP_STATUS = 422;

// B-SAN3-14 (R-R2-03; Pergunta 4 = (a)) — "entrega em aberto": fase `delivery` numa destas situações. A concluída com
// divergência (`pending_acknowledgement`, à espera da ciência), a concluída, a concluída com divergência e a cancelada
// NÃO seguram a OS. A cadeia reaberta não precisa de filtro: a versão substituída é terminal e a nova segura por si.
const DELIVERY_BLOCKING_RUN_STATUSES: readonly string[] = ["in_progress"];

// B-APP-PONTA-A-PONTA FP-3 — a ordem do campo é coleta concluída, depois chegada ao pátio. Coleta é a fase `collection`,
// a genérica ou a vistoria anterior à fase (`null`), a mesma leitura do app (`fromServerRole`).
const COLLECTION_RUN_ROLES: readonly (string | null)[] = ["collection", "generic", null];
const CONCLUDED_RUN_STATUSES: readonly string[] = ["completed", "completed_with_divergence", "pending_acknowledgement"];

type ServiceCatalogTypeInfo = {
  readonly serviceType: string | null;
  readonly requiresDestination: boolean;
  readonly opensCustody?: boolean;
  readonly isVehicleService?: boolean;
} | null;

// Every work-order status must explicitly define the effect of a dispatch acceptance.
const DISPATCH_ACCEPTANCE_BY_STATUS: Readonly<Record<WorkOrderStatus, "advance" | "preserve" | "refuse">> = {
  open: "refuse",
  assigned: "advance",
  accepted: "preserve",
  on_route: "preserve",
  on_site: "preserve",
  in_progress: "preserve",
  paused: "preserve",
  completed: "refuse",
  cancelled: "refuse",
  rejected: "refuse",
};

export class WorkOrderService {
  constructor(
    private readonly repository: WorkOrderRepository,
    private readonly references: WorkOrderReferenceResolvers = {},
    // Ω1b-2 — geocoder injetável; default no-op (memory/CI nunca toca rede).
    private readonly geocoder: Geocoder = new NoopGeocoder(),
    private readonly reachUsers: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  /**
   * Ω1b-2 — geocodifica o endereço da OS sob demanda e persiste a coordenada + metadados.
   * Contrato (junta): 404 inexistente/cross-tenant · 409 já geocodificada sem force · 422 sem endereço ·
   * 502 provedor indisponível (fail-open, nada persistido) · 200 {geocoded:false} quando não há match.
   * NUNCA no caminho de create (R4): create não é atrasado nem falha por geocoding.
   */
  async geocodeById(
    actor: WorkOrderActorContext,
    workOrderId: string,
    force = false,
  ): Promise<{ readonly workOrder?: WorkOrder; readonly geocoded: boolean; readonly reason?: string }> {
    // B-O6R-07c-a — `getForMutation` faz o mesmo 404 (inexistente/cross-tenant) e põe o escopo por objeto ANTES
    // do 409/422: o técnico não geocodifica a OS do colega.
    const workOrder = await this.getForMutation(actor, workOrderId);
    const id = workOrder.id;

    if (hasValidCoordinate(workOrder.serviceLatitude, workOrder.serviceLongitude) && !force) {
      throw new WorkOrderError(
        409,
        "WORK_ORDER_CONFLICT",
        "already_geocoded",
        "Work order already has coordinates. Use force to override.",
      );
    }

    const queryString = buildGeocodeQueryString({
      address: workOrder.serviceAddress,
      city: workOrder.serviceCity,
      state: workOrder.serviceState,
      zipCode: workOrder.serviceZipCode,
    });
    if (!queryString) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_INVALID",
        "no_address",
        "Work order has no address to geocode.",
      );
    }

    // B8 — quando a geocodificação está desabilitada (NoopGeocoder), a razão é HONESTA: "desabilitada",
    // nunca "endereço não localizado". O botão do painel não mente sobre o motivo.
    if (!this.geocoder.isEnabled()) {
      return { geocoded: false, reason: "Geocodificação está desabilitada neste ambiente." };
    }

    let result;
    try {
      result = await this.geocoder.geocode({
        address: workOrder.serviceAddress,
        city: workOrder.serviceCity,
        state: workOrder.serviceState,
        zipCode: workOrder.serviceZipCode,
      }, actor.tenantId);
    } catch (error) {
      if (error instanceof GeocoderUnavailableError) {
        throw new WorkOrderError(502, "GEOCODER_UNAVAILABLE", "geocoder_unavailable", "Geocoding provider is unavailable.");
      }
      throw error;
    }

    if (!result) {
      return { geocoded: false, reason: "Endereço não localizado pelo provedor." };
    }

    // R2 — nunca persiste sentinela/fora de faixa (o geocoder já filtra; guarda dupla na borda).
    if (!hasValidCoordinate(result.latitude, result.longitude)) {
      return { geocoded: false, reason: "Coordenada retornada é inválida." };
    }

    const updated = await this.repository.updateGeocode({
      tenantId: actor.tenantId,
      workOrderId: id,
      latitude: result.latitude,
      longitude: result.longitude,
      source: result.source,
      geocodedAt: new Date(),
      actorUserId: actor.userId,
    });
    // R10 — corrida: RETURNING vazio → 404, nunca 500 nem vazamento de existência.
    if (!updated) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    return { workOrder: updated, geocoded: true };
  }

  /**
   * Ω3F-8b (J-MAPAS-5) — geocodifica o DESTINO da OS (absorve o gap: geocodeById só preenchia a origem).
   * Espelho EXATO do contrato de geocodeById, porém nas colunas destination_* (já existentes, SEM
   * migration): 404 inexistente/cross-tenant · 409 destino já geocodificado sem force · 422 sem endereço
   * de destino · 502 provedor indisponível (fail-open) · 200 {geocoded:false} sem match/desabilitado.
   * NUNCA no caminho de create (create não geocodifica origem NEM destino).
   */
  async geocodeDestinationById(
    actor: WorkOrderActorContext,
    workOrderId: string,
    force = false,
  ): Promise<{ readonly workOrder?: WorkOrder; readonly geocoded: boolean; readonly reason?: string }> {
    // B-O6R-07c-a (espelho) — mesmo 404, escopo por objeto antes do 409/422.
    const workOrder = await this.getForMutation(actor, workOrderId);
    const id = workOrder.id;

    if (hasValidCoordinate(workOrder.destinationLatitude, workOrder.destinationLongitude) && !force) {
      throw new WorkOrderError(
        409,
        "WORK_ORDER_CONFLICT",
        "already_geocoded",
        "Work order destination already has coordinates. Use force to override.",
      );
    }

    const queryString = buildGeocodeQueryString({
      address: workOrder.destinationAddress,
      city: workOrder.destinationCity,
      state: workOrder.destinationState,
      zipCode: workOrder.destinationZipCode,
    });
    if (!queryString) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_INVALID",
        "no_destination_address",
        "Work order has no destination address to geocode.",
      );
    }

    // B8 (espelho) — geocoder desabilitado (Noop) → razão HONESTA "desabilitada", nunca "não localizado".
    if (!this.geocoder.isEnabled()) {
      return { geocoded: false, reason: "Geocodificação está desabilitada neste ambiente." };
    }

    let result;
    try {
      result = await this.geocoder.geocode({
        address: workOrder.destinationAddress,
        city: workOrder.destinationCity,
        state: workOrder.destinationState,
        zipCode: workOrder.destinationZipCode,
      }, actor.tenantId);
    } catch (error) {
      if (error instanceof GeocoderUnavailableError) {
        throw new WorkOrderError(502, "GEOCODER_UNAVAILABLE", "geocoder_unavailable", "Geocoding provider is unavailable.");
      }
      throw error;
    }

    if (!result) {
      return { geocoded: false, reason: "Endereço de destino não localizado pelo provedor." };
    }

    // R2 (espelho) — nunca persiste sentinela/fora de faixa (guarda dupla na borda).
    if (!hasValidCoordinate(result.latitude, result.longitude)) {
      return { geocoded: false, reason: "Coordenada de destino retornada é inválida." };
    }

    const updated = await this.repository.updateDestinationGeocode({
      tenantId: actor.tenantId,
      workOrderId: id,
      latitude: result.latitude,
      longitude: result.longitude,
      source: result.source,
      geocodedAt: new Date(),
      actorUserId: actor.userId,
    });
    // Corrida: RETURNING vazio → 404, nunca 500 nem vazamento de existência.
    if (!updated) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    return { workOrder: updated, geocoded: true };
  }

  /**
   * Ω3F-8b (J-MAPAS-5) — read MINIMIZADO dos pontos de partida do mapa da OS (perm work_orders:read).
   * Devolve SÓ: origem, destino, a posição do técnico ATRIBUÍDO (LGPD: minimização — nunca a frota) com
   * carimbo de idade, e as bases disponíveis (POIs de categoria "base"). 404 cross-tenant/inexistente
   * (via get()). §2.8: nunca tenant_id/place_id/segredo; coordenada NUNCA logada.
   */
  async listMapStartPoints(actor: WorkOrderActorContext, workOrderId: string): Promise<WorkOrderMapStartPoints> {
    const workOrder = await this.getForRead(actor, workOrderId); // B-WO-LEITURA:wo-map

    const origin = hasValidCoordinate(workOrder.serviceLatitude, workOrder.serviceLongitude)
      ? {
          latitude: workOrder.serviceLatitude as number,
          longitude: workOrder.serviceLongitude as number,
          address: workOrder.serviceAddress,
        }
      : null;
    const destination = hasValidCoordinate(workOrder.destinationLatitude, workOrder.destinationLongitude)
      ? {
          latitude: workOrder.destinationLatitude as number,
          longitude: workOrder.destinationLongitude as number,
          address: workOrder.destinationAddress,
        }
      : null;

    // Posição real: SÓ o técnico atribuído (assignedUserId). Sem atribuição → sem posição (LGPD).
    let technician: WorkOrderMapStartPoints["technician"] = null;
    const assignedUserId = workOrder.assignedUserId;
    if (assignedUserId && this.references.resolveAssignedOperatorLocation) {
      const point = await this.references.resolveAssignedOperatorLocation(actor, assignedUserId);
      if (point && hasValidCoordinate(point.latitude, point.longitude)) {
        technician = { latitude: point.latitude, longitude: point.longitude, capturedAt: point.capturedAt };
      }
    }

    const bases = this.references.listMapBases ? await this.references.listMapBases(actor) : [];

    return { origin, destination, technician, bases };
  }

  async list(actor: WorkOrderActorContext, query: RawRecord): Promise<ListWorkOrdersResult> {
    const dispatchSearch = parseOptionalSearch(query.dispatchSearch);
    if (dispatchSearch && !actor.permissions.includes("field_dispatch:create")) {
      throw new WorkOrderError(403, "WORK_ORDER_FORBIDDEN", "dispatch_search_forbidden", "Dispatch search requires permission to create dispatches.");
    }
    const input: ListWorkOrdersInput = {
      tenantId: actor.tenantId,
      status: query.status ? parseWorkOrderStatus(query.status) : undefined,
      priority: query.priority ? parseWorkOrderPriority(query.priority) : undefined,
      assignedOperatorId: parseOptionalUuid(query.assignedOperatorId, "assignedOperatorId"),
      assignedUserId: parseOptionalUuid(query.assignedUserId, "assignedUserId"),
      customerId: parseOptionalUuid(query.customer_id ?? query.customerId, "customerId"),
      from: parseOptionalDate(query.from, "from"),
      to: parseOptionalDate(query.to, "to"),
      search: parseOptionalSearch(query.search),
      ...(dispatchSearch ? { dispatchSearch } : {}),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    // B-SAN3-13 (#32) — a lista do técnico é IMPOSTA aqui: o ator que só alcança OS por papel de campo
    // (B-WO-LEITURA — `actorReadsAssignedOnly`, a régua de LEITURA — o mesmo predicado da porta `getForRead`; a de
    // mutação escopava também quem acumula um papel de leitura larga, como `auditor`) recebe só as suas, peça o que pedir; os demais
    // filtros (`assignedUserId`, `status`, `search`, …) INTERSECTAM — `?assignedUserId=<colega>` dá 200 vazio, não
    // a OS do colega. `scope=assigned` oferece o mesmo recorte a qualquer papel (a gestão no app vê só as suas).
    const scope = parseListScope(query.scope);
    const openOnly = parseOpenOnly(query.openOnly);
    // B-SAN3-13 (R2-1 + Emenda E2) — dois modos de paginação, excludentes, e o modo é DECLARADO por `paginate=cursor`
    // em toda página (nunca inferido da presença de `cursor`). `cursor` sem o modo → 400; modo cursor com `offset > 0`
    // → 400.
    const paginate = parsePaginate(query.paginate);
    const cursorId = parseCursorId(query.cursor);
    if (cursorId && paginate !== "cursor") {
      throw new WorkOrderError(
        400,
        "WORK_ORDER_FILTER_INVALID",
        "invalid_cursor_mode",
        "cursor requires paginate=cursor.",
      );
    }
    if (paginate === "cursor" && input.offset !== 0) {
      throw new WorkOrderError(
        400,
        "WORK_ORDER_FILTER_INVALID",
        "invalid_cursor_offset",
        "cursor and offset cannot be combined.",
      );
    }
    const assignedToActor =
      scope === "assigned" || actorReadsAssignedOnly(actor) ? await this.resolveListActorScope(actor) : undefined; // B-WO-LEITURA:lista-os
    // B-SEG-OS-PATIO — quem não foi recortado pela atribuição é recortado pelos pátios dele, salvo a empresa inteira.
    const yardRead = assignedToActor ? undefined : await this.yardReadScopeFor(actor);

    const yardPendingOnly = parseYardFilter(query.yard);
    if (yardPendingOnly) await this.assertMayListYardPending(actor);

    // B-LEG-M04-07 07e — `billing_status=not_invoiced`: concluída e sem Título de faturamento válido.
    // O portão é a leitura financeira da tela irmã (`work_order_financials:read`): sem ela, 403 — o filtro
    // não roda às escondidas nem vaza por contagem. O predicado e o recorte (organização, pátios, atribuição
    // acima) valem iguais nos dois repositórios; `billingTotals` volta com o MESMO where, sem paginação.
    const billingNotInvoicedOnly = parseBillingStatusFilter(query.billing_status ?? query.billingStatus);
    if (billingNotInvoicedOnly && !actorMayReadWorkOrderBilling(actor)) throw billingFilterForbiddenError();

    const result = await this.repository.list({
      ...input,
      ...(yardPendingOnly ? { yardPendingOnly } : {}),
      ...(billingNotInvoicedOnly ? { billingNotInvoicedOnly } : {}),
      ...(assignedToActor ? { assignedToActor } : {}),
      ...(yardRead ? { yardRead } : {}),
      ...(openOnly ? { openOnly } : {}),
      ...(paginate ? { paginate } : {}),
      ...(cursorId ? { cursorId } : {}),
    });
    return { ...result, items: await this.withOperationalVehicles(actor, result.items) };
  }

  /**
   * B-SAN3-13 (CRIT-3, R2-N3) — quem é o ator para o predicado da lista. Fail-closed SEM encolher: o app apaga do
   * aparelho o que um pull completo não trouxe, então "não consegui saber o perfil" NUNCA pode virar 200 com menos OS.
   *  · `actor.userId` fora da forma de UUID → nenhum perfil pode existir para ele (OperatorProfile é chaveado por UUID):
   *    só o ramo user id, de forma DETERMINÍSTICA — não 503 permanente para o `sub` de bancada (`tecnico.demo`);
   *  · referência estrita AUSENTE (composição incompleta) → 503 `scope_resolver_unavailable`;
   *  · referência LANÇANDO → 503 `scope_resolution_failed`;
   *  · `undefined` → o ator não tem perfil: só o ramo user id, 200.
   */
  private async resolveListActorScope(actor: WorkOrderActorContext): Promise<WorkOrderAssignedToActorScope> {
    if (!isWorkOrderUuid(actor.userId)) return { userId: actor.userId };

    const resolver = this.references.resolveActorOperatorProfileIdStrict;
    if (!resolver) {
      throw new WorkOrderError(
        503,
        "WORK_ORDER_SCOPE_UNAVAILABLE",
        "scope_resolver_unavailable",
        "Não foi possível montar a lista das suas ordens agora. Tente de novo.",
      );
    }

    let operatorProfileId: string | undefined;
    try {
      operatorProfileId = await resolver(actor);
    } catch {
      throw new WorkOrderError(
        503,
        "WORK_ORDER_SCOPE_UNAVAILABLE",
        "scope_resolution_failed",
        "Não foi possível montar a lista das suas ordens agora. Tente de novo.",
      );
    }

    return operatorProfileId ? { userId: actor.userId, operatorProfileId } : { userId: actor.userId };
  }

  async create(
    actor: WorkOrderActorContext,
    body: RawRecord,
    // Ω3F-4b — opção INTERNA (composta no código, NUNCA aceita no corpo REST): pula a validação #4
    // (tarifa vigente) no approve→cria OS, porque a OS derivada de orçamento já é precificada pelo
    // preço CONGELADO do orçamento (anti-refaturamento — re-exigir tarifa viva contradiria o freeze e
    // bloquearia orçamentos MANUAIS ou de tarifa arquivada). Ver D-Ω3F-4B-APPROVE-SKIP-TARIFF.
    options?: { readonly skipApplicableTariffCheck?: boolean },
  ): Promise<WorkOrder> {
    const prepared = await this.prepareCreate(actor, body, options);
    return this.repository.runCreateUnit(actor.tenantId, (unit) => this.persistPreparedCreate(unit, prepared, actor));
  }

  /**
   * B-REQUISITOS-DE-CRIACAO — a OS criada pelo app. O recibo do envio é gravado na transação da OS: o reenvio é reconhecido
   * mesmo depois de o servidor reiniciar, e dois envios ao mesmo tempo dão uma OS só. Recusa não grava recibo, então a mesma
   * ação volta com o pátio escolhido.
   */
  async createFromField(
    actor: WorkOrderActorContext,
    body: RawRecord,
    action: { readonly clientActionId: string; readonly contentHash: string },
  ): Promise<FieldCreateOutcome> {
    const receipt = { tenantId: actor.tenantId, receiptKey: buildCreateReceiptKey(action.clientActionId), actorUserId: actor.userId };
    const replay = await this.findFieldCreateReplay(actor, receipt.receiptKey, action.contentHash);
    if (replay) return replay;

    const prepared = await this.prepareCreate(actor, body);
    try {
      const workOrder = await this.repository.runCreateUnit(actor.tenantId, async (unit) => {
        await unit.claimCreateReceipt(receipt);
        const created = await this.persistPreparedCreate(unit, prepared, actor);
        await unit.completeCreateReceipt({ ...receipt, resultRef: buildCreateReceiptRef(created.id, action.contentHash) });
        return created;
      });
      return { kind: "accepted", workOrder };
    } catch (error) {
      if (!(error instanceof WorkOrderCreateAlreadyClaimedError)) throw error;
    }

    const winner = await this.findFieldCreateReplay(actor, receipt.receiptKey, action.contentHash);
    if (!winner) throw workOrderCreateBusyError();
    return winner;
  }

  private async findFieldCreateReplay(
    actor: WorkOrderActorContext,
    receiptKey: string,
    contentHash: string,
  ): Promise<FieldCreateOutcome | undefined> {
    const receipt = await this.repository.findCreateReceipt(actor.tenantId, receiptKey);
    if (!receipt) return undefined;
    if (receipt.actorUserId !== actor.userId) return { kind: "other_actor" };
    const recorded = parseCreateReceiptRef(receipt.resultRef);
    if (!recorded) return undefined;
    const { workOrderId } = recorded;
    if (!isSameCreateContent(recorded.contentHash, contentHash)) return { kind: "payload_mismatch", workOrderId };

    try {
      return { kind: "already_applied", workOrderId, workOrder: await this.getForRead(actor, workOrderId) };
    } catch (error) {
      // Quem deixou de alcançar o pátio recebe só o identificador da OS que criou.
      if (error instanceof WorkOrderError && error.statusCode === 404) return { kind: "already_applied", workOrderId };
      throw error;
    }
  }

  /**
   * B-REQUISITOS-DE-CRIACAO — os pátios em que a pessoa pode abrir OS: os ativos que ela alcança (a filial vale pelos pátios
   * dela; equipe e autoridade não contam). `undefined` só no servidor em memória, que não tem alcance gravado.
   */
  async creatableYards(actor: WorkOrderActorContext): Promise<readonly WorkOrderYardOption[] | undefined> {
    const { resolveCreationReach, listActiveYards } = this.references;
    if (!resolveCreationReach || !listActiveYards) {
      if (env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
      throw yardScopeUnavailableError("scope_resolver_unavailable");
    }
    try {
      const reach = await resolveCreationReach({ tenantId: actor.tenantId, userId: actor.userId });
      const wholeCompany = reach.organizationWide; // OS-PATIO-CRIA:pessoas
      return await listActiveYards(actor.tenantId, wholeCompany ? undefined : [...reach.yardIds]);
    } catch {
      throw yardScopeUnavailableError("scope_resolution_failed"); // OS-PATIO-CRIA:falha
    }
  }

  // O servidor nunca escolhe entre vários: sem pedido, só vale o pátio único. Esta escolha é de antes da transação; quem
  // garante o alcance na hora de gravar é `confirmCreationYard`.
  private async resolveCreationYard(actor: WorkOrderActorContext, requested: string | undefined): Promise<string | null> {
    const options = await this.creatableYards(actor);
    if (!options) return requested ?? null;
    if (requested) {
      if (!options.some((yard) => yard.id === requested)) throw yardNotAvailableError(); // OS-PATIO-CRIA:alcance
      return requested;
    }
    if (options.length === 1) return options[0]!.id; // OS-PATIO-CRIA:unico
    throw yardRequiredError(); // OS-PATIO-CRIA:obrigatorio
  }

  // B-O6R-09 · fatia 6 (emenda 1 §1.4; emenda 1.1 EM1-07) — o `create` dividido em duas fases, SEM mudar conteúdo nem
  // ordem: `prepareCreate` faz as leituras e validações (cliente, veículo, equipe, catálogo, destino, tarifa e vistorias)
  // e devolve o que resolveu, mais o corpo e as opções; `persistPreparedCreate` confirma o pátio, monta a entrada da OS e
  // grava `nextCode`, `create` e `createEvent` pelo repositório RECEBIDO. O `create` público usa a unidade da criação
  // (`runCreateUnit`, uma transação só); a aprovação do orçamento passa o repositório preso ao `tx` dela, e as leituras ficam fora da
  // transação (não pedem uma 2ª conexão). Declarado: a validação do título passa a rodar dentro dela.
  async prepareCreate(
    actor: WorkOrderActorContext,
    body: RawRecord,
    options?: { readonly skipApplicableTariffCheck?: boolean },
  ) {
    const customerId = parseOptionalUuid(body.customer_id ?? body.customerId, "customerId");
    const vehicleId = parseOptionalUuid(body.vehicle_id ?? body.vehicleId, "vehicleId");
    const teamId = parseOptionalUuid(body.team_id ?? body.teamId, "teamId");
    const serviceCatalogId = parseOptionalUuid(body.service_catalog_id ?? body.serviceCatalogId, "serviceCatalogId");
    // CHECKLIST P1 PR-04c-A — tri-state do conjunto de vistorias, lido cedo para o 400 de corpo contraditório
    // (conjunto novo + campo antigo juntos) acontecer antes de qualquer efeito.
    const checklistSelection = parseChecklistSetSelection(body);
    const yardId = await this.resolveCreationYard(actor, parseYardId(body));

    // Validate every provided reference against the acting tenant. A missing or
    // cross-tenant id resolves to "not found" and is rejected with a 400.
    const customerSnapshot = await this.resolveCustomerSnapshot(actor, customerId);
    await this.assertReferenceExists("vehicle", this.references.resolveVehicle, actor, vehicleId);
    // F2 R2.3 — a vehicle under active maintenance cannot be bound to a NEW OS.
    await this.assertVehicleAvailable(actor, vehicleId);
    await this.assertReferenceExists("team", this.references.resolveTeam, actor, teamId);
    await this.assertReferenceExists("service_catalog", this.references.resolveServiceCatalog, actor, serviceCatalogId);

    // Ω3F-2a — destino (espelho da origem) + campos dinâmicos por tipo.
    const destination = this.parseDestination(body);
    const suppliedDetails = parseServiceDetails(body.service_details ?? body.serviceDetails);
    const requestContact = parseRequestContact(body);

    // Ω3F-2a — reboque exige destino: bloqueia o create quando o tipo do catálogo pede destino e nenhum
    // campo de destino veio no corpo. Antes do nextCode/create para não consumir número de OS.
    // CHECKLIST P1 PR-04c-A — o tipo do catálogo é resolvido UMA vez e serve a dois usos: a regra de destino e
    // o eixo `serviceType` da aplicabilidade (a ordem não tem essa coluna; quem chama a resolução deriva).
    const serviceTypeInfo = await this.resolveServiceCatalogTypeInfo(actor, serviceCatalogId);
    await this.assertDestinationForType(actor, serviceCatalogId, hasDestination(destination), serviceTypeInfo);
    const serviceDetails = validateWorkOrderVehicleDetails(suppliedDetails, serviceTypeInfo?.isVehicleService);
    const isRemoval = serviceTypeInfo?.serviceType === "reboque" || serviceTypeInfo?.opensCustody === true;
    const isUnclassifiedCall = !serviceTypeInfo?.serviceType && Boolean(requestContact.requestSource);
    if (serviceDetails.is_vehicle && (isRemoval || isUnclassifiedCall) &&
      (!(customerSnapshot?.name ?? optionalString(body.customerName)) || !optionalString(serviceDetails?.plate) ||
        !optionalString(serviceDetails?.vehicle) || !optionalString(serviceDetails?.color))) {
      throw new WorkOrderError(400, "WORK_ORDER_INVALID", "incomplete_request", "Proprietário, placa, modelo e cor são obrigatórios.");
    }

    // Ω3F-3b (#4, spec §1.2) — quando a OS vincula cliente E serviço, o tipo precisa ter tarifa vigente
    // na tabela do cliente. Antes do nextCode/create para não consumir número de OS. Ω3F-4b: o approve→cria
    // OS pula esta validação (skipApplicableTariffCheck) — a OS derivada já é precificada pelo orçamento.
    if (!options?.skipApplicableTariffCheck) {
      await this.assertServiceHasApplicableTariff(actor, serviceCatalogId, customerId);
    }

    // CHECKLIST P1 PR-04c-A — O STICKY. O conjunto de vistorias é resolvido AQUI, uma única vez, e gravado com
    // a ordem na mesma transação. Depois disso NADA re-resolve: trocar o cliente ou o serviço da ordem não
    // muda as vistorias (ponto 4 da decisão do dono), porque uma ordem em campo — às vezes com vistoria já
    // assinada — não pode mudar de exigência por baixo de quem está trabalhando nela.
    // Fica DEPOIS das validações que recusam e ANTES do nextCode, pela mesma razão que o arquivo já documenta
    // duas vezes: validação que recusa não consome número de ordem de serviço.
    const checklists = await this.resolveChecklistSetForCreate(actor, checklistSelection, {
      serviceCatalogId,
      serviceType: serviceTypeInfo?.serviceType ?? undefined,
      customerId,
    });

    return {
      body,
      options,
      customerId,
      vehicleId,
      teamId,
      serviceCatalogId,
      customerSnapshot,
      destination,
      serviceDetails,
      requestContact,
      checklists,
      yardId,
    };
  }

  async persistPreparedCreate(
    repository: WorkOrderWriteRepository,
    prepared: PreparedWorkOrderCreate,
    actor: WorkOrderActorContext,
  ): Promise<WorkOrder> {
    const { body, customerId, vehicleId, teamId, serviceCatalogId, customerSnapshot, destination, serviceDetails, requestContact, checklists, yardId } = prepared;
    await repository.confirmCreationYard({ tenantId: actor.tenantId, actorUserId: actor.userId, yardId });
    const code = await repository.nextCode(actor.tenantId);
    const workOrder = await repository.create({
      tenantId: actor.tenantId,
      code,
      title: assertNonEmptyString(body.title, "title"),
      description: optionalString(body.description),
      // With a resolved customer the snapshot is server-derived and overrides
      // any client-sent customer fields; without one the legacy path stands.
      customerName: customerSnapshot ? customerSnapshot.name : optionalString(body.customerName),
      customerDocument: customerSnapshot ? customerSnapshot.document ?? undefined : optionalString(body.customerDocument),
      customerPhone: customerSnapshot ? customerSnapshot.phone ?? undefined : optionalString(body.customerPhone),
      ...requestContact,
      serviceAddress: optionalString(body.serviceAddress),
      serviceCity: optionalString(body.serviceCity),
      serviceState: optionalString(body.serviceState),
      serviceZipCode: optionalString(body.serviceZipCode),
      serviceLatitude: parseOptionalCoordinate(body.serviceLatitude, "serviceLatitude", -90, 90),
      serviceLongitude: parseOptionalCoordinate(body.serviceLongitude, "serviceLongitude", -180, 180),
      destinationAddress: destination.destinationAddress,
      destinationCity: destination.destinationCity,
      destinationState: destination.destinationState,
      destinationZipCode: destination.destinationZipCode,
      destinationLatitude: destination.destinationLatitude,
      destinationLongitude: destination.destinationLongitude,
      serviceDetails,
      priority: parseWorkOrderPriority(body.priority),
      // CHECKLIST P1 PR-04c-A — `checklist_id` deixou de ser escrito pelo corpo: vira ESPELHO da linha
      // primária da junção, derivado no repositório. Uma coluna com dois escritores é como o espelho
      // dessincronizaria e o despacho congelaria o formulário errado.
      checklists,
      yardId,
      customerId,
      vehicleId,
      teamId,
      serviceCatalogId,
      scheduledFor: parseOptionalDate(body.scheduledFor, "scheduledFor"),
      // M-7 (J-MAPAS-8) — prazo de SLA opcional. parseOptionalDate reusado (400 invalid_date em malformado);
      // sem regra de futuro/campo-cruzado — a OS pode ser lançada já vencida (espelho de scheduledFor).
      slaDueAt: parseOptionalDate(body.slaDueAt, "slaDueAt"),
      createdBy: actor.userId,
      updatedBy: actor.userId,
      status: "open",
    });

    await repository.createEvent({
      tenantId: actor.tenantId,
      workOrderId: workOrder.id,
      eventType: "work_order_created",
      toStatus: workOrder.status,
      actorUserId: actor.userId,
      message: "Ordem de servico criada.",
      metadata: {
        code: workOrder.code,
        priority: workOrder.priority,
        ...(yardId ? { yardId } : {}),
      },
    });

    return workOrder;
  }

  /**
   * CHECKLIST P1 PR-04c-A — o conjunto de vistorias da ordem NOVA, pelo tri-state:
   *
   *  · `absent`   ⇒ RESOLVE pelas regras (proveniência `resolved` + a regra que explica cada linha);
   *  · `legacy`   ⇒ uma linha `manual` a partir do campo antigo `checklistId`;
   *  · `explicit` ⇒ override manual declarado (lista vazia = ordem deliberadamente sem vistoria).
   *
   * A publicação do modelo é exigida no override EXPLÍCITO e no que a regra devolve (a resolução já filtra por
   * publicados). O campo ANTIGO `checklistId` segue sem essa exigência — é o comportamento de hoje, e apertá-lo
   * aqui mudaria, sem aviso, o contrato de integrações e de ordens já em voo. Está registrado como resíduo,
   * não como esquecimento.
   */
  private async resolveChecklistSetForCreate(
    actor: WorkOrderActorContext,
    selection: ChecklistSetSelection,
    context: { readonly serviceCatalogId?: string; readonly serviceType?: string; readonly customerId?: string },
  ): Promise<readonly WorkOrderChecklistLinkInput[]> {
    if (selection.kind === "legacy") {
      return [
        {
          checklistId: selection.checklistId,
          role: "generic",
          source: "manual",
          orderIndex: 0,
          addedBy: actor.userId,
        },
      ];
    }

    if (selection.kind === "explicit") {
      assertNoRepeatedChecklistPhase(selection.items);
      await this.assertChecklistsArePublished(actor, selection.items.map((item) => item.checklistId));

      return selection.items.map((item, index) => ({
        checklistId: item.checklistId,
        role: item.role,
        source: "manual" as const,
        orderIndex: index,
        addedBy: actor.userId,
      }));
    }

    const resolver = this.references.resolveApplicableChecklists;
    if (!resolver) return [];

    const matches = await resolver(actor, context);

    return matches.map((match, index) => ({
      checklistId: match.templateId,
      role: match.role,
      // PROVENIÊNCIA: a regra que venceu fica gravada na linha. É o que explica, meses depois, por que aquela
      // ordem recebeu aquela vistoria — e o CHECK biconditional do banco impede `resolved` sem regra.
      source: "resolved" as const,
      ruleId: match.ruleId,
      orderIndex: index,
      addedBy: actor.userId,
    }));
  }

  private async assertChecklistsArePublished(
    actor: WorkOrderActorContext,
    checklistIds: readonly string[],
  ): Promise<void> {
    if (checklistIds.length === 0) return;

    const resolver = this.references.assertChecklistsPublished;
    if (!resolver) return;

    const invalid = await resolver(actor, [...new Set(checklistIds)]);
    if (invalid.length > 0) {
      throw workOrderChecklistNotPublishedError();
    }
  }

  /** O conjunto EFETIVO da ordem (junção viva ou a visão sintética da ordem legada) — leitura única do domínio. */
  async listChecklistSet(actor: WorkOrderActorContext, workOrderId: string) {
    const workOrder = await this.get(actor, workOrderId);

    return this.checklistSetOf(actor, workOrder);
  }

  private async checklistSetOf(actor: WorkOrderActorContext, workOrder: WorkOrder) {
    const links = await this.repository.listChecklists(actor.tenantId, workOrder.id);

    return effectiveChecklistSet(workOrder, links);
  }

  private async resolveCustomerSnapshot(
    actor: WorkOrderActorContext,
    customerId: string | undefined,
  ): Promise<WorkOrderCustomerSnapshot | null> {
    if (!customerId) return null;

    const resolver = this.references.resolveCustomer;
    const snapshot = resolver ? await resolver(actor, customerId) : null;
    if (!snapshot) {
      throw new WorkOrderError(
        400,
        "WORK_ORDER_INVALID",
        "invalid_customer_reference",
        "customerId does not reference a customer in this organization.",
      );
    }

    return snapshot;
  }

  // F2 R2.3 — read-only guard: reject binding a vehicle that has an active
  // maintenance order in `em_execucao` to a new work order (409). No-op when the
  // OS carries no vehicle or the resolver is not wired.
  private async assertVehicleAvailable(actor: WorkOrderActorContext, vehicleId: string | undefined): Promise<void> {
    if (!vehicleId) return;

    const resolver = this.references.hasActiveMaintenance;
    const inMaintenance = resolver ? await resolver(actor, vehicleId) : false;
    if (inMaintenance) {
      throw new WorkOrderError(
        409,
        "WORK_ORDER_CONFLICT",
        "vehicle_in_maintenance",
        "The vehicle is under active maintenance and cannot be assigned to a new work order.",
      );
    }
  }

  private async assertReferenceExists(
    entity: "vehicle" | "team" | "service_catalog",
    resolver: ((actor: WorkOrderActorContext, id: string) => Promise<boolean>) | undefined,
    actor: WorkOrderActorContext,
    id: string | undefined,
  ): Promise<void> {
    if (!id) return;

    const exists = resolver ? await resolver(actor, id) : false;
    if (!exists) {
      throw new WorkOrderError(
        400,
        "WORK_ORDER_INVALID",
        `invalid_${entity}_reference`,
        `The provided ${entity} reference does not exist in this organization.`,
      );
    }
  }

  // Ω3F-2a — normaliza os campos de destino do corpo (espelho da origem service_*).
  private parseDestination(body: RawRecord): ParsedDestination {
    return {
      destinationAddress: optionalString(body.destinationAddress),
      destinationCity: optionalString(body.destinationCity),
      destinationState: optionalString(body.destinationState),
      destinationZipCode: optionalString(body.destinationZipCode),
      destinationLatitude: parseOptionalCoordinate(body.destinationLatitude, "destinationLatitude", -90, 90),
      destinationLongitude: parseOptionalCoordinate(body.destinationLongitude, "destinationLongitude", -180, 180),
    };
  }

  // Ω3F-2a — regra "reboque exige destino": se o catálogo referenciado marca requires_destination e a OS
  // não carrega destino, rejeita com 422 destination_required. No-op quando não há catálogo, o resolver não
  // está ligado, ou o id não resolve (tenant-scoped: cross-tenant → null → sem regra de tipo aplicável).
  // CHECKLIST P1 PR-04c-A — lookup único do tipo do catálogo (tenant-scoped; null quando não resolve).
  private async resolveServiceCatalogTypeInfo(
    actor: WorkOrderActorContext,
    serviceCatalogId: string | undefined,
  ): Promise<ServiceCatalogTypeInfo> {
    if (!serviceCatalogId) return null;

    const resolver = this.references.resolveServiceCatalogTypeInfo;

    return resolver ? await resolver(actor, serviceCatalogId) : null;
  }

  private async assertDestinationForType(
    actor: WorkOrderActorContext,
    serviceCatalogId: string | undefined,
    hasDestinationValue: boolean,
    // CHECKLIST P1 PR-04c-A — `undefined` = ainda não resolvido (o update segue resolvendo aqui); qualquer
    // outro valor (inclusive `null`) é o resultado JÁ resolvido pelo chamador — uma chamada, dois usos.
    preResolvedTypeInfo?: ServiceCatalogTypeInfo,
  ): Promise<void> {
    if (!serviceCatalogId) return;

    const typeInfo =
      preResolvedTypeInfo === undefined
        ? await this.resolveServiceCatalogTypeInfo(actor, serviceCatalogId)
        : preResolvedTypeInfo;
    if (typeInfo?.requiresDestination && !hasDestinationValue) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_UNPROCESSABLE",
        "destination_required",
        "Este tipo de serviço exige endereço de destino.",
      );
    }
  }

  // Ω3F-3b (#4, spec §1.2) — o tipo de serviço da OS precisa estar na tabela de valores do cliente:
  // reusa resolveApplicableTariff (via resolver injetado). Sem tarifa aplicável → 422
  // tariff_not_found_for_service (a OS não teria base de preço p/ os itens financeiros). Só dispara com
  // AMBOS (cliente E serviço) presentes; no-op quando o resolver não está montado (degrada como as demais
  // refs opcionais). Cross-tenant: o resolver é tenant-scoped → tarifa alheia invisível → false → 422
  // (nunca vaza existência entre organizações).
  private async assertServiceHasApplicableTariff(
    actor: WorkOrderActorContext,
    serviceCatalogId: string | undefined,
    customerId: string | undefined,
  ): Promise<void> {
    if (!serviceCatalogId || !customerId) return;

    const resolver = this.references.resolveApplicableTariffForOrder;
    if (!resolver) return;

    const hasTariff = await resolver(actor, serviceCatalogId, customerId);
    if (!hasTariff) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_UNPROCESSABLE",
        "tariff_not_found_for_service",
        "O serviço selecionado não tem tarifa vigente na tabela de valores deste cliente.",
      );
    }
  }

  async get(actor: WorkOrderActorContext, workOrderId: string): Promise<WorkOrder> {
    const workOrder = await this.repository.findById(actor.tenantId, parseRequiredUuid(workOrderId, "workOrderId"));

    if (!workOrder) {
      throw workOrderNotFoundError();
    }

    return workOrder;
  }

  /**
   * Detail path (`GET /:id`): fetches the OS and resolves each linked cadastro to
   * its small summary. Kept separate from get() so the list and the internal
   * get() callers (update/status/assign/timeline) stay cheap and unchanged.
   */
  async getWithLinks(actor: WorkOrderActorContext, workOrderId: string) {
    const read = await this.getForRead(actor, workOrderId); // B-WO-LEITURA:wo-detail
    const workOrder = (await this.withOperationalVehicles(actor, [read]))[0]!;
    const links = await this.resolveLinks(actor, workOrder);
    // CHECKLIST P1 PR-04c-A — o detalhe passa a carregar o CONJUNTO. A web dizia "Vinculado" para uma ordem com
    // duas vistorias; meia-verdade sobre prova é o mesmo que mentira.
    const checklists = await this.checklistSetOf(actor, workOrder);

    return { workOrder, links, checklists, mayChangeYard: !actorMutatesAssignedOnly(actor) };
  }

  private async resolveLinks(actor: WorkOrderActorContext, workOrder: WorkOrder): Promise<WorkOrderLinks> {
    const [customer, vehicle, team, serviceCatalog] = await Promise.all([
      resolveSummary(this.references.resolveCustomerSummary, actor, workOrder.customerId),
      resolveSummary(this.references.resolveVehicleSummary, actor, workOrder.vehicleId),
      resolveSummary(this.references.resolveTeamSummary, actor, workOrder.teamId),
      resolveSummary(this.references.resolveServiceCatalogSummary, actor, workOrder.serviceCatalogId),
    ]);

    return { customer, vehicle, team, serviceCatalog };
  }

  private async withOperationalVehicles(actor: WorkOrderActorContext, items: readonly WorkOrder[]): Promise<WorkOrder[]> {
    if (!this.references.vehicleOfWorkOrders || !items.length) return [...items];
    const selections = await this.references.vehicleOfWorkOrders(actor.tenantId, items.map(item => item.id));
    const summaries = new Map<string, Promise<WorkOrderVehicleLink | null>>();
    return Promise.all(items.map(async workOrder => {
      // has() preserva a escolha explícita "nenhum"; ?? faria reaparecer a previsão antiga.
      const shownVehicleId = selections.has(workOrder.id) ? selections.get(workOrder.id)!.vehicleId ?? undefined : workOrder.vehicleId;
      if (shownVehicleId && !summaries.has(shownVehicleId)) summaries.set(shownVehicleId, resolveSummary(this.references.resolveVehicleSummary, actor, shownVehicleId));
      return { ...workOrder, vehicleId: shownVehicleId, operationalVehicle: shownVehicleId ? await summaries.get(shownVehicleId)! : null };
    }));
  }

  private async assertVehicleNotManagedByDispatch(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord): Promise<void> {
    if (body.vehicleId === undefined && body.vehicle_id === undefined) return;
    if (!this.references.vehicleOfWorkOrders) {
      if (env.CORE_SAAS_PERSISTENCE === "prisma") throw new WorkOrderError(503, "WORK_ORDER_UNAVAILABLE", "dispatch_vehicle_unavailable", "Não foi possível conferir a viatura agora.");
      return;
    }
    const vehicleId = body.vehicleId !== undefined ? body.vehicleId : body.vehicle_id;
    const openDispatchVehicle = (await this.references.vehicleOfWorkOrders(actor.tenantId, [workOrderId])).get(workOrderId) ?? { managed: false };
    if (openDispatchVehicle.managed && vehicleId !== undefined) throw vehicleManagedByDispatch();
  }

  /**
   * B-O6R-07a (Ω6R-SEC-002, §3.3) — ESCOPO POR OBJETO. A regra nasce AQUI, no serviço, porque o backend
   * é a autoridade final de autorização (CLAUDE.md B§2.4); esconder o botão na UI não é controle.
   *
   * Quem cai no guard: o ator que alcança a ordem SÓ por papel de campo (ver `actorMutatesAssignedOnly`).
   * Para ele, a mutação exige que a ordem esteja atribuída ao SEU perfil de operador.
   *
   * 403, NÃO 404, na ESCRITA — deliberado (`D-WO-LEITURA-404-ESCRITA-403`, decisão do dono de 17/11). Na LEITURA,
   * desde o B-WO-LEITURA, a OS que não é do papel de campo responde o MESMO 404 do id inexistente (`getForRead`); a
   * escrita segue 403 `not_assigned_to_actor` porque o app depende dele, com a marca de ex-técnico, para virar um
   * conflito que um superior decide (07c-b1, `isPreviouslyAssignedRefusal`). O oráculo de existência 403×404 da
   * escrita existe e está registrado (`P-WO-ORACULO-403-404-ESCRITA`, `C-WO-LEITURA-404-ESCRITA-403`).
   *
   * Sem resolver de perfil injetado a recusa é a mesma: para um ator de campo, não conseguir provar a
   * atribuição é não ter a atribuição. Fail-closed por composição incompleta, nunca por omissão.
   */
  private async assertMutationObjectScope(
    actor: WorkOrderActorContext,
    workOrder: WorkOrder,
  ): Promise<void> {
    if (!actorMutatesAssignedOnly(actor)) return;
    await this.assertActorIsAssigned(actor, workOrder);
  }

  /**
   * O ator é o técnico atribuído à OS, qualquer que seja o perfil dele; senão, 403 `not_assigned_to_actor`. Devolve as
   * identidades com que ele casou, para quem grava reconferir a atribuição sob a trava da OS.
   */
  private async assertActorIsAssigned(actor: WorkOrderActorContext, workOrder: WorkOrder): Promise<WorkOrderAssignedToActorScope> {
    const resolver = this.references.resolveActorOperatorProfileId;
    const operatorProfileId = resolver ? await resolver(actor) : undefined;

    // B-O6R-07a CICLO 2 (C2·4, opção (c)) — DUAL-MATCH: a atribuição prova-se pelo PERFIL do ator ou
    // pelo USER ID dele. As duas formas existem de fato em `assigned_operator_id` porque o write do
    // assign faz `body.operatorId ?? body.userId` (l.1669) e o app de campo manda `userId` — sem o
    // segundo ramo, o técnico LEGITIMAMENTE atribuído pelo app recebia 403 no PATCH e no PATCH
    // /status (achado `C1-A4`, defeito operacional criado pelo guard do ciclo 1).
    //
    // Segurança do ramo novo, dita às claras: só quem porta `work_orders:assign` escreve esse campo
    // (o técnico NÃO — medido), logo ele só concede a quem um ATRIBUIDOR nomeou; ids são gerados e
    // não escolhidos, então colisão entre user id e perfil de outrem não é vetor. Fail-closed
    // preservado: sem match nos DOIS ramos → 403; cross-tenant segue 404 (o guard só roda depois do
    // `findById` tenant-scoped). O write continua torto e é do `Ω6R-QUA-004`, que segue ABERTO.
    if (!matchesAssignedToActor(workOrder, { userId: actor.userId, operatorProfileId })) {
      // B-O6R-07c-b1 (D2-07c (d), `D-07CB-EMENDA-RECOMENDACOES`) — a recusa é a MESMA (403
      // `not_assigned_to_actor`) e o critério é o mesmo casamento duplo acima; o que muda é a MARCA que a
      // recusa carrega: o ator JÁ FOI técnico desta OS (tem linha em `work_order_assignments`, que desde
      // este bloco o despacho também grava)? Os lotes do app leem a marca e devolvem a ação em `conflicts[]`
      // (`assignment_changed_pending_review`) em vez de `rejected`. O REST não muda: 403. A consulta só roda
      // no caminho da recusa.
      const wasPreviouslyAssigned = await this.repository.hasActorBeenAssigned(actor.tenantId, workOrder.id, {
        userId: actor.userId,
        operatorProfileId,
      });
      throw workOrderNotAssignedError(wasPreviouslyAssigned);
    }
    return { userId: actor.userId, operatorProfileId };
  }

  /**
   * B-SAN3-26 (item 53) — o veredito do check-in para o destino `on_site`; `undefined` para todo outro destino.
   * O tipo do catálogo é o do SERVIDOR (tenant-scoped; `null` quando não resolve, e `null` não isenta).
   */
  private async verifyCheckinForStatus(
    actor: WorkOrderActorContext,
    current: WorkOrder,
    nextStatus: WorkOrderStatus,
    body: RawRecord,
    entry: CheckinEntry,
  ): Promise<CheckinVerdict | undefined> {
    if (nextStatus !== "on_site") return undefined;
    const typeInfo = await this.resolveServiceCatalogTypeInfo(actor, current.serviceCatalogId);
    return verifyCheckin(actor, current, typeInfo, body, entry);
  }

  // B-SAN3-26 (C26-06) — só quem é SÓ base edita a placa (mesma regra de união do check-in).
  private assertCheckinReferenceUnchangedByField(
    actor: WorkOrderActorContext,
    current: WorkOrder,
    serviceDetails: Record<string, unknown> | undefined,
  ): void {
    if (serviceDetails === undefined || isCheckinOfficeOnly(actor)) return;
    assertCheckinReferenceUnchanged(current.serviceDetails, serviceDetails);
  }

  /**
   * B-SAN3-26 (C26-03) — o modo do check-in de cada OS da página, para a lista do app. O tipo do catálogo é resolvido
   * UMA vez por catálogo distinto (memória por chamada), e só para a OS sem placa (com placa, o modo é `plate`).
   */
  async describeCheckinForList(
    actor: WorkOrderActorContext,
    items: readonly WorkOrder[],
  ): Promise<Map<string, CheckinListDescription>> {
    const typeInfoByCatalog = new Map<string, Promise<ServiceCatalogTypeInfo>>();
    const result = new Map<string, CheckinListDescription>();
    for (const item of items) {
      let typeInfo: ServiceCatalogTypeInfo = null;
      if (item.serviceCatalogId && resolveCheckinReference(item.serviceDetails) === null) {
        let pending = typeInfoByCatalog.get(item.serviceCatalogId);
        if (!pending) {
          pending = this.resolveServiceCatalogTypeInfo(actor, item.serviceCatalogId);
          typeInfoByCatalog.set(item.serviceCatalogId, pending);
        }
        typeInfo = await pending;
      }
      result.set(item.id, describeCheckinMode(item.serviceDetails, typeInfo));
    }
    return result;
  }

  /**
   * B-SAN3-15b (P7) — o tipo de atendimento de campo de cada OS da página, para a lista do app (`serviceKind`). O tipo do
   * catálogo é resolvido UMA vez por catálogo distinto (memória por chamada, molde de `describeCheckinForList`), pelo
   * resolvedor da organização do ator: catálogo de outra organização resolve `null` e vira `unknown`. O mapa só leva
   * `tow` e `provider`; a OS sem entrada vale `unknown` no DTO.
   */
  async describeServiceKindForList(
    actor: WorkOrderActorContext,
    items: readonly WorkOrder[],
  ): Promise<Map<string, FieldServiceKind>> {
    const typeInfoByCatalog = new Map<string, Promise<ServiceCatalogTypeInfo>>();
    const result = new Map<string, FieldServiceKind>();
    for (const item of items) {
      const kind = await this.serviceKindOf(actor, item, typeInfoByCatalog);
      // Só o tipo conhecido entra no mapa; o resto cai no `unknown` do DTO (fail-closed, um ponto só de padrão).
      if (kind !== "unknown") result.set(item.id, kind);
    }
    return result;
  }

  /** B-SAN3-15b (P7) — o mesmo tipo, para uma OS só (o detalhe), pela MESMA regra da lista. */
  async describeServiceKind(actor: WorkOrderActorContext, workOrder: WorkOrder): Promise<FieldServiceKind> {
    return this.serviceKindOf(actor, workOrder, new Map());
  }

  private async serviceKindOf(
    actor: WorkOrderActorContext,
    workOrder: WorkOrder,
    typeInfoByCatalog: Map<string, Promise<ServiceCatalogTypeInfo>>,
  ): Promise<FieldServiceKind> {
    const catalogId = workOrder.serviceCatalogId;
    if (!catalogId) return "unknown";
    let pending = typeInfoByCatalog.get(catalogId);
    if (!pending) {
      pending = this.resolveServiceCatalogTypeInfo(actor, catalogId);
      typeInfoByCatalog.set(catalogId, pending);
    }
    const typeInfo = await pending;
    return fieldServiceKindOf(typeInfo?.serviceType);
  }

  /**
   * B-LEG-M04-07 07e — a situação de faturamento das OS da página (molde do `describeCheckinForList`: um
   * mapa por chamada, UMA consulta por página). "invoiced" = existe Título a receber VÁLIDO sobre a OS
   * (vivo, status ≠ cancelled; complementar conta, parcialmente pago conta — não se confunde pagamento
   * PARCIAL com "sem faturar"); regra e citações em work-order-billing.ts. Sem a leitura financeira da tela
   * irmã (`work_order_financials:read`) devolve `undefined` e o DTO omite a chave: sem permissão, não aparece.
   */
  async describeBillingStatusForList(
    actor: WorkOrderActorContext,
    items: readonly WorkOrder[],
  ): Promise<ReadonlyMap<string, WorkOrderBillingStatus> | undefined> {
    if (!actorMayReadWorkOrderBilling(actor) || items.length === 0) return undefined;
    const invoiced = await listInvoicedWorkOrderIds(
      actor.tenantId,
      items.map((item) => item.id),
    );
    return new Map(
      items.map((item) => [item.id, invoiced.has(item.id) ? ("invoiced" as const) : ("not_invoiced" as const)]),
    );
  }

  /** B-LEG-M04-07 07e — a mesma regra para uma OS só (o detalhe); `undefined` sem a leitura financeira. */
  async describeBillingStatus(
    actor: WorkOrderActorContext,
    workOrder: WorkOrder,
  ): Promise<WorkOrderBillingStatus | undefined> {
    if (!actorMayReadWorkOrderBilling(actor)) return undefined;
    const invoiced = await listInvoicedWorkOrderIds(actor.tenantId, [workOrder.id]);
    return invoiced.has(workOrder.id) ? "invoiced" : "not_invoiced";
  }

  /**
   * A porta ÚNICA de quem vai ESCREVER na OS: editar, mudar a situação, cancelar, atribuir, ajustar vistorias, anexo,
   * comentário, etiqueta, geocodificação, quilometragem, material e evidência. Todo ator cai em UMA das duas regras, aqui:
   *  · papel de campo (B-O6R-07a e 07c-a): só a OS atribuída a ele, senão 403 `not_assigned_to_actor`, de que o app depende;
   *  · os demais (B-SEG-OS-PATIO): só a OS que leem, senão o 404 da inexistente, antes de olhar o corpo ou gravar.
   */
  async getForMutation(actor: WorkOrderActorContext, workOrderId: string): Promise<WorkOrder> {
    const { workOrder } = await this.getForMutationWithAssignment(actor, workOrderId);
    return workOrder;
  }

  private async getForMutationWithAssignment(
    actor: WorkOrderActorContext,
    workOrderId: string,
  ): Promise<{ workOrder: WorkOrder; assignedAs?: WorkOrderAssignedToActorScope }> {
    if (!actorMutatesAssignedOnly(actor)) {
      return { workOrder: await this.getForRead(actor, workOrderId) }; // OS-PATIO:escrita
    }
    const workOrder = await this.get(actor, workOrderId);
    const assignedAs = await this.assertActorIsAssigned(actor, workOrder); // OS-PATIO:escrita-campo
    return { workOrder, assignedAs };
  }

  /** B-WO-LEITURA — o escopo de LEITURA do ator: `undefined` = organização inteira; senão, o mesmo escopo da lista (B-SAN3-13). */
  async readScopeFor(actor: WorkOrderActorContext, modulo: WorkOrderReadModule = "os"): Promise<WorkOrderAssignedToActorScope | undefined> {
    return actorReadsAssignedOnly(actor, modulo) ? this.resolveListActorScope(actor) : undefined; // B-WO-LEITURA:escopo
  }

  /**
   * B-WO-LEITURA — a OS para quem vai LER. O escopo resolve ANTES do `get` (A8): inexistente e alheia respondem
   * igual também na janela de falha do resolvedor (503 para as duas). Para o papel de campo, a OS alheia dá o
   * MESMO 404 do id inexistente.
   */
  async getForRead(actor: WorkOrderActorContext, workOrderId: string, modulo: WorkOrderReadModule = "os"): Promise<WorkOrder> {
    const scope = await this.readScopeFor(actor, modulo);
    const yardRead = await this.yardReadScopeFor(actor); // antes do `get`, pelo mesmo motivo (A8)
    const workOrder = await this.get(actor, workOrderId);
    if (scope && !matchesAssignedToActor(workOrder, scope)) throw workOrderNotFoundError(); // B-WO-LEITURA:porta
    if (yardRead && !(await this.idsWithinYardRead(actor.tenantId, [workOrder.id], yardRead)).has(workOrder.id)) throw workOrderNotFoundError(); // OS-PATIO:porta
    return workOrder;
  }

  /** Porta de campo para QR e fotos da OS, inclusive para atores com leitura mais ampla por outro papel. */
  async getForAssignedRead(actor: WorkOrderActorContext, workOrderId: string): Promise<WorkOrder> {
    const workOrder = await this.getForRead(actor, workOrderId);
    const scope = await this.resolveListActorScope(actor);
    if (!matchesAssignedToActor(workOrder, scope)) throw workOrderNotFoundError();
    return workOrder;
  }

  async readAssignedAuthorityRemovalPhotos(actor: WorkOrderActorContext, workOrderId: string, photoRef?: string) {
    await this.getForAssignedRead(actor, workOrderId); // FOTO
    const { prisma } = await import("../../database/prisma.js");
    return withTenantRls(prisma, actor.tenantId, async (tx) => {
      const originIds = await readFieldPhotoOrigins(tx, actor.tenantId, workOrderId);
      return selectStoredAuthorityRemovalPhotos(tx, actor.tenantId, originIds, photoRef);
    });
  }

  /**
   * B-SEG-OS-PATIO — o recorte por pátio do ator. `undefined` = sem este recorte:
   *  · papel de campo: já lê só as OS dele (`readScopeFor`), com ou sem pátio;
   *  · servidor em memória, só teste e desenvolvimento (`config/env.ts` o recusa em produção);
   *  · chamador interno, sem papel e sem permissão (uma sessão de pessoa sempre chega com permissão);
   *  · empresa inteira gravada, ou administrador da organização sem acesso gravado (a filial antiga do cadastro não conta).
   * Os demais leem as OS dos pátios gravados para eles (a filial vale pelos pátios dela; equipe e autoridade não ampliam)
   * e as atribuídas a eles; sem pátio nenhum, só as atribuídas. Falha na leitura do alcance é 503: a lista não encolhe
   * calada, porque o app apaga do aparelho o que não veio.
   */
  async yardReadScopeFor(actor: WorkOrderActorContext): Promise<WorkOrderYardReadScope | undefined> {
    if (actorReadsAssignedOnly(actor)) return undefined;
    const resolver = this.references.resolveActorReach;
    if (!resolver && env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
    if (actor.roles.length === 0 && actor.permissions.length === 0) return undefined;
    if (!resolver) throw yardScopeUnavailableError("scope_resolver_unavailable"); // OS-PATIO:sem-leitor

    let reach: { readonly scope: EffectiveUserAccessScope; readonly recorded: boolean };
    try {
      reach = await resolver({ tenantId: actor.tenantId, userId: actor.userId });
    } catch {
      throw yardScopeUnavailableError("scope_resolution_failed"); // OS-PATIO:falha
    }
    if (reach.scope.organizationWide) return undefined;
    if (!reach.recorded && actor.roles.includes("tenant_admin")) return undefined; // OS-PATIO:administrador

    return { yardIds: [...reach.scope.yardIds], assignedToActor: await this.resolveListActorScope(actor) };
  }

  /** B-SEG-OS-PATIO (F2) — o recorte que a lista aplica ao ator sem filtro no pedido. Os números usam este, e batem com ela. */
  async listReadScopeFor(actor: WorkOrderActorContext): Promise<WorkOrderListReadScope> {
    const assignedToActor = await this.readScopeFor(actor);
    if (assignedToActor) return { assignedToActor };
    const yardRead = await this.yardReadScopeFor(actor);
    return yardRead ? { yardRead } : {};
  }

  /** B-SEG-OS-PATIO — destas OS, as que o recorte por pátio do ator deixa ler; `undefined` = sem recorte. */
  async readableWorkOrderIds(actor: WorkOrderActorContext, workOrderIds: readonly string[]): Promise<ReadonlySet<string> | undefined> {
    const yardRead = await this.yardReadScopeFor(actor);
    return yardRead ? this.idsWithinYardRead(actor.tenantId, workOrderIds.filter(isWorkOrderUuid), yardRead) : undefined;
  }

  // Pela própria lista: o detalhe e a lista não têm como discordar.
  private async idsWithinYardRead(tenantId: string, workOrderIds: readonly string[], yardRead: WorkOrderYardReadScope): Promise<ReadonlySet<string>> {
    if (workOrderIds.length === 0) return new Set();
    const { items } = await this.repository.list({ tenantId, workOrderIds, yardRead, limit: workOrderIds.length, offset: 0 });
    return new Set(items.map((item) => item.id));
  }

  /**
   * B-REQUISITOS-DE-CRIACAO (F3) — completar (OS de antes, sem pátio) ou trocar o pátio responsável. Quem alcança: o pátio
   * atual (senão o 404 da inexistente) e o novo (senão 422); OS sem pátio, só a empresa inteira. Completar não pede motivo e
   * vale em qualquer situação; trocar pede, e a OS encerrada não troca. O veículo não muda de lugar.
   */
  async changeYard(
    actor: WorkOrderActorContext,
    workOrderId: string,
    body: RawRecord,
    audit: AuditRequestContext = {},
  ): Promise<ChangeWorkOrderYardResult> {
    if (actorMutatesAssignedOnly(actor)) {
      await this.getForMutation(actor, workOrderId); // a OS de outro técnico recusa como em toda via da OS
      throw yardChangeFieldForbiddenError(); // OS-PATIO-F3:campo
    }
    const yardId = parseRequiredUuid(String(body.yard_id ?? ""), "yardId").toLowerCase();
    if (body.expected_yard_id === undefined) throw yardExpectedRequiredError();
    const expected =
      body.expected_yard_id === null ? null : parseRequiredUuid(String(body.expected_yard_id), "expectedYardId").toLowerCase();
    const reason = optionalString(body.reason)?.trim().slice(0, WORK_ORDER_YARD_REASON_MAX) || undefined;
    const input = { tenantId: actor.tenantId, workOrderId: parseRequiredUuid(workOrderId, "workOrderId"), actorUserId: actor.userId, yardId };

    return this.repository.runYardChangeUnit(input, async (unit) => {
      const current = unit.workOrder;
      if (!current) throw workOrderNotFoundError();
      const reach = unit.reach ?? (await this.references.resolveCreationReach?.({ tenantId: actor.tenantId, userId: actor.userId }));
      const currentYardId = current.yard?.id ?? null;
      if (reach && !(currentYardId ? canAccessRequiredYard(reach, currentYardId) : reach.organizationWide)) {
        throw workOrderNotFoundError(); // OS-PATIO-F3:alcance-atual
      }
      if (currentYardId !== expected) {
        // O JOIN da trava pode ter começado antes da troca concorrente. Relê após obter a trava para pegar o nome do pátio atual.
        const latest = current.yard ? await unit.read() : undefined;
        return { kind: "yard_changed", currentYard: current.yard ? { id: current.yard.id, name: latest?.yardName ?? current.yard.name } : null };
      } // OS-PATIO-F3:esperado
      if (currentYardId === yardId) return { kind: "ok", workOrder: await unit.read(), changed: false }; // OS-PATIO-F3:mesmo
      if (unit.newYardRefusal) throw unit.newYardRefusal; // OS-PATIO-F3:alcance-novo
      if (!unit.reach && reach && !canAccessRequiredYard(reach, yardId)) throw yardNotAvailableError();
      if (currentYardId) {
        if (!reason) throw yardChangeReasonError(); // OS-PATIO-F3:motivo
        if (WORK_ORDER_TERMINAL_STATUSES.includes(current.status)) throw yardChangeClosedError(); // OS-PATIO-F3:encerrada
      }
      const workOrder = await unit.write({ fromYardId: currentYardId, toYardId: yardId, ...(reason ? { reason } : {}), audit });
      return { kind: "ok", workOrder, changed: true };
    });
  }

  /** F3 — "vê a empresa inteira" é a mesma conta da criação. Em memória não há alcance gravado: só o papel de campo fica de fora. */
  private async assertMayListYardPending(actor: WorkOrderActorContext): Promise<void> {
    if (actorMutatesAssignedOnly(actor)) throw yardFilterForbiddenError();
    const resolver = this.references.resolveCreationReach;
    const wholeCompany = resolver
      ? (await resolver({ tenantId: actor.tenantId, userId: actor.userId })).organizationWide // OS-PATIO-F3:filtro
      : env.CORE_SAAS_PERSISTENCE !== "prisma" && !actorReadsAssignedOnly(actor);
    if (!wholeCompany) throw yardFilterForbiddenError();
  }

  async update(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord): Promise<WorkOrder> {
    if ("status" in body) {
      throw new WorkOrderError(400, "WORK_ORDER_INVALID", "status_endpoint_required", "Use the status endpoint to change work order status.");
    }

    // Ω3F-2a — reusa o current (tipo IMUTÁVEL pós-create): a regra de destino no update lê o
    // service_catalog_id PERSISTIDO, nunca um do corpo (update não aceita troca de tipo).
    const current = await this.getForMutation(actor, workOrderId);
    await this.assertVehicleNotManagedByDispatch(actor, current.id, body);

    // B-O6R-07a (§3.3) — a porta acima já cobrou o escopo por objeto, antes de QUALQUER parse ou escrita.

    // CHECKLIST P1 PR-04c-A — o conjunto de vistorias no UPDATE.
    //
    // O que NÃO acontece aqui, e é o coração do sticky: mudar `customerId` ou `serviceCatalogId` NUNCA
    // re-resolve as vistorias (ponto 4 da decisão do dono, verbatim). Não há chamada à resolução neste método —
    // de propósito, e é isto que a suíte prova.
    //
    // O parse é PURO (nenhuma escrita): fica cedo para o 400 de corpo contraditório continuar acontecendo antes
    // de qualquer efeito. A APLICAÇÃO da seleção fica lá embaixo, depois de TODAS as validações (P3 da
    // verificação): validação que recusa não pode acontecer com a junção já reescrita.
    const checklistSelection = parseChecklistSetSelection(body);

    const destination = this.parseDestination(body);
    const suppliedDetails = parseServiceDetails(body.service_details ?? body.serviceDetails);
    // B-SAN3-26 (C26-06) — a checagem de campo considera o corpo enviado, inclusive placa omitida.
    this.assertCheckinReferenceUnchangedByField(actor, current, suppliedDetails);
    const storedDeclaration = current.serviceDetails?.is_vehicle;
    const serviceDetails = suppliedDetails && typeof storedDeclaration === "boolean"
      ? validateWorkOrderVehicleDetails({ ...current.serviceDetails, ...suppliedDetails }, storedDeclaration)
      : suppliedDetails;

    // Ω3F-2a (J-Ω3F-2 critico, furos #2/#2b) — a regra de destino no update SÓ se aplica quando o corpo
    // TOCA destino: edição parcial de OS legada/sem-destino (ex.: só o título) NÃO trava. Quando toca,
    // o destino efetivo é o MERGE por-campo (campo tocado = corpo; não-tocado = persistido), então
    // limpar só o endereço de uma OS com destino por coordenada não apaga o pin nem dispara o 422.
    if (bodyMentionsDestination(body)) {
      await this.assertDestinationForType(
        actor,
        current.serviceCatalogId,
        hasDestination(mergeDestination(current, body, destination)),
      );
    }

    const input: UpdateWorkOrderInput = {
      tenantId: actor.tenantId,
      workOrderId: parseRequiredUuid(workOrderId, "workOrderId"),
      title: body.title === undefined ? undefined : assertNonEmptyString(body.title, "title"),
      description: optionalString(body.description),
      customerName: optionalString(body.customerName),
      customerDocument: optionalString(body.customerDocument),
      customerPhone: optionalString(body.customerPhone),
      serviceAddress: optionalString(body.serviceAddress),
      serviceCity: optionalString(body.serviceCity),
      serviceState: optionalString(body.serviceState),
      serviceZipCode: optionalString(body.serviceZipCode),
      serviceLatitude: parseOptionalCoordinate(body.serviceLatitude, "serviceLatitude", -90, 90),
      serviceLongitude: parseOptionalCoordinate(body.serviceLongitude, "serviceLongitude", -180, 180),
      destinationAddress: destination.destinationAddress,
      destinationCity: destination.destinationCity,
      destinationState: destination.destinationState,
      destinationZipCode: destination.destinationZipCode,
      destinationLatitude: destination.destinationLatitude,
      destinationLongitude: destination.destinationLongitude,
      serviceDetails,
      priority: body.priority === undefined ? undefined : parseWorkOrderPriority(body.priority),
      // CHECKLIST P1 PR-04c-A — `checklist_id` NÃO é mais escrito por aqui: quem o escreve é o recálculo do
      // espelho, dentro da transação que mexeu na junção (acima). Dois escritores da mesma coluna é como o
      // espelho e o conjunto passariam a discordar.
      scheduledFor: parseOptionalDate(body.scheduledFor, "scheduledFor"),
      // M-7 (J-MAPAS-8) — prazo de SLA pela trilha de update padrão (espelho de scheduledFor).
      slaDueAt: parseOptionalDate(body.slaDueAt, "slaDueAt"),
      updatedBy: actor.userId,
    };

    // P3 da verificação (perda de dados em requisição RECUSADA) — a escrita da junção roda SÓ AQUI, depois de o
    // corpo INTEIRO ter validado (título, prioridade, datas, coordenadas, destino). Antes, um update com
    // prioridade inválida devolvia 400 já tendo destruído o conjunto: o cliente lia "nada mudou" e a vistoria
    // tinha sumido. Antes deste PR tudo viajava numa transação só; a ordem das linhas é o que restaura isso.
    await this.applyChecklistSelectionOnUpdate(actor, current, checklistSelection);

    const updated = await this.repository.update(input);

    if (!updated) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    await this.repository.createEvent({
      tenantId: actor.tenantId,
      workOrderId: updated.id,
      eventType: "work_order_updated",
      actorUserId: actor.userId,
      message: "Ordem de servico atualizada.",
      metadata: {
        code: updated.code,
        changedFields: Object.keys(body).filter((key) => body[key] !== undefined),
      },
    });

    return updated;
  }

  /**
   * CHECKLIST P1 PR-04c-A (corrigido pela verificação — P1 BLOQUEANTE) — o conjunto no UPDATE:
   *
   *  · `absent`   ⇒ junção INTOCADA (o sticky vive aqui: nada re-resolve);
   *  · `legacy`   ⇒ ALTA 7a. Com 2+ vistorias vivas devolve 409 e manda usar o endpoint de vistorias: um id só
   *                 não expressa um conjunto, e deixá-lo passar apagaria a segunda vistoria em silêncio — o
   *                 sumiço que a revisão adversarial mediu. Com ≤1 (que é o caso de 100% das ordens de hoje) o
   *                 campo antigo REESCREVE a primária, preservando integralmente o comportamento atual;
   *  · `explicit` ⇒ 409 SEMPRE. O update genérico roda sob `work_orders:update` — permissão que o técnico de
   *                 campo TEM — enquanto a rota dedicada exige `field_dispatch:create` exatamente para quem
   *                 está em campo não redefinir a própria prova. A verificação provou por HTTP que aceitar
   *                 `checklists[]` aqui anulava esse gate: o guincheiro apagava a vistoria de entrega (a que
   *                 alimenta a comparação coleta×entrega, prova jurídica do estado do veículo) e zerava o
   *                 conjunto com `checklists: null` — sem a trava da exigência contratada e sem motivo. Porta
   *                 única: o conjunto explícito vive SÓ na criação e no endpoint de vistorias.
   */
  private async applyChecklistSelectionOnUpdate(
    actor: WorkOrderActorContext,
    current: WorkOrder,
    selection: ChecklistSetSelection,
  ): Promise<void> {
    if (selection.kind === "absent") return;

    if (selection.kind === "explicit") {
      // 409 SEMPRE, com o mesmo status/código/razão do campo legado com 2+ linhas. Mensagem PRÓPRIA porque a da
      // fábrica afirma "esta ordem tem mais de uma vistoria", e esta porta fecha independentemente do tamanho do
      // conjunto — afirmar a condição errada seria mentir para quem lê o erro.
      throw new WorkOrderError(
        409,
        "WORK_ORDER_CHECKLIST_SET_REQUIRES_ENDPOINT",
        "checklist_set_requires_endpoint",
        "Para alterar as vistorias desta ordem de serviço, use o endpoint de vistorias.",
      );
    }

    const links = await this.repository.listChecklists(actor.tenantId, current.id);
    const effective = effectiveChecklistSet(current, links);

    if (effective.length >= 2) {
      throw workOrderChecklistSetRequiresEndpointError();
    }

    // O campo antigo NÃO ganha a trava de vistoria-já-enviada nem a exigência de modelo publicado: hoje ele
    // troca o checklist de uma ordem já despachada (há teste mergeado que exerce exatamente isso) e aceita
    // qualquer id. Apertar por aqui quebraria integrações e ordens em voo sem que ninguém tivesse pedido —
    // o lugar do rigor é o endpoint novo, que nasce com ele. Resíduo registrado, não esquecido.
    await this.rewriteChecklistSet(actor, current, [{ checklistId: selection.checklistId, role: "generic" }], effective, {
      enforceRunGuard: false,
    });
  }

  /**
   * Leva o conjunto vivo ao estado declarado por DIFERENÇA, não por "apaga tudo e regrava".
   *
   * A linha que continua no conjunto é PRESERVADA — com a regra que a explica, o `order_index` e o snapshot
   * congelado. Regravá-la transformaria uma vistoria `resolved` em `manual`, apagaria a proveniência e jogaria
   * fora o formulário que o despacho congelou, tudo isso sem nenhum ganho.
   *
   * P1 da verificação — com a porta `explicit` do update fechada, o ÚNICO chamador hoje é o campo legado
   * `checklistId` (`desired` de UMA linha, `enforceRunGuard: false`). Os ramos de limpeza e do run-guard ficam:
   * são o contrato completo da reescrita, e é neles que qualquer porta futura de substituição já encontra as
   * travas prontas em vez de reinventá-las sem elas.
   */
  private async rewriteChecklistSet(
    actor: WorkOrderActorContext,
    current: WorkOrder,
    desired: readonly ChecklistSelectionItem[],
    effective: readonly { readonly checklistId: string; readonly role: WorkOrderChecklistRole; readonly ruleId?: string }[],
    options: { readonly enforceRunGuard: boolean },
  ): Promise<void> {
    const desiredKeys = new Set(desired.map((item) => checklistPhaseKey(item)));
    const removals = effective.filter((line) => !desiredKeys.has(checklistPhaseKey(line)));
    const additions = desired.filter(
      (item) => !effective.some((line) => checklistPhaseKey(line) === checklistPhaseKey(item)),
    );

    if (removals.length === 0 && additions.length === 0) return;

    if (options.enforceRunGuard) {
      for (const line of removals) {
        await this.assertChecklistNotDispatched(actor, current.id, line);
      }
    }

    const clearing = desired.length === 0;
    const result = await this.repository.applyChecklists({
      tenantId: actor.tenantId,
      workOrderId: current.id,
      actorUserId: actor.userId,
      removeAll: clearing,
      remove: clearing ? undefined : removals.map((line) => ({ checklistId: line.checklistId, role: line.role })),
      add: additions.map((item, index) => ({
        checklistId: item.checklistId,
        role: item.role,
        source: "manual" as const,
        orderIndex: index,
        addedBy: actor.userId,
      })),
      appendAfterExisting: true,
    });

    if (!result) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    await this.recordChecklistSetEvents(actor, result, { cleared: clearing });
  }

  /**
   * CHECKLIST P1 PR-04c-A (§10) — O AJUSTE DO OPERADOR, antes de a ordem ir a campo.
   *
   * É a válvula humana do sticky: a regra decide, e quem despacha corrige o caso concreto. O que ele pode:
   * acrescentar vistoria publicada e retirar vistoria — INCLUSIVE a que veio de regra (é o pedido do dono).
   * O que ele não pode: retirar vistoria já enviada ao técnico (409 — ela pode estar sendo respondida em campo
   * e é prova; o caminho é a reabertura), mexer em ordem já encerrada, duplicar o par modelo+etapa, ou retirar
   * sem motivo. Toda retirada vira linha na timeline que o guincheiro vê.
   */
  async adjustChecklists(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord) {
    const current = await this.getForMutation(actor, workOrderId);

    // §10.2.6 — ordem encerrada (concluída/cancelada/recusada) não ajusta vistoria: o conjunto dela já é
    // histórico, e histórico não se reescreve.
    if (WORK_ORDER_STATUS_TRANSITIONS[current.status].length === 0) {
      throw workOrderChecklistTerminalError();
    }

    const { add, remove } = parseChecklistAdjustment(body);
    assertNoRepeatedChecklistPhase(add);

    const links = await this.repository.listChecklists(actor.tenantId, current.id);
    const effective = effectiveChecklistSet(current, links);
    const removalKeys = new Set(remove.map((item) => checklistPhaseKey(item)));

    // Duplicata só conta contra as linhas que SOBREVIVEM a esta chamada: trocar a etapa de uma vistoria
    // (retirar coleta + incluir entrega do mesmo modelo) é um ajuste legítimo numa requisição só.
    for (const item of add) {
      const key = checklistPhaseKey(item);
      if (effective.some((line) => checklistPhaseKey(line) === key) && !removalKeys.has(key)) {
        throw workOrderChecklistDuplicateError();
      }
    }
    await this.assertChecklistsArePublished(actor, add.map((item) => item.checklistId));
    // Emenda 2.2 — a coleta não entra depois do envio, com ou sem vistoria congelada: `dispatched` (o despacho) OU o
    // conjunto congelado. Sem a referência montada, a guarda degrada para só o congelado, como as demais referências.
    const dispatched = add.some((item) => item.role === "collection") && (await this.references.hasDispatchForWorkOrder?.(actor, { workOrderId: current.id })) === true;
    if (add.some((item) => item.role === "collection") && (dispatched || isChecklistSetFrozen(current, links)) && !effective.some((line) => line.role === "collection" && !removalKeys.has(checklistPhaseKey(line)))) {
      throw workOrderChecklistCollectionAfterDispatchError();
    }

    const customerScopedKeys = new Set<string>();
    for (const item of remove) {
      const line = effective.find((candidate) => checklistPhaseKey(candidate) === checklistPhaseKey(item));
      if (!line) {
        throw workOrderChecklistLinkNotFoundError();
      }
      await this.assertChecklistNotDispatched(actor, current.id, line);
      if (await this.isCustomerScopedRemoval(actor, line, item)) {
        customerScopedKeys.add(checklistPhaseKey(line));
      }
    }

    const result = await this.repository.applyChecklists({
      tenantId: actor.tenantId,
      workOrderId: current.id,
      actorUserId: actor.userId,
      remove: remove.map((item) => ({ checklistId: item.checklistId, role: item.role, reason: item.reason })),
      add: add.map((item, index) => ({
        checklistId: item.checklistId,
        role: item.role,
        source: "manual" as const,
        orderIndex: index,
        addedBy: actor.userId,
      })),
      // BLOQ 3 — a vistoria acrescentada entra no FIM da fila: ela nunca desloca a primária que o despacho
      // congelou, então o campo nunca recebe um formulário que o freeze não viu.
      appendAfterExisting: true,
    });

    if (!result) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    await this.recordChecklistSetEvents(actor, result, { cleared: false, customerScopedKeys });

    return {
      workOrder: result.workOrder,
      checklists: effectiveChecklistSet(result.workOrder, result.links),
      removed: result.removed,
      added: result.added,
    };
  }

  // B-SAN3-14 (R-A4, R-R2-03) — a OS tem vistoria de entrega em aberto? Leitura que falha conta como "em aberto": uma
  // resposta não confiável não pode virar "pode concluir" (e, com 422, a recusa transitória se resolve no passe seguinte).
  private async hasOpenDeliveryChecklistRun(actor: WorkOrderActorContext, workOrder: WorkOrder): Promise<boolean> {
    const resolver = this.references.listChecklistRunPhases;
    if (!resolver) return false;

    try {
      const runs = await resolver(actor, workOrder.id);
      return runs.some((run) => run.role === "delivery" && DELIVERY_BLOCKING_RUN_STATUSES.includes(run.status));
    } catch {
      return true;
    }
  }

  // B-APP-PONTA-A-PONTA FP-3 — a OS tem coleta concluída? Sem a porta montada ou com a leitura falhando, a resposta é
  // "não": a recusa é 422 e a mesma ação volta no passe seguinte do app.
  private async hasConcludedCollectionRun(actor: WorkOrderActorContext, workOrder: WorkOrder): Promise<boolean> {
    try {
      const runs = await this.references.listChecklistRunPhases?.(actor, workOrder.id);
      return (runs ?? []).some((run) => COLLECTION_RUN_ROLES.includes(run.role) && CONCLUDED_RUN_STATUSES.includes(run.status));
    } catch {
      return false;
    }
  }

  // §10.2.5 — pré-check da vistoria já ENVIADA ao técnico. Sem o porto montado a trava não existe (degrada
  // como as demais referências opcionais) — e é por isso que a suíte a exercita com o porto ligado.
  private async assertChecklistNotDispatched(
    actor: WorkOrderActorContext,
    workOrderId: string,
    line: { readonly checklistId: string; readonly role: WorkOrderChecklistRole },
  ): Promise<void> {
    const resolver = this.references.hasProvisionedChecklistRun;
    if (!resolver) return;

    if (await resolver(actor, { workOrderId, checklistId: line.checklistId, role: line.role })) {
      throw workOrderChecklistAlreadyDispatchedError();
    }
  }

  // §10.2.9 (ALTA 8) — vistoria exigida pelo CONTRATO de um cliente nomeado só sai com confirmação distinta.
  // Devolve se a linha é de escopo-cliente, para a auditoria registrar o FATO (`ruleCustomerScoped: true`) sem
  // jamais carregar o id do cliente (§2.8).
  private async isCustomerScopedRemoval(
    actor: WorkOrderActorContext,
    line: { readonly ruleId?: string },
    removal: ChecklistAdjustmentRemoval,
  ): Promise<boolean> {
    if (!line.ruleId) return false;

    const resolver = this.references.isApplicabilityRuleCustomerScoped;
    if (!resolver) return false;

    const customerScoped = await resolver(actor, line.ruleId);
    if (customerScoped && !removal.confirmCustomerScoped) {
      throw workOrderChecklistCustomerScopedConfirmationError();
    }

    return customerScoped;
  }

  /**
   * A HISTÓRIA do conjunto, na timeline da própria ordem — e ela chega ao guincheiro sem uma linha de Dart: o
   * app busca a timeline remota e já renderiza a mensagem. Sem isto, "o operador ajusta no envio" seria uma
   * promessa que o campo não tem como auditar.
   *
   * §2.8 — a metadata carrega só o que a operação precisa (modelo, etapa, proveniência, rótulo). NUNCA
   * `tenant_id`, nunca o snapshot, e nunca o id do cliente da regra: dele vai apenas o FATO de a exigência ser
   * contratual (`ruleCustomerScoped`).
   */
  private async recordChecklistSetEvents(
    actor: WorkOrderActorContext,
    result: { readonly workOrder: WorkOrder; readonly removed: readonly WorkOrderChecklistLink[]; readonly added: readonly WorkOrderChecklistLink[] },
    options: { readonly cleared: boolean; readonly customerScopedKeys?: ReadonlySet<string> },
  ): Promise<void> {
    if (options.cleared && result.removed.length > 0) {
      await this.repository.createEvent({
        tenantId: actor.tenantId,
        workOrderId: result.workOrder.id,
        eventType: "work_order_checklists_cleared",
        actorUserId: actor.userId,
        message: "As vistorias desta ordem de serviço foram retiradas.",
        metadata: { removedCount: result.removed.length },
      });
      return;
    }

    for (const link of result.added) {
      const label = await this.resolveChecklistLabel(actor, link.checklistId);
      await this.repository.createEvent({
        tenantId: actor.tenantId,
        workOrderId: result.workOrder.id,
        eventType: "work_order_checklist_added",
        actorUserId: actor.userId,
        message: label
          ? `Vistoria "${label}" incluída nesta ordem de serviço.`
          : "Uma vistoria foi incluída nesta ordem de serviço.",
        metadata: checklistEventMetadata(link, label, false),
      });
    }

    for (const link of result.removed) {
      const label = await this.resolveChecklistLabel(actor, link.checklistId);
      const customerScoped = options.customerScopedKeys?.has(checklistPhaseKey(link)) ?? false;
      const subject = label ? `Vistoria "${label}"` : "Uma vistoria";
      await this.repository.createEvent({
        tenantId: actor.tenantId,
        workOrderId: result.workOrder.id,
        eventType: "work_order_checklist_removed",
        actorUserId: actor.userId,
        // O motivo entra na MENSAGEM (texto que o operador digitou, visível na timeline sob RBAC) — mesmo
        // tratamento que o cancelamento da ordem já dá ao motivo. A auditoria da requisição não o carrega.
        message: link.removedReason
          ? `${subject} foi retirada desta ordem de serviço pelo escritório. Motivo: ${link.removedReason}`
          : `${subject} foi retirada desta ordem de serviço pelo escritório.`,
        metadata: checklistEventMetadata(link, label, customerScoped),
      });
    }
  }

  private async resolveChecklistLabel(actor: WorkOrderActorContext, checklistId: string): Promise<string | null> {
    const resolver = this.references.resolveChecklistLabel;
    if (!resolver) return null;

    try {
      return await resolver(actor, checklistId);
    } catch {
      // Rótulo é enfeite da mensagem; nunca pode derrubar o ajuste nem inventar um nome (D-007).
      return null;
    }
  }

  /**
   * Ω3F-7a — quilometragem (km) da OS. FONTE ÚNICA usada pela base (PATCH /:id/mileage, source="base")
   * E pelo app (fila offline `work_order.mileage`, source="app"). Contrato:
   *  · 404 inexistente/cross-tenant (via get());
   *  · aceita snake (mileage_start/mileage_end) e camel; cada km é decimal OPCIONAL >= 0 (400
   *    invalid_mileage em negativo/NaN/não-número);
   *  · MERGE por-campo — o valor efetivo de cada km = o do corpo se presente, senão o persistido; assim o
   *    app pode mandar só o inicial e, depois, só o final;
   *  · 422 invalid_mileage_range quando AMBOS os efetivos existem e o final < inicial;
   *  · persiste só os km fornecidos + mileageSource=source; se source="base" também mileageCorrectedAt=agora;
   *  · grava o evento de timeline `work_order_mileage_updated` com metadata CURADA (§2.8: source + km,
   *    sem tenant/segredo).
   * A permissão vive em CADA caller (não aqui): a correção da base (PATCH) exige a permissão DEDICADA
   * `work_orders:mileage_correct` (só o escritório a tem); a fila do app exige `work_orders:status` (o campo
   * a tem). O `source` é decidido pelo SERVIDOR (parâmetro), nunca pelo corpo — o app não vira 'base'.
   */
  async setMileage(
    actor: WorkOrderActorContext,
    workOrderId: string,
    body: RawRecord,
    source: "app" | "base",
  ): Promise<WorkOrder> {
    // B-O6R-07c-a — escopo por objeto ANTES de ler a km: o técnico só lança km na OS dele. A semântica é a do
    // status pelo mesmo sync (`work_order.status_change`, já guardado pelo 07a).
    const current = await this.getForMutation(actor, workOrderId);

    const mileageStart = parseOptionalMileage(body.mileage_start ?? body.mileageStart, "mileageStart");
    const mileageEnd = parseOptionalMileage(body.mileage_end ?? body.mileageEnd, "mileageEnd");

    // FURO 2 (critico J-Ω3F-7A): corpo SEM nenhum km não pode mutar a OS — antes, `{}` reescrevia
    // mileage_source='base' + carimbava mileage_corrected_at + emitia evento/auditoria FANTASMA (uma
    // "correção" que não corrigiu nada). Exige ≥1 km → 400 mileage_required.
    if (mileageStart === undefined && mileageEnd === undefined) {
      throw new WorkOrderError(400, "WORK_ORDER_INVALID", "mileage_required", "At least one of mileageStart or mileageEnd is required.");
    }

    // Merge por-campo: km efetivo = corpo (se veio) senão o persistido. `0` é valor válido, então ??
    // (que só cai no persistido em null/undefined) é o operador certo aqui — não `||`.
    const effectiveStart = mileageStart ?? current.mileageStart;
    const effectiveEnd = mileageEnd ?? current.mileageEnd;

    if (effectiveStart !== undefined && effectiveEnd !== undefined && effectiveEnd < effectiveStart) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_UNPROCESSABLE",
        "invalid_mileage_range",
        "mileageEnd must be greater than or equal to mileageStart.",
      );
    }

    const updated = await this.repository.update({
      tenantId: actor.tenantId,
      workOrderId: parseRequiredUuid(workOrderId, "workOrderId"),
      // Só os km FORNECIDOS vão ao banco (compactRecord/definedFields descartam undefined): o merge
      // por-campo preserva o que já estava lá.
      ...(mileageStart !== undefined ? { mileageStart } : {}),
      ...(mileageEnd !== undefined ? { mileageEnd } : {}),
      mileageSource: source,
      ...(source === "base" ? { mileageCorrectedAt: new Date() } : {}),
      updatedBy: actor.userId,
    });

    // Corrida: RETURNING vazio (inexistente/cross-tenant entre o get e o update) → 404, nunca 500.
    if (!updated) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    await this.repository.createEvent({
      tenantId: actor.tenantId,
      workOrderId: updated.id,
      eventType: "work_order_mileage_updated",
      actorUserId: actor.userId,
      message: "Quilometragem da ordem de servico atualizada.",
      // Metadata CURADA (§2.8): origem + km efetivos. Sem tenant_id, sem segredo/PII.
      metadata: {
        source,
        mileageStart: updated.mileageStart ?? null,
        mileageEnd: updated.mileageEnd ?? null,
      },
    });

    return updated;
  }

  /**
   * B-SAN3-16 (item 5, P2 e P3) — o pedido do técnico que chega pela fila do app: "pedir aprovação"
   * (`approval_request`) ou "não consegui iniciar" (`unable_to_start`). Espelho de `setMileage`. A ordem é a da
   * Emenda 1 do plano (CRIT16-01) com a Emenda 1.1 (§2.4) e as Emendas 1.3 e 1.3.1 (DUP-580-CONCORRENTE):
   *  1. a permissão da ação vive no caller (o lote do app), como na km;
   *  2. escopo por objeto ANTES de ler o corpo (`getForMutation`): OS inexistente ou de outra organização → 404, sem
   *     diferença; quem nunca foi técnico dela → 403 `not_assigned_to_actor`; ex-técnico → a marca do 07c-b1 (conflito
   *     no lote). Validar antes do escopo quebraria o laço G do 07c (F-S13). Esta leitura serve à permissão e ao
   *     escopo, e NÃO decide a regra da OS terminal (E13-01);
   *  3. a UNIDADE do pedido (`runFieldRequestUnit`): a trava exclusiva da OS, com a situação e a atribuição relidas.
   *     Para quem só escreve na própria OS, a atribuição relida tem de casar com o ator, inclusive no reenvio.
   *     Os passos 4 a 8 rodam na mesma transação: dois envios simultâneos da mesma ação serializam, e o 2º relê a linha
   *     do tempo depois do commit do 1º. OS que sumiu entre o passo 2 e a trava → 404 (E13-04);
   *  4. repetição durável: a linha do tempo da OS (lida na organização do ator) já tem evento do MESMO tipo, do MESMO
   *     ator e com o MESMO `client_action_id` → `created: false`. Não valida, não confere a OS terminal, não grava e não
   *     chama a fila de Aprovações (o pedido já decidido não renasce, CRIT16-03). Vale o primeiro conteúdo gravado;
   *  5. validação (400 `required_field`, `invalid_urgency`, `field_too_long`);
   *  6. OS terminal → 422 `work_order_closed`, sobre a situação RELIDA sob a trava (E13-01);
   *  7. só o pedido de aprovação: a fila de Aprovações PRIMEIRO, pelo efeito do caller (este serviço não importa a
   *     fila), com a trava tomada, e a fila é a DA UNIDADE (`unit.approvals`). Em banco, ela grava na MESMA transação
   *     do evento (item 67, Emenda 3): se a fila, o evento ou o commit falham, nada fica, e o reenvio grava os dois.
   *     Em memória, não há rollback: se ela grava e o evento falha depois, a pendência fica sem evento, e o reenvio se
   *     corrige (não acha o evento, recebe a MESMA pendência pela chave determinística e grava o evento; o limite
   *     E13-03);
   *  8. o evento, com metadados por lista fechada (§2.8: o ator vem do token, nunca do corpo) e o `approval_id`.
   * O status da OS NÃO muda. Devolve também quem atribuiu a OS por último (o destinatário do aviso do "não iniciou",
   * P8) e o motivo como ficou gravado (rotulado).
   *
   * B-APP-PONTA-A-PONTA FP-3 — a chegada ao pátio (`yard_arrival`) usa o mesmo caminho: sem motivo e sem aprovação, e com
   * a coleta concluída como condição. As vistorias são lidas ANTES da unidade, para não abrir outra conexão com a trava
   * tomada; a condição só é cobrada depois da repetição durável. A atribuição é conferida antes e DE NOVO sob a trava.
   */
  async recordFieldRequest(
    actor: WorkOrderActorContext,
    workOrderId: string,
    kind: FieldRequestKind,
    body: RawRecord,
    clientActionId: string,
    effects: FieldRequestEffects = {},
  ): Promise<FieldRequestOutcome> {
    const { workOrder: target, assignedAs: mutationAssignment } = await this.getForMutationWithAssignment(actor, workOrderId);
    // B-APP-PONTA-A-PONTA FP-3 — a chegada ao pátio é só do técnico da OS: nem a gestão, que altera a OS, registra por ele.
    const assignedAs = mutationAssignment ?? (kind === "yard_arrival" ? await this.assertActorIsAssigned(actor, target) : undefined);
    const eventType = FIELD_REQUEST_EVENT_TYPES[kind];
    const collectionConcluded = kind !== "yard_arrival" || (await this.hasConcludedCollectionRun(actor, target));
    const outcome = await this.repository.runFieldRequestUnit(
      actor.tenantId,
      target.id,
      async (unit): Promise<FieldRequestOutcome> => {
        const timeline = await unit.listTimeline();
        const recorded = timeline.find(
          (event) =>
            event.eventType === eventType &&
            event.actorUserId === actor.userId &&
            event.metadata.client_action_id === clientActionId,
        );
        // Usa a atribuição da unidade. O reenvio de chegada só confirma um evento existente, enquanto o de
        // impedimento ainda pode emitir um aviso. Por isso a exceção de repetição vale só para a chegada.
        if (assignedAs && (kind !== "yard_arrival" || recorded === undefined) && !matchesAssignedToActor(unit, assignedAs)) {
          throw workOrderNotAssignedError(true); // FP-3:atribuicao-sob-trava
        }

        const dispatcherUserId = kind === "unable_to_start" ? lastAssignerOtherThan(timeline, actor) : undefined;
        if (recorded !== undefined) {
          return { workOrder: target, created: false, dispatcherUserId, reason: recordedReason(recorded) };
        }

        const parsed = parseFieldRequestBody(kind, body);
        if (WORK_ORDER_TERMINAL_STATUSES.includes(unit.status)) {
          throw new WorkOrderError(
            422,
            "WORK_ORDER_UNPROCESSABLE",
            "work_order_closed",
            "Esta OS já foi encerrada; o pedido não pode ser registrado.",
          );
        }

        if (!collectionConcluded) {
          throw new WorkOrderError(
            422,
            "WORK_ORDER_UNPROCESSABLE",
            "collection_checklist_pending",
            "Conclua a vistoria de coleta antes de registrar a chegada ao pátio.",
          );
        }

        const reason = parsed.kind === "yard_arrival" ? "" : parsed.reason;
        const approvalId = await effects.openApproval?.(target, reason, unit.approvals);
        await unit.createEvent({
          eventType,
          actorUserId: actor.userId,
          message: fieldRequestMessage(parsed),
          // Lista fechada (§2.8). `source` é decidido pelo servidor, como o `source="app"` da km.
          metadata:
            parsed.kind === "approval_request"
              ? {
                  source: FIELD_REQUEST_SOURCE,
                  client_action_id: clientActionId,
                  urgency: parsed.urgency,
                  ...(parsed.impact ? { impact: parsed.impact } : {}),
                  ...(parsed.requestedAt ? { requested_at: parsed.requestedAt } : {}),
                  ...(approvalId ? { approval_id: approvalId } : {}),
                }
              : {
                  source: FIELD_REQUEST_SOURCE,
                  client_action_id: clientActionId,
                  ...(parsed.kind === "unable_to_start" ? { reason: parsed.reason } : {}),
                  ...(parsed.kind === "unable_to_start" && parsed.note ? { note: parsed.note } : {}),
                  ...(parsed.occurredAt ? { occurred_at: parsed.occurredAt } : {}),
                },
        });

        return { workOrder: target, created: true, dispatcherUserId, reason };
      },
    );
    // E13-04 — a OS sumiu entre o `getForMutation` e a trava (ou não é desta organização, sob RLS): 404, como o
    // cancelamento.
    if (!outcome) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }
    return outcome;
  }

  /** P01: the caller owns the dispatch transaction; never opens another one. */
  async acceptFromDispatch(
    actor: WorkOrderActorContext,
    workOrderId: string,
    dispatchId: string,
    repository: Pick<WorkOrderRepository, "findById" | "findActorOperatorProfileId" | "changeStatus" | "createEvent"> = this.repository,
    options?: { readonly preserveStatus: boolean },
  ): Promise<void> {
    const current = await repository.findById(actor.tenantId, workOrderId);
    const operatorProfileId = repository.findActorOperatorProfileId
      ? await repository.findActorOperatorProfileId(actor.tenantId, actor.userId)
      : await this.references.resolveActorOperatorProfileId?.(actor);
    if (!current || !matchesAssignedToActor(current, { userId: actor.userId, operatorProfileId })) {
      throw new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "assignment_changed_pending_review", "The work order is no longer assigned to this technician.");
    }
    const acceptance = DISPATCH_ACCEPTANCE_BY_STATUS[current.status];
    if (acceptance === "refuse") {
      throw new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "invalid_status_transition", `Cannot transition work order from ${current.status} to accepted.`);
    }
    if (acceptance === "preserve" || options?.preserveStatus) return;
    assertStatusTransition(current.status, "accepted");
    const updated = await repository.changeStatus({
      tenantId: actor.tenantId, workOrderId, expectedStatus: current.status, status: "accepted", expectedAssignedOperatorId: current.assignedOperatorId,
      actorUserId: actor.userId, message: "Ordem de serviço aceita pelo técnico.",
      statusEvent: {
        tenantId: actor.tenantId, workOrderId, eventType: "work_order_status_changed",
        fromStatus: current.status, toStatus: "accepted", actorUserId: actor.userId,
        message: "Ordem de serviço aceita pelo técnico.", metadata: { source: "field_dispatch", dispatchId },
      },
    });
    if (!updated) throw new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "assignment_changed_pending_review", "The work order changed; reload and try again.");
  }

  async changeStatus(
    actor: WorkOrderActorContext,
    workOrderId: string,
    body: RawRecord,
    // B-SAN3-26 — a porta por onde o pedido chegou. Só a rota HTTP de status passa `http_status_route` (a base marca
    // "No local" sem os dígitos só por ela); a fila passa `mobile_sync`. Sem o parâmetro: `internal`, estrita.
    options?: { readonly entry?: CheckinEntry },
  ): Promise<WorkOrder> {
    const { workOrder } = await this.changeStatusWithOutcome(actor, workOrderId, body, options);
    return workOrder;
  }

  async changeStatusWithOutcome(
    actor: WorkOrderActorContext,
    workOrderId: string,
    body: RawRecord,
    options?: { readonly entry?: CheckinEntry },
  ): Promise<{ workOrder: WorkOrder; status: "accepted" | "already_applied" }> {
    const current = await this.getForMutation(actor, workOrderId);

    // B-O6R-07a (§3.3) — a porta acima já cobrou o escopo por objeto, como no update. Este é também o caminho da FILA OFFLINE do mobile
    // (`work_order.status_change` em mobile-work-order-sync.ts chama este método), então o técnico não
    // contorna o escopo por objeto sincronizando em vez de chamar a rota.

    const nextStatus = parseWorkOrderStatus(body.status);
    const cancellationReason = optionalString(body.cancellationReason) ?? optionalString(body.reason);

    // P-Ω3F6-STATUS-BYPASS FECHADO — o cancelamento NÃO acontece mais por esta rota legada. Antes, quem tinha
    // `work_orders:cancel` (manager/tenant_admin/super_admin) ainda cancelava por aqui SEM gravar a decisão
    // financeira (coluna NULL, itens intactos), contornando o gate do POST /cancel — dívida IRREPARÁVEL via API
    // (a OS já cancelada não aceita /cancel depois). Agora `status=cancelled` neste endpoint é RECUSADO para
    // TODOS (422) e redireciona ao único caminho que exige a decisão. A fila offline do mobile chama este mesmo
    // método → tecnico de campo deixa de cancelar por sync (defensável: campo não arbitra cobrança). O CHECK
    // `cancelled ⇒ decisão ∈ {keep,keep_unpaid,zero}` (migration) e o assertion InMemory travam a invariante nos
    // dois lados. A corrida cancel × escrita de item fechou no B-SAN3-23 (a unidade do `cancel`, sob a trava da OS).
    if (nextStatus === "cancelled") {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_UNPROCESSABLE",
        "cancel_via_status_forbidden",
        "Cancelling a work order requires a financial decision; use POST /work-orders/:id/cancel.",
      );
    }

    const mayRecover = async (order: WorkOrder) => nextStatus === "on_route" && order.status === "assigned"
      && order.assignedUserId === actor.userId
      && await this.repository.hasAcceptedDispatch(actor.tenantId, order.id, actor.userId);
    let recoverDispatchAcceptance = await mayRecover(current);
    assertStatusTransition(recoverDispatchAcceptance ? "accepted" : current.status, nextStatus);

    // B-SAN3-14 (R-A4) — a OS com vistoria de ENTREGA em aberto não conclui por nenhum caminho (console, app, sync):
    // sem isso, a entrega vazia iria para o dossiê de custódia, que é prova. Depois da transição, para a transição
    // inválida responder como antes. A OS sem execução de entrega (legada, Pergunta 2 = (a)) conclui como hoje.
    if (nextStatus === "completed" && (await this.hasOpenDeliveryChecklistRun(actor, current))) {
      throw new WorkOrderError(
        DELIVERY_CHECKLIST_PENDING_HTTP_STATUS,
        "WORK_ORDER_UNPROCESSABLE",
        "delivery_checklist_pending",
        "Conclua a vistoria de entrega antes de concluir a OS.",
      );
    }

    // B-SAN3-26 (item 53) — o "No local" exige o veredito de check-in, emitido num ponto só. A chave é o DESTINO:
    // `on_site → on_site` (que `assertStatusTransition` deixa passar) também é conferido.
    const entry = options?.entry ?? "internal";
    let checkin = await this.verifyCheckinForStatus(actor, current, nextStatus, body, entry);
    if (await this.isMobileCheckinReplay(actor, current, nextStatus, entry)) {
      return { workOrder: current, status: "already_applied" };
    }

    // B-SAN3-23 (P-23.4 + Emenda 1) — CAS sobre a situação validada; se casar 0, relê, revalida a MESMA operação
    // sobre a relida e regrava UMA vez (o precedente `FinancialTitleService.changeStatus`).
    // Junção com o B-SAN3-26 (Emenda 3): a escrita leva o veredito da OS que foi VALIDADA nesta passada, e a
    // mensagem sai dele. Em `on_site` ela é do servidor ("registrada pela base" só a base escreve, C26-05); nas
    // outras transições, a mensagem do cliente que imita essa marca é descartada (C1-A1, junta do PR #534).
    const statusInputBase = {
      tenantId: actor.tenantId,
      workOrderId: current.id,
      cancellationReason,
      actorUserId: actor.userId,
      // B-APROVACOES-DURAVEIS (item 67; plano §3.6) — toda conclusão, por qualquer porta (rota de status e fila do app
      // chamam este método), leva o pedido de validação para dentro da escrita; a 1ª gravação e a regravação depois da
      // releitura saem desta mesma montagem.
      ...(nextStatus === "completed" ? { approvalRequest: { requestedByUserId: actor.userId, pendingReason: "Ordem de servico concluida e pronta para validacao operacional." } } : {}), // B-APROV:pedido-do-servico
    };
    const statusEvent = (fromStatus: WorkOrderStatus, message: string, verdict: CheckinVerdict | undefined) => ({
      tenantId: actor.tenantId,
      workOrderId: current.id,
      eventType: statusEventType(nextStatus),
      fromStatus,
      toStatus: nextStatus,
      actorUserId: actor.userId,
      message,
      metadata: {
        cancellationReason,
        // §2.8 — só o modo do veredito entra no evento.
        ...(verdict ? { checkin: verdict.mode } : {}),
      },
    });
    const statusWrite = (verdict: CheckinVerdict | undefined, expectedStatus: WorkOrderStatus) => {
      const message = verdict
        ? checkinTimelineMessage(verdict)
        : withoutReservedOfficeMark(optionalString(body.message)) ?? defaultStatusMessage(nextStatus);
      return nextStatus === "on_site"
        ? {
            ...statusInputBase, message, expectedStatus, status: nextStatus,
            checkin: requireCheckinVerdict(verdict),
            checkinEvent: statusEvent(expectedStatus, message, verdict),
          }
        : { ...statusInputBase, message, expectedStatus, status: nextStatus, recoverDispatchAcceptance,
            statusEvent: statusEvent(recoverDispatchAcceptance ? "accepted" : expectedStatus, message, verdict) };
    };
    let fromStatus = current.status;
    let write = statusWrite(checkin, fromStatus);
    let updated = await this.repository.changeStatus(write);
    if (!updated) {
      const reread = await this.rereadAfterStatusMiss(actor, current.id); // B-SAN3-23:releitura-status
      recoverDispatchAcceptance = await mayRecover(reread);
      await this.revalidateStatusChange(actor, recoverDispatchAcceptance ? { ...reread, status: "accepted" } : reread, nextStatus); // B-SAN3-23:revalida-status
      // B-SAN3-14 (Emenda 3, E3.1) — a trava R-A4 da entrada, de novo e na mesma ordem, sobre a OS relida: entre a
      // 1ª leitura e a escrita pode ter nascido uma vistoria de entrega em aberto.
      if (nextStatus === "completed" && (await this.hasOpenDeliveryChecklistRun(actor, reread))) { // B-SAN3-14:trava-na-releitura
        throw new WorkOrderError(
          DELIVERY_CHECKLIST_PENDING_HTTP_STATUS,
          "WORK_ORDER_UNPROCESSABLE",
          "delivery_checklist_pending",
          "Conclua a vistoria de entrega antes de concluir a OS.",
        );
      }
      // Emenda 3, item 1 — o veredito é RECALCULADO sobre a OS relida, antes da regravação: a placa pode ter mudado.
      checkin = await this.verifyCheckinForStatus(actor, reread, nextStatus, body, entry); // B-SAN3-26:veredito-na-releitura
      if (await this.isMobileCheckinReplay(actor, reread, nextStatus, entry)) {
        return { workOrder: reread, status: "already_applied" };
      }
      fromStatus = reread.status;
      write = statusWrite(checkin, fromStatus);
      updated = await this.repository.changeStatus(write);
      if (!updated) throw await this.statusWriteMissError(actor, current.id, nextStatus); // B-SAN3-23:segunda-falha-status
    }
    // A conclusão e a chegada já gravaram o evento na transação do status.
    if (write.status !== "on_site" && write.status !== "completed" && !write.statusEvent) {
      await this.repository.createEvent(statusEvent(fromStatus, write.message, checkin));
    }

    await publishDomainEvent(
      "work_order.status_changed",
      {
        entity_type: "work_order",
        entity_id: updated.id,
        code: updated.code,
        from_status: fromStatus,
        to_status: nextStatus,
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return { workOrder: updated, status: "accepted" };
  }

  private async isMobileCheckinReplay(
    actor: WorkOrderActorContext,
    order: WorkOrder,
    nextStatus: WorkOrderStatus,
    entry: CheckinEntry,
  ): Promise<boolean> {
    if (entry !== "mobile_sync" || nextStatus !== "on_site" || order.status !== "on_site" || !order.arrivedAt) {
      return false;
    }
    // O CAS grava a chegada e seu evento juntos. O autor da chegada pode diferir de quem editou a OS por último.
    const timeline = await this.repository.listTimeline(actor.tenantId, order.id);
    const arrival = timeline.filter((event) =>
      event.eventType === "work_order_status_changed" && event.toStatus === "on_site"
    ).at(-1);
    return arrival?.actorUserId === actor.userId;
  }

  /**
   * B-LEG-M10-03 (G-1/R4.4) — conclusão da OS com a pré-entrada do guincho (ação `work_order.tow_complete_with_intake`,
   * §4.1). A primeira escrita só acontece depois de: 404 cross-tenant/escopo (`getForMutation`), as DUAS chaves
   * do guincho (R4.2/G-1), a validação COMPLETA do corpo (`parseTowIntakeV1`), 422 se a OS já é terminal e a trava da
   * vistoria de entrega em aberto. A escrita acontece em UMA unidade no repositório (`runTowIntakeCompletionUnit`):
   * status + service_details.tow_intake_v1 + completed_at + pedido de aprovação + evento + recibo durável — num
   * commit só, sob a trava exclusiva da OS. O fast-path do recibo (`tow_intake_action_receipts`) resolve antes:
   * mesmo `client_action_id` + mesmo hash canônico → `already_applied`; mesmo id + outro hash → 409.
   *
   * A ordem escopo → chaves → corpo é proposital (o6r07c): um técnico de campo NÃO atribuído recebe
   * `not_assigned_to_actor` (do `getForMutation`), nunca `mobile_tow_*` nem `invalid_tow_intake` — o escopo é a
   * trava mais antiga.
   */
  async completeTowWithIntake(
    actor: WorkOrderActorContext,
    clientActionId: string,
    rawPayload: unknown,
  ): Promise<TowIntakeCompletionOutcome> {
    // Escopo ANTES do corpo: extrai só o `work_order_id` para o `getForMutation`; sem um id string não-vazio, a
    // recusa é a MESMA do parse (`invalid_tow_intake`) — o corpo completo ainda não é lido aqui.
    const workOrderId = readIntakeWorkOrderIdForScope(rawPayload);
    const current = await this.getForMutation(actor, workOrderId);

    // B-LEG-M10-03b (R4.2 / G-1) — as DUAS chaves do gesto de pré-entrada em modo `all`, POR ITEM: primeiro o
    // canal (`mobile:tow:access`) e, depois, a liberação nominal (`mobile:tow:intake`). Razões estáveis e distintas.
    if (!actor.permissions.includes("mobile:tow:access")) {
      throw new WorkOrderError(403, "FORBIDDEN", "mobile_tow_access_required", "O canal do app de guincho não está liberado para este usuário."); // EM-M1003-B-R4:channel-action-gate
    }
    if (!actor.permissions.includes("mobile:tow:intake")) {
      throw new WorkOrderError(403, "FORBIDDEN", "mobile_tow_intake_required", "A pré-entrada exige a liberação nominal do administrador."); // EM-M1003-B-R4:intake-action-gate
    }

    // Validação COMPLETA do corpo (allowlist estrita do §4.1), só depois do escopo e das duas chaves.
    let intake: TowIntakePayload;
    try {
      intake = parseTowIntakeV1(rawPayload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid_tow_intake";
      throw new WorkOrderError(400, "BAD_REQUEST", "invalid_tow_intake", message);
    }

    // B-LEG-M10-03 (G-1/R4.4) — o fast-path do recibo durável vem ANTES da trava de status/terminal (§4.2, passos 2-3
    // antes do passo 4): a MESMA ação (mesmo hash canônico) reenviada depois da conclusão é replay sem escrita
    // (`already_applied`), e o MESMO client_action_id com OUTRO payload conflita (409), sem passar pelo 422 terminal.
    const payloadHash = canonicalTowIntakeHash(intake);
    const recorded = await this.repository.findTowIntakeReceipt(actor.tenantId, actor.userId, clientActionId);
    if (recorded) {
      if (recorded.payloadHash !== payloadHash) throw towIntakePayloadMismatch();
      return { status: "already_applied", workOrder: current };
    }

    if (WORK_ORDER_TERMINAL_STATUSES.includes(current.status)) {
      throw new WorkOrderError(
        422,
        "WORK_ORDER_UNPROCESSABLE",
        "tow_intake_terminal_work_order",
        "A OS já foi encerrada e não aceita pré-entrada.",
      );
    }

    // A regra de transição que o SERVIÇO dono valida (D-1), aqui para o fast-fail legível na ordem pública; a
    // autoridade é a MESMA, reaplicada pelo repositório SOB A TRAVA, via `assertCompletable`.
    assertStatusTransition(current.status, "completed");
    // B-SAN3-14 (R-A4) — a pré-entrada também conclui a OS: vistoria de entrega em aberto trava aqui, como no status.
    if (await this.hasOpenDeliveryChecklistRun(actor, current)) {
      throw new WorkOrderError(
        DELIVERY_CHECKLIST_PENDING_HTTP_STATUS,
        "WORK_ORDER_UNPROCESSABLE",
        "delivery_checklist_pending",
        "Conclua a vistoria de entrega antes de concluir a OS.",
      );
    }

    const outcome = await this.repository.runTowIntakeCompletionUnit({
      tenantId: actor.tenantId,
      workOrderId: current.id,
      actorUserId: actor.userId,
      clientActionId,
      payloadHash,
      parsed: intake,
      assertCompletable: (fromStatus) => assertStatusTransition(fromStatus, "completed"),
      event: {
        message: defaultStatusMessage("completed"),
        // §4.3 — a allowlist técnica: nada de PII/tenant/storage/binário/dinheiro no evento/auditoria.
        metadata: {
          source: "mobile_sync",
          client_action_id: clientActionId,
          payload_hash: payloadHash,
          version: TOW_INTAKE_VERSION,
        },
      },
      approvalRequest: {
        requestedByUserId: actor.userId,
        pendingReason: "Pre-entrada do guincho concluida e pronta para validacao operacional.",
      },
    });

    if (!outcome) throw workOrderNotFoundError();
    if (outcome.outcome === "already_applied") {
      return { status: "already_applied", workOrder: outcome.workOrder };
    }

    // Efeito pós-commit best-effort: nunca converte um commit válido em erro (o §4.2 exige). Fora da unidade,
    // como no `changeStatus`.
    await publishDomainEvent(
      "work_order.status_changed",
      {
        entity_type: "work_order",
        entity_id: outcome.workOrder.id,
        code: outcome.workOrder.code,
        from_status: outcome.fromStatus,
        to_status: "completed",
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return { status: "accepted", workOrder: outcome.workOrder };
  }

  /**
   * Ω3F-6a (D-Ω3F-6-CANCEL) — cancelar com DECISÃO FINANCEIRA explícita.
   * Contrato: 400 motivo ausente · 422 decisão inválida/ausente · 422 transição inválida (inclui OS já
   * cancelada) · 404 cross-tenant. A decisão gravada é a FONTE DE VERDADE que o módulo de comissões
   * honra depois — este bloco NÃO mexe em comissões (P-Ω3F6-COMISSAO).
   * `zero` faz SOFT-DELETE dos itens financeiros ativos (total agregado → 0, linhas preservadas com
   * deleted_at para auditoria); `keep`/`keep_unpaid` não tocam os itens.
   */
  async cancel(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord): Promise<WorkOrder> {
    const current = await this.getForMutation(actor, workOrderId);

    // Motivo é obrigatório: cancelamento sem justificativa não é auditável (mesmo reason do endpoint
    // de status legado, que já exigia motivo ao cancelar).
    const reason = optionalString(body.reason ?? body.cancellationReason);
    if (!reason) {
      throw new WorkOrderError(400, "WORK_ORDER_INVALID", "cancellation_reason_required", "cancellationReason is required.");
    }

    // Sem default silencioso: quem cancela decide o destino do dinheiro (422 quando ausente/inválida).
    const decision = parseFinancialCancellationDecision(body.financial_decision ?? body.financialDecision);

    // Fast-fail sobre a leitura solta (a ordem pública 400 → 422 decisão → 422 transição se mantém). A AUTORIDADE é a
    // mesma regra, de novo, sobre a situação lida sob a trava, dentro da unidade (D-1).
    this.assertCancellable(current.status);

    // B-SAN3-23 (P-23.1) — o cancelamento é UMA unidade no repositório, sob a trava exclusiva da OS: relê a situação,
    // no `zero` confere "há item faturado?" (422 has_invoiced_items, preserva o lastro do Título) e zera (atômico, só
    // não faturados), muda a situação e grava o evento. Tudo commita junto, ou nada. Toda escrita de item e todo
    // faturamento relêem a situação sob a trava compartilhada da OS: depois do commit daqui, recusam (422
    // work_order_cancelled). Fecha P-Ω3F6-CANCEL-RACE e P-SAN3-02-OS-NAO-TRAVADA.
    let result: CancelWorkOrderWithFinancialDecisionResult | undefined;
    try {
      result = await this.repository.cancelWithFinancialDecision({
        tenantId: actor.tenantId,
        workOrderId: current.id,
        decision,
        cancellationReason: reason,
        actorUserId: actor.userId,
        assertCancellable: (from) => this.assertCancellable(from),
        event: {
          message: defaultStatusMessage("cancelled"),
          // Metadata CURADA (§2.8): decisão + motivo (texto que o operador digitou, visível na timeline da
          // própria OS). Nada de tenant_id, id de item financeiro, valor ou qualquer chave de storage.
          metadata: {
            financialDecision: decision,
            cancellationReason: reason,
          },
        },
        memoryFinancials: this.memoryFinancialsPort(actor, current.id),
      });
    } catch (error) {
      if (isTransientCancelFailure(error)) throw cancelTransientConflictError(); // B-SAN3-23:transitorio-cancel
      throw error;
    }

    if (!result) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }

    await publishDomainEvent(
      "work_order.status_changed",
      {
        entity_type: "work_order",
        entity_id: result.workOrder.id,
        code: result.workOrder.code,
        from_status: result.fromStatus,
        to_status: "cancelled",
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return result.workOrder;
  }

  // Ω3F-6 — a OS já cancelada NÃO é pega por assertStatusTransition: o helper retorna cedo quando
  // from === to (idempotência do endpoint de status legado), então cancelar duas vezes passaria batido.
  // Guarda explícita antes. Nas demais transições, o helper segue sendo a ÚNICA fonte da tabela de
  // transições; só o status HTTP é reajustado: D-Ω3F-6-CANCEL fixa 422 para transição inválida nesta
  // rota, enquanto o helper emite o 409 do endpoint de status. Código e reason do módulo preservados.
  private assertCancellable(from: WorkOrderStatus): void {
    if (from === "cancelled") {
      throw cancelTransitionError(from);
    }

    try {
      assertStatusTransition(from, "cancelled");
    } catch (error) {
      if (error instanceof WorkOrderError && error.reason === "invalid_status_transition") {
        throw cancelTransitionError(from);
      }
      throw error;
    }
  }

  // D-Ω3F-6-CANCEL (`zero`) — reusa o DELETE LÓGICO já testado do Ω3F-3a: os itens somem da lista e do
  // total agregado, mas as linhas persistem com deleted_at (auditoria). Não "zera valores" (que
  // deixaria linhas 0,00 poluindo a aba). DYNAMIC import: work-order-financials importa work-orders
  // estaticamente — um import estático aqui fecharia o ciclo (mesmo padrão do approve→OS, D-Ω3F-4B).
  // B-SAN3-23 (D-2) — é a porta do DUBLÊ DE MEMÓRIA: o repositório Prisma confere o faturado e zera na própria
  // unidade, sob a trava da OS, e nunca chama esta porta (o pré-check solto saiu do caminho Prisma, R-01). O import só
  // acontece quando a porta é chamada.
  private memoryFinancialsPort(actor: WorkOrderActorContext, workOrderId: string) {
    const financials = async () => {
      const { createDefaultWorkOrderFinancialService } = await import(
        "../work-order-financials/work-order-financial.service.js"
      );
      return createDefaultWorkOrderFinancialService();
    };
    return {
      hasActiveInvoiced: async () => (await financials()).hasActiveInvoicedItems(actor, workOrderId),
      zeroActive: async () => (await financials()).zeroActiveItems(actor, workOrderId),
    };
  }

  /**
   * Ω3F-6a (D-Ω3F-6-DUPLICATE) — duplica a OS: novo código, novo ciclo (status open), data/hora atual.
   * NÃO herda orçamento nem itens financeiros congelados (invariante Ω3-e: duplicar não herda preço
   * congelado — a OS nova precifica do zero, contra refaturamento) nem anexos nem o desfecho da fonte
   * (cancelamento/decisão financeira). 404 cross-tenant · 409 replay do client_action_id.
   */
  async duplicate(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord): Promise<WorkOrder> {
    const source = await this.getForRead(actor, workOrderId); // OS-PATIO-CRIA:porta-da-fonte

    // Idempotência tenant-scoped (§6): replay → 409 ANTES de consumir número de OS (nextCode). O unique
    // PARCIAL do Postgres é a rede contra corrida (P2002 → 409 no repositório Prisma).
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    if (clientActionId) {
      const existing = await this.repository.findByClientActionId(actor.tenantId, clientActionId);
      if (existing) {
        throw duplicateWorkOrderError();
      }
    }

    const yardId = await this.resolveCreationYard(actor, parseYardId(body) ?? source.yardId ?? undefined); // OS-PATIO-CRIA:copia

    const copyComments = body.copy_comments === true || body.copyComments === true;
    const copyChecklist = body.copy_checklist === true || body.copyChecklist === true;
    const suppliedDetails = parseServiceDetails(body.service_details ?? body.serviceDetails);
    const sourceType = await this.resolveServiceCatalogTypeInfo(actor, source.serviceCatalogId ?? undefined);
    const serviceDetails = validateWorkOrderVehicleDetails({ ...source.serviceDetails, ...suppliedDetails }, sourceType?.isVehicleService);

    // Grava DIRETO pelo repositório (não por this.create): (a) create não carimba client_action_id e
    // ligá-lo lá levaria idempotência ao create normal, que D-Ω3F-6-DUPLICATE deixa para depois;
    // (b) o snapshot do cliente é COPIADO da fonte, enquanto create o RE-RESOLVE do cadastro (um
    // cliente renomeado reescreveria o snapshot congelado da OS-fonte). Consequência assumida: as
    // validações do create (#4 tarifa vigente, destino por tipo, viatura em manutenção, refs) NÃO se
    // aplicam — correto por construção, porque a fonte JÁ passou por elas e uma cópia não pode falhar
    // por uma tarifa que venceu ou uma viatura que entrou em manutenção depois.
    // ALTA 7b (o defeito REAL, medido) — como o duplicate não passa pelo `create`, a cópia nascia com
    // `checklist_id` e ZERO linha de junção: uma ordem-fonte com duas vistorias produzia uma cópia com UMA, a
    // etapa virava genérica e toda a proveniência sumia — em silêncio, no caminho feliz. A cópia leva agora o
    // CONJUNTO VIVO da origem, explicitamente.
    //
    // As cópias saem `manual` com `rule_id` nulo: marcá-las `resolved` apontando a regra original faria a
    // proveniência afirmar um ato de resolução que não aconteceu. E `copy_checklist=false` produz conjunto
    // VAZIO — "não copiar a vistoria" nunca pode virar "resolver uma vistoria nova".
    const checklists = copyChecklist ? await this.copyChecklistSetFrom(actor, source) : [];

    const workOrder = await this.repository.runCreateUnit(actor.tenantId, async (unit) => {
      await unit.confirmCreationYard({ tenantId: actor.tenantId, actorUserId: actor.userId, yardId });
      const code = await unit.nextCode(actor.tenantId);
      const created = await unit.create({
        tenantId: actor.tenantId,
        code,
        yardId,
        title: source.title,
        description: source.description,
        // Snapshot do cliente: cópia literal do congelado na fonte (não re-resolve o cadastro).
        customerName: source.customerName,
        customerDocument: source.customerDocument,
        customerPhone: source.customerPhone,
        // Origem + destino (o mesmo trajeto).
        serviceAddress: source.serviceAddress,
        serviceCity: source.serviceCity,
        serviceState: source.serviceState,
        serviceZipCode: source.serviceZipCode,
        serviceLatitude: source.serviceLatitude,
        serviceLongitude: source.serviceLongitude,
        destinationAddress: source.destinationAddress,
        destinationCity: source.destinationCity,
        destinationState: source.destinationState,
        destinationZipCode: source.destinationZipCode,
        destinationLatitude: source.destinationLatitude,
        destinationLongitude: source.destinationLongitude,
        serviceDetails,
        priority: source.priority,
        // Vínculos de cadastro (cliente/viatura/equipe/tipo de serviço).
        // RESSALVA HONESTA (pós-análise Ω3F-6): `vehicleId`/`teamId` são DUAL-ORIGIN — nascem no create, mas o
        // `assign` também os grava (work-order.repository.ts). Numa OS já despachada, a cópia nasce `open` e
        // SEM operador/assignment, porém COM a viatura e a equipe do despacho anterior. É o comportamento
        // aceito (a cópia herda o plano de recurso, não a atribuição), mas não diga "sem atribuição" como se
        // nenhum resíduo do despacho viesse junto — vem.
        customerId: source.customerId,
        vehicleId: source.vehicleId,
        teamId: source.teamId,
        serviceCatalogId: source.serviceCatalogId,
        // Checklist: opt-in. Template + snapshot congelado andam JUNTOS — herdar o id sem o snapshot (ou
        // vice-versa) produziria uma OS cujo checklist exibido não é o que o despacho congelou. As duas colunas
        // são DERIVADAS da linha primária do conjunto copiado (espelho); ficam aqui só como intenção explícita.
        checklists,
        checklistId: copyChecklist ? source.checklistId : undefined,
        checklistSnapshot: copyChecklist ? source.checklistSnapshot : null,
        // NOVO ciclo: sem agendamento, sem atribuição, sem desfecho da fonte (cancelled_at/
        // cancellation_reason/financial_cancellation_decision nascem vazios).
        status: "open",
        scheduledFor: undefined,
        clientActionId,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      });

      await unit.createEvent({
        tenantId: actor.tenantId,
        workOrderId: created.id,
        eventType: "work_order_created",
        toStatus: created.status,
        actorUserId: actor.userId,
        message: "Ordem de servico duplicada.",
        // Metadata curada (§2.8): rastreia a origem da cópia. Sem tenant_id, sem service_details.
        metadata: {
          code: created.code,
          priority: created.priority,
          duplicatedFrom: source.id,
          ...(yardId ? { yardId } : {}),
        },
      });

      return created;
    });

    // Depois da unidade: os comentários são de outro módulo, em outra transação, e precisam da OS já gravada.
    if (copyComments) {
      await this.copyComments(actor, source.id, workOrder.id);
    }

    return workOrder;
  }

  /**
   * ALTA 7b — o conjunto que a cópia herda: as linhas VIVAS da origem (ou a visão sintética, quando a origem é
   * uma ordem legada sem junção). `role` e `order_index` são preservados — a fila de vistorias da cópia é a
   * mesma da origem — e o snapshot congelado de cada linha vai junto, porque o modelo pode ter sido editado ou
   * despublicado desde então e a cópia herda o plano da origem, não o catálogo de hoje.
   */
  private async copyChecklistSetFrom(
    actor: WorkOrderActorContext,
    source: WorkOrder,
  ): Promise<readonly WorkOrderChecklistLinkInput[]> {
    const live = liveChecklistLinks(await this.repository.listChecklists(actor.tenantId, source.id));
    if (live.length === 0) {
      return syntheticChecklistSet(source).map((link) => ({ ...link, addedBy: actor.userId }));
    }

    return live.map((link) => ({
      checklistId: link.checklistId,
      role: link.role,
      source: "manual" as const,
      orderIndex: link.orderIndex,
      checklistSnapshot: link.checklistSnapshot ?? null,
      addedBy: actor.userId,
    }));
  }

  // D-Ω3F-6-DUPLICATE (`copy_comments`) — copia os comentários ATIVOS (o repositório já exclui os
  // deletados logicamente) preservando a AUTORIA ORIGINAL. Vai ao repositório, não ao
  // WorkOrderCommentService: addComment carimba o ator como autor, e quem duplica não escreveu o que a
  // equipe comentou. Copia SÓ mensagem + autor: as TAGS ficam de fora — a associação polimórfica
  // (TagAssignment) classifica AQUELE comentário naquele contexto; replicá-la inflaria a contagem de
  // uso de cada tag numa OS nova que ainda não foi triada. Reclassificar é 1 clique; desfazer tag
  // fantasma em massa, não. DYNAMIC import: work-order-comments importa work-orders estaticamente.
  private async copyComments(actor: WorkOrderActorContext, sourceId: string, targetId: string): Promise<void> {
    const { createDefaultWorkOrderCommentRepository } = await import(
      "../work-order-comments/work-order-comment.service.js"
    );
    const comments = await createDefaultWorkOrderCommentRepository();
    const sourceComments = await comments.listByWorkOrder(actor.tenantId, sourceId);

    for (const comment of sourceComments) {
      await comments.create({
        tenantId: actor.tenantId,
        workOrderId: targetId,
        authorUserId: comment.authorUserId,
        message: comment.message,
      });
    }
  }

  async assign(actor: WorkOrderActorContext, workOrderId: string, body: RawRecord): Promise<WorkOrder> {
    const current = await this.getForMutation(actor, workOrderId);
    await this.assertVehicleNotManagedByDispatch(actor, current.id, body);
    // D1 — the assign action gains optional viatura/equipe selection, carried by the
    // mobile `work_order.assign` sync action and accepted on the REST body. Each
    // provided reference is validated tenant-scoped via the same B1 resolvers used on
    // create; a missing/cross-tenant id resolves to "not found" and is rejected with a
    // 400. When both are absent the legacy assign path is unchanged.
    const vehicleId = parseOptionalUuid(body.vehicleId ?? body.vehicle_id, "vehicleId");
    const teamId = parseOptionalUuid(body.teamId ?? body.team_id, "teamId");
    await this.assertReferenceExists("vehicle", this.references.resolveVehicle, actor, vehicleId);
    await this.assertReferenceExists("team", this.references.resolveTeam, actor, teamId);

    // B-O6R-07c-b1 ciclo 2 (P-TRAVA) — a atribuição pela OS (`POST /work-orders/:id/assign` e o lote
    // `work_order.assign`) passa pela MESMA trava que o despacho, antes de qualquer escrita.
    const operatorId = parseRequiredUuid(body.operatorId ?? body.userId, "operatorId");
    const userId = parseOptionalUuid(body.userId, "userId");
    // O despacho já validou o alvo antes da transação e entra por assignFromDispatch.
    const { resolveAssignmentUserId } = await import("../operator-profiles/operator-profile.service.js");
    const technicianId = await resolveAssignmentUserId(actor.tenantId, operatorId);
    const userIds = new Set([technicianId, ...(userId ? [userId] : [])]);
    const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [...userIds] });
    for (const id of userIds) {
      if (!canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(id, actor.userId))) throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found."); // usuario-alvo=os-atribuir
    }
    await this.assertTechnicianChangeAllowed(actor, current, { userId, operatorId });
    await this.assertAssignmentVehicleKept(actor, current, vehicleId); // VIATURA-TRAVA:atribuir-os-pre

    // B-SAN3-26 (C1-A1) — a atribuição também é transição: o cliente não escreve a marca da base.
    const message = withoutReservedOfficeMark(optionalString(body.message)) ?? "Ordem de servico atribuida.";
    const input: AssignWorkOrderInput = {
      tenantId: actor.tenantId,
      workOrderId: current.id,
      operatorId,
      userId,
      vehicleId,
      teamId,
      message,
      assignedBy: actor.userId,
      // P-ATOMICA — o evento é gravado pelo repositório, na transação da OS e da linha.
      event: {
        fromStatus: current.status,
        actorUserId: actor.userId,
        message,
        metadata: { operatorId, userId, vehicleId, teamId },
      },
    };

    assertStatusTransition(current.status, "assigned");
    // B-SAN3-23 (P-23.4 + Emenda 1) — CAS sobre `event.fromStatus`; se casar 0, relê, revalida e regrava UMA vez, com o
    // evento levando a situação relida como origem.
    let result = await this.repository.assign(input);
    if (!result) {
      const reread = await this.rereadAfterStatusMiss(actor, current.id); // B-SAN3-23:releitura-assign
      await this.revalidateAssign(actor, reread, { userId, operatorId, vehicleId }); // B-SAN3-23:revalida-assign
      result = await this.repository.assign({ ...input, event: { ...input.event, fromStatus: reread.status } });
      if (!result) throw await this.statusWriteMissError(actor, current.id, "assigned"); // B-SAN3-23:segunda-falha-assign
    }

    return result.workOrder;
  }

  /**
   * B-SAN3-23 (Emenda 1) — o CAS de situação casou 0 linhas: a OS mudou entre a leitura do serviço e a escrita. Relê
   * (sumiu → 404, como antes) para REVALIDAR a mesma operação sobre a situação nova. É o precedente da casa,
   * `FinancialTitleService.changeStatus`: uma releitura, uma regravação, e depois 409.
   */
  private async rereadAfterStatusMiss(actor: WorkOrderActorContext, workOrderId: string): Promise<WorkOrder> {
    const reread = await this.repository.findById(actor.tenantId, workOrderId);
    if (!reread) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }
    return reread;
  }

  // B-SAN3-23 (Emenda 1.1, EM1-03) — a revalidação POR ESCRITOR é a da entrada do próprio método, na mesma ordem, sobre
  // a situação relida, e a falha responde o erro do próprio check (a resposta em corrida é a do caso sequencial).
  // Ela é a ÚNICA defesa contra a sobrescrita do cancelamento na regravação: o CAS da 2ª escrita é sobre a relida, e a
  // relida pode ser `cancelled`. Mudar situação = escopo por objeto (403 not_assigned_to_actor) + transição (409).
  private async revalidateStatusChange(actor: WorkOrderActorContext, reread: WorkOrder, nextStatus: WorkOrderStatus): Promise<void> {
    await this.assertMutationObjectScope(actor, reread);
    assertStatusTransition(reread.status, nextStatus);
  }

  // Atribuir = trava de técnico (409 technician_change_requires_authorization) + transição (409 invalid_status_transition).
  private async revalidateAssign(
    actor: WorkOrderActorContext,
    reread: WorkOrder,
    target: { readonly userId?: string; readonly operatorId: string; readonly vehicleId?: string },
  ): Promise<void> {
    await this.assertTechnicianChangeAllowed(actor, reread, target);
    await this.assertAssignmentVehicleKept(actor, reread, target.vehicleId); // VIATURA-TRAVA:atribuir-os-revalidar
    assertStatusTransition(reread.status, "assigned");
  }

  // Despachar = situação terminal (409 invalid_status_transition) + trava de técnico.
  private async revalidateAssignFromDispatch(actor: WorkOrderActorContext, reread: WorkOrder, userId: string): Promise<void> {
    assertDispatchAssignable(reread);
    await this.assertTechnicianChangeAllowed(actor, reread, { userId, operatorId: userId });
  }

  /**
   * B-SAN3-23 (P-23.4, Q1 = A) — a 2ª escrita (a regravação da Emenda 1) também casou 0 linhas: relê. A OS existe →
   * `409 invalid_status_transition`; sumiu → 404, como antes. Sem laço: não há 3ª escrita.
   */
  private async statusWriteMissError(actor: WorkOrderActorContext, workOrderId: string, to: WorkOrderStatus): Promise<WorkOrderError> {
    const reread = await this.repository.findById(actor.tenantId, workOrderId);
    if (!reread) {
      return new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }
    return new WorkOrderError(
      409,
      "WORK_ORDER_STATUS_INVALID",
      "invalid_status_transition",
      `The work order changed to ${reread.status} while this operation ran; cannot apply ${to}.`,
    );
  }

  /**
   * B-O6R-07c-b1 ciclo 2 (P-TRAVA, `D-07CB1-TRAVA-ATE-B2`) — A TRAVA, num ponto só. Nenhuma via troca o técnico de
   * uma OS com o atendimento iniciado sem autorização do superior; "atendimento iniciado" é uma pergunta sobre a OS
   * INTEIRA: a OS está em `on_site`/`in_progress`/`paused` OU existe despacho ATIVO dela em `arrived`/`in_service`.
   * Até o `B-O6R-07c-b2` a troca é recusada com 409 `technician_change_requires_authorization`, antes de qualquer
   * escrita. Chamada pelo `assign` (web e lote) e pelo `assignFromDispatch` (a chamada autoritativa do despacho);
   * o `FieldDispatchService` a chama também como pré-checagem, antes de congelar ou gravar o despacho.
   *
   * - OS sem técnico → passa (não há troca).
   * - Alvo igual ao técnico atual (`assignedUserId ?? assignedOperatorId` contra `target.userId`/`target.operatorId`)
   *   → passa (não há troca).
   * - Sem o resolver `hasActiveDispatchAtSite` → RECUSA (fail-closed por composição incompleta). Erro do resolver
   *   propaga: falha de leitura nunca vira permissão.
   */
  async assertTechnicianChangeAllowed(
    _actor: WorkOrderActorContext,
    current: WorkOrder,
    target: { readonly userId?: string; readonly operatorId: string },
  ): Promise<void> {
    const currentTechnician = current.assignedUserId ?? current.assignedOperatorId;
    if (!currentTechnician) return;
    if (currentTechnician === target.userId || currentTechnician === target.operatorId) return;
    // Preflight dispatch callers know the user; resolve that user's own profile before classifying a change.
    if (target.userId && currentTechnician === await this.resolveDispatchOperatorId(_actor, target.userId)) return;

    const started = await this.isServiceStarted(current);
    if (!started) return;

    throw new WorkOrderError(
      409,
      "WORK_ORDER_TECHNICIAN_CHANGE_REQUIRES_AUTHORIZATION",
      "technician_change_requires_authorization",
      "O atendimento já começou (No local): a troca de técnico precisa de autorização de um superior.",
    );
  }

  async isServiceStarted(workOrder: WorkOrder, resolver: ActiveDispatchAtSiteResolver | undefined = this.references.hasActiveDispatchAtSite): Promise<boolean> {
    if (WORK_ORDER_SERVICE_STARTED.has(workOrder.status)) return true; // VIATURA-TRAVA:os
    if (!resolver) return true; // VIATURA-TRAVA:sem-resolvedor
    return resolver(workOrder.tenantId, workOrder.id); // VIATURA-TRAVA:despacho
  }

  async assertVehicleChangeAllowed(
    _actor: WorkOrderActorContext,
    workOrder: WorkOrder,
    change: { readonly currentVehicleId: string | null; readonly nextVehicleId: string | null; readonly reason: "vehicle_change_after_arrival" | "previous_vehicle_required" },
    resolver?: ActiveDispatchAtSiteResolver,
  ): Promise<void> {
    if (!change.currentVehicleId) return; // VIATURA-TRAVA:primeira
    if (change.nextVehicleId === change.currentVehicleId) return; // VIATURA-TRAVA:mesma
    if (!(await this.isVehicleServiceStarted(workOrder, resolver))) return;
    throw new WorkOrderError(409, "WORK_ORDER_VEHICLE_CHANGE_NOT_ALLOWED", change.reason,
      change.reason === "previous_vehicle_required"
        ? "Atendimento iniciado. Use a viatura da tentativa anterior."
        : "Atendimento iniciado. Não é possível trocar a viatura.");
  }

  async isVehicleServiceStarted(workOrder: WorkOrder, resolver?: ActiveDispatchAtSiteResolver): Promise<boolean> {
    const vehicleResolver: ActiveDispatchAtSiteResolver | undefined = resolver ?? (this.references.vehicleArrivalHistory
      ? async (tenantId) => (await this.references.vehicleArrivalHistory!(tenantId, workOrder)).started
      : undefined);
    if (WORK_ORDER_SERVICE_STARTED.has(workOrder.status)) return true;
    if (!vehicleResolver) return true;
    return vehicleResolver(workOrder.tenantId, workOrder.id);
  }

  private async assertAssignmentVehicleKept(actor: WorkOrderActorContext, workOrder: WorkOrder, vehicleId: string | undefined): Promise<void> {
    if (vehicleId === undefined) return;
    const history = await this.references.vehicleArrivalHistory?.(actor.tenantId, workOrder);
    await this.assertVehicleChangeAllowed(actor, workOrder,
      { currentVehicleId: history ? history.vehicleId : workOrder.vehicleId ?? null, nextVehicleId: vehicleId, reason: "previous_vehicle_required" },
      history ? async () => history.started : undefined);
  }

  /**
   * B-O6R-09 · Emenda 4 (P6) — o perfil de campo do técnico (`assigned_operator_id`), ou, sem perfil, o próprio user
   * id. O despacho o resolve ANTES de abrir a transação-mãe, para que nada dentro dela use outra conexão. As linhas
   * vieram de `assignFromDispatch`, sem mudança.
   */
  async resolveDispatchOperatorId(actor: WorkOrderActorContext, userId: string): Promise<string> {
    const resolver = this.references.resolveActorOperatorProfileId;
    const operatorProfileId = resolver
      ? await resolver({ tenantId: actor.tenantId, userId, roles: [], permissions: [] })
      : undefined;
    return operatorProfileId ?? userId;
  }

  /**
   * B-O6R-07c-b1 (Ω6R-SEC-002, `D1-07c` = (c)) — DESPACHAR É ATRIBUIR. Chamado pelo `FieldDispatchService` no
   * `create` (despacho que nasce `assigned`), na passagem `draft → assigned` e no `reassign`; e, ao cancelar ou
   * falhar um despacho, para devolver a OS ao despacho ativo que sobrou.
   *
   * - NÃO passa pela trava `open → assigned` do `assign` (`assertStatusTransition`): a OS em `open` vai a
   *   `assigned`; em qualquer outro status NÃO terminal, o status fica como está (só a atribuição muda).
   * - OS terminal (`completed`, `cancelled`, `rejected` — sem transição de saída) → 409
   *   `invalid_status_transition`: uma OS encerrada não ganha técnico novo.
   * - Grava `assigned_user_id` = o usuário alvo e `assigned_operator_id` = o PERFIL de campo dele, ou, sem
   *   perfil, o próprio user id (a mesma forma que o app já grava; o predicado do 07a casa as duas — o
   *   `Ω6R-QUA-004` segue aberto). Uma linha nova em `work_order_assignments` com
   *   `metadata {source, dispatchId}` — é ela que, depois, prova "esta pessoa JÁ FOI técnica desta OS".
   *   A OS, a linha e o evento `work_order_assigned` são gravados na MESMA transação (repositório; ciclo 2,
   *   P-ATOMICA): falha em qualquer parte deixa a OS como estava.
   * - Passa pela trava `assertTechnicianChangeAllowed` (ciclo 2, P-TRAVA) antes de qualquer escrita.
   */
  async assignFromDispatch(
    actor: WorkOrderActorContext,
    input: {
      readonly workOrderId: string;
      readonly operatorUserId: string;
      readonly dispatchId: string;
      readonly source: AssignWorkOrderFromDispatchInput["source"];
      readonly message?: string;
    },
    // B-O6R-09 · Emenda 4 — dentro da transação-mãe do despacho: o repositório preso ao `tx` dela, o perfil de campo
    // resolvido antes dela e o resolvedor da trava da mesma transação. Sem `inTx`, o comportamento é o de antes.
    inTx?: {
      readonly repository?: WorkOrderAssignRepository;
      readonly operatorId?: string;
      readonly hasActiveDispatchAtSite: ActiveDispatchAtSiteResolver;
    },
  ): Promise<WorkOrder> {
    if (inTx) {
      // Emenda 4 × B-SAN3-23 (#536) — com `inTx`, o método INTEIRO roda num serviço preso à transação da mãe: a leitura
      // da OS, a trava, o CAS do #536, a releitura, a revalidação e a regravação vão todos pelo repositório preso ao
      // `tx` e pelo resolvedor da mesma transação, e o perfil de campo é o resolvido antes da mãe. Nada aqui usa outra
      // conexão (P6), e uma recusa em qualquer ponto faz a mãe voltar inteira (P5). O corpo abaixo, o do #536, não muda.
      // O serviço preso só chama `findById` e `assignFromDispatch` do repositório (o tipo `WorkOrderAssignRepository`).
      const repository = inTx?.repository ?? this.repository;
      const operatorId = inTx.operatorId;
      const bound = new WorkOrderService(repository as WorkOrderRepository, {
        ...this.references,
        hasActiveDispatchAtSite: inTx.hasActiveDispatchAtSite,
        ...(operatorId === undefined ? {} : { resolveActorOperatorProfileId: async () => operatorId }),
      });
      return bound.assignFromDispatch(actor, input);
    }
    const current = await this.get(actor, input.workOrderId);
    assertDispatchAssignable(current);

    // Os ids vêm do despacho, que já os validou com a regra DELE (`field-dispatch.validators.ts`: não vazio — o
    // modo memória usa ids que não são UUID). Exigir UUID aqui quebraria o despacho fora do Postgres.
    const userId = assertNonEmptyString(input.operatorUserId, "operatorUserId");
    const dispatchId = assertNonEmptyString(input.dispatchId, "dispatchId");
    // B-O6R-07c-b1 ciclo 2 (P-TRAVA) — a chamada AUTORITATIVA: toda escrita do técnico pelo despacho passa por aqui.
    await this.assertTechnicianChangeAllowed(actor, current, { userId, operatorId: userId });
    const operatorId = await this.resolveDispatchOperatorId(actor, userId);
    // B-SAN3-26 (C1-A1) — o motivo do despacho vem do cliente: não escreve a marca da base.
    const message =
      withoutReservedOfficeMark(optionalString(input.message)) ??
      (input.source === "field_dispatch_reassign"
        ? "Ordem de serviço reatribuída pelo despacho."
        : "Ordem de serviço atribuída pelo despacho.");

    const dispatchWrite: AssignWorkOrderFromDispatchInput = {
      tenantId: actor.tenantId,
      workOrderId: current.id,
      operatorId,
      userId,
      assignedBy: actor.userId,
      dispatchId,
      source: input.source,
      message,
      // P-ATOMICA — o evento é gravado pelo repositório, na transação da OS e da linha.
      event: {
        fromStatus: current.status,
        actorUserId: actor.userId,
        message,
        metadata: { operatorId, userId, source: input.source, dispatchId },
      },
    };

    // B-SAN3-23 (P-23.4 + Emenda 1) — CAS sobre a situação validada; se casar 0 (por exemplo, outro despacho do mesmo
    // técnico acabou de levar a OS a `assigned`), relê, revalida e regrava UMA vez: a corrida responde o que a sequência
    // responde (201), e a OS cancelada no meio recusa (409).
    let result = await this.repository.assignFromDispatch(dispatchWrite);
    if (!result) {
      const reread = await this.rereadAfterStatusMiss(actor, current.id); // B-SAN3-23:releitura-dispatch
      await this.revalidateAssignFromDispatch(actor, reread, userId); // B-SAN3-23:revalida-dispatch
      result = await this.repository.assignFromDispatch({ ...dispatchWrite, event: { ...dispatchWrite.event, fromStatus: reread.status } });
      if (!result) throw await this.statusWriteMissError(actor, current.id, "assigned"); // B-SAN3-23:segunda-falha-dispatch
    }

    return result.workOrder;
  }

  async timeline(actor: WorkOrderActorContext, workOrderId: string): Promise<readonly WorkOrderEvent[]> {
    const workOrder = await this.getForRead(actor, workOrderId); // B-WO-LEITURA:wo-timeline

    return this.repository.listTimeline(actor.tenantId, workOrder.id);
  }

  // Ω3F-5 (D-Ω3F-5-COMMENT) — o comentário do usuário deixou de gravar evento na timeline: agora é um
  // AGREGADO PRÓPRIO mutável (`WorkOrderComment`), servido por WorkOrderCommentService/`/comments`.
  // WorkOrderEvent volta a ser SÓ audit trail de sistema (append-only). Eventos `work_order_comment`
  // históricos permanecem inertes em work_order_events (sem backfill; o filtro P-034 do dashboard segue).

  // Ω3-c — congela (ou limpa) o snapshot de checklist na OS. Chamado pelo FieldDispatchService no
  // despacho (E1/E3); tenant-scoped (OS de outro tenant → 404). Snapshot é cópia imutável (JSON).
  async freezeChecklistSnapshot(
    actor: WorkOrderActorContext,
    workOrderId: string,
    snapshot: Record<string, unknown> | null,
    repository: Pick<WorkOrderRepository, "freezeChecklistSnapshot"> = this.repository,
  ): Promise<WorkOrder> {
    const updated = await repository.freezeChecklistSnapshot({
      tenantId: actor.tenantId,
      workOrderId: parseRequiredUuid(workOrderId, "workOrderId"),
      checklistSnapshot: snapshot,
      actorUserId: actor.userId,
    });
    if (!updated) {
      throw new WorkOrderError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
    }
    return updated;
  }

  // ─────────── CHECKLIST P1 PR-04c (§7) — o que o DESPACHO precisa da ordem de serviço ───────────
  //
  // Estes quatro membros são a superfície que `WorkOrderChecklistSetPort` (field-dispatch) consome. Ficam
  // JUNTOS e no fim da classe de propósito: são efeito de domínio do despacho, não a seleção de vistorias da
  // ordem (que vive lá em cima, na criação/ajuste). Ligar o porto a eles é o que transforma "o despacho
  // congela TODAS as vistorias vivas" de comentário em fato.

  /**
   * As linhas VIVAS da junção, CRUAS — com `checklistSnapshot`, já ordenadas (a primeira é a primária).
   *
   * POR QUE NÃO `listChecklistSet`: aquele devolve o conjunto EFETIVO (`effectiveChecklistSet`), que DESCARTA o
   * `checklistSnapshot` e materializa a ordem legada como uma linha genérica. O despacho precisa exatamente da
   * distinção que aquela leitura apaga — "linha de junção que o congelamento nunca viu" (não vai a campo,
   * guard do BLOQ 3) contra "ordem anterior ao conjunto, sem linha nenhuma" (resolve ao vivo, e é isso que faz
   * do reassign um caminho real de recuperação). Servir o conjunto efetivo ao despacho apagaria a diferença:
   * trancaria a recuperação das ordens antigas E mandaria a campo formulário que ninguém congelou.
   *
   * SEM ator, e de propósito: é leitura de um efeito de domínio JÁ autorizado na rota do despacho
   * (`field_dispatch:create`) — o padrão NÃO-amplificador que a junta fixou. Continua tenant-scoped: a
   * organização é parâmetro explícito, nunca deduzida.
   */
  listChecklistLinks(tenantId: string, workOrderId: string): Promise<readonly WorkOrderChecklistLink[]> {
    return this.repository.listChecklists(tenantId, workOrderId);
  }

  /**
   * Congela o formulário das linhas que NÃO são a primária (a primária vai por `freezeChecklistSnapshot`, que
   * grava a coluna-espelho e a linha na mesma escrita). Linha que não existe mais é ignorada — ver o contrato
   * no repositório.
   */
  async freezeChecklistLinkSnapshots(input: FreezeChecklistLinkSnapshotsInput): Promise<void> {
    await this.repository.freezeChecklistLinkSnapshots(input);
  }

  /**
   * §7.3 — a contrapartida de provisionar SÓ a primária: a vistoria que ficou para depois vira linha na
   * história da ORDEM. É `work_order_events`, e não a timeline do despacho, porque é a timeline da ordem que o
   * aplicativo de campo lê (`GET /work-orders/:id/timeline`) — escrever aqui é escrever na tela do guincheiro,
   * sem uma linha de Dart. Diferir em silêncio seria efeito sem superfície, a doença que esta fatia existe para
   * não repetir.
   */
  async recordChecklistDeferredAtDispatch(input: DispatchChecklistOutcomeInput): Promise<void> {
    await this.recordDispatchChecklistOutcome("work_order_checklist_run_deferred", input);
  }

  /**
   * §7.5 (ALTA 9) — a VISTORIA PROMETIDA QUE NÃO FOI: o modelo foi arquivado ou despublicado entre a criação da
   * ordem e o despacho, e não há formulário para congelar. Antes desta fatia era um `if` que simplesmente não
   * entrava — a vistoria sumia sem nenhuma linha, e ninguém descobria até o litígio.
   *
   * O despacho também registra a falha na SUA timeline + notificação (isso serve o escritório). Este evento é o
   * outro lado: é o que chega a quem está com o veículo na mão.
   */
  async recordChecklistMissingAtDispatch(input: DispatchChecklistOutcomeInput): Promise<void> {
    await this.recordDispatchChecklistOutcome("work_order_checklist_missing_at_dispatch", input);
  }

  private async recordDispatchChecklistOutcome(
    eventType: "work_order_checklist_run_deferred" | "work_order_checklist_missing_at_dispatch",
    input: DispatchChecklistOutcomeInput,
  ): Promise<void> {
    const actor: WorkOrderActorContext = {
      tenantId: input.tenantId,
      userId: input.actorUserId,
      roles: [],
      permissions: [],
    };
    const label = await this.resolveChecklistLabel(actor, input.checklistId);

    // A PROVENIÊNCIA vem da junção, não do porto. O despacho conhece modelo e etapa (é o que decide se a
    // vistoria vai a campo); `source`/`ruleId` são a explicação de POR QUE aquela vistoria estava prometida, e
    // essa resposta é da linha. Custa uma leitura indexada por evento — o preço de não fazer o porto carregar
    // campos que ele não usa para decidir nada. Ordem legada (sem junção) sai com os dois nulos, que é a
    // verdade: nenhuma regra a explicou.
    const link = (await this.repository.listChecklists(input.tenantId, input.workOrderId)).find(
      (candidate) => candidate.checklistId === input.checklistId && candidate.role === input.role,
    );

    await this.repository.createEvent({
      tenantId: input.tenantId,
      workOrderId: input.workOrderId,
      eventType,
      actorUserId: input.actorUserId,
      message:
        eventType === "work_order_checklist_run_deferred"
          ? `${checklistPhaseSubject(label, input.role)} foi registrada nesta ordem de serviço e ainda não foi enviada ao técnico.`
          : `${checklistPhaseSubject(label, input.role)} não foi enviada ao técnico: o modelo não está publicado.`,
      // §2.8 — allowlist estrita: modelo, rótulo, etapa e proveniência. NUNCA a organização, nunca o
      // formulário congelado, nunca o id do cliente da regra.
      metadata: {
        checklistId: input.checklistId,
        checklistLabel: label,
        role: input.role,
        source: link?.source ?? null,
        ruleId: link?.ruleId ?? null,
      },
    });
  }
}

/** O alvo de um evento de conjunto emitido pelo DESPACHO: a organização, a ordem, o modelo e a etapa. */
export type DispatchChecklistOutcomeInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly workOrderId: string;
  readonly checklistId: string;
  readonly role: WorkOrderChecklistRole;
};

/**
 * §3 — a etapa em PT-BR de negócio. O vocabulário técnico (`collection`/`delivery`/`generic`) é da coluna e do
 * contrato; o que chega à tela do guincheiro é "da coleta"/"da entrega". `generic` não vira texto nenhum: ela
 * significa "vale para a ordem toda", e nomear isso na frase só confundiria quem lê.
 *
 * `Record` completo (e não um `switch` com default) para a extensão do eixo que o dono já anunciou
 * (`custody_field`/`custody_yard`) parar a compilação aqui em vez de sair silenciosamente sem rótulo.
 */
const CHECKLIST_PHASE_LABELS: Record<WorkOrderChecklistRole, string> = {
  collection: "da coleta",
  delivery: "da entrega",
  generic: "",
  custody_yard: "na entrada do pátio",
  custody_exit: "na saída do pátio",
};

function checklistPhaseSubject(label: string | null, role: WorkOrderChecklistRole): string {
  const named = label ? `A vistoria "${label}"` : "Uma vistoria";
  const phase = CHECKLIST_PHASE_LABELS[role];

  return phase ? `${named} ${phase}` : named;
}

// B-APROVACOES-DURAVEIS — a memória da OS grava o pedido da conclusão no MESMO armazém que o serviço de aprovações lê.
const memoryRepository = new InMemoryWorkOrderRepository(getMemoryApprovalRepository());

// B-O6R-09 · fatia 6 (emenda 1.1 EM1-07) — o escopo de escrita da memória sobre o MESMO armazém deste módulo, para a OS
// criada dentro da aprovação do orçamento (que o recebe pelo import dinâmico que já usa).
export function openMemoryWorkOrderScope(): MemoryWorkOrderScope {
  return memoryRepository.openStagedScope();
}

/** O que `prepareCreate` resolve antes de qualquer escrita (B-O6R-09 · fatia 6). */
export type PreparedWorkOrderCreate = Awaited<ReturnType<WorkOrderService["prepareCreate"]>>;
let defaultServicePromise: Promise<WorkOrderService> | undefined;

export function createMemoryWorkOrderService(reachUsers = resolveUsersReach): WorkOrderService {
  return new WorkOrderService(memoryRepository, createDefaultReferenceResolvers(), undefined, reachUsers);
}

/**
 * Builds tenant-scoped reference resolvers over the cadastro modules' default
 * services. In memory mode these share the same singletons the cadastro routes
 * use, so API-created customers/vehicles/teams/services are visible here.
 */
function createDefaultReferenceResolvers(): WorkOrderReferenceResolvers {
  return {
    vehicleArrivalHistory: async (tenantId, workOrder) => (await import("../field-dispatch/field-dispatch.service.js")).vehicleArrivalHistory(tenantId, workOrder),
    vehicleOfWorkOrders: async (tenantId, ids) => (await import("../field-dispatch/field-dispatch.service.js")).vehicleOfWorkOrders(tenantId, ids),
    resolveCustomer: async (actor, id) => {
      try {
        const service = await createDefaultCustomerService();
        const customer = await service.get(actor, id);

        return {
          name: customer.name,
          document: customer.document ?? null,
          phone: customer.phone ?? null,
        };
      } catch {
        return null;
      }
    },
    resolveVehicle: (actor, id) => referenceExists(createDefaultVehicleService, actor, id),
    resolveTeam: (actor, id) => referenceExists(createDefaultTeamService, actor, id),
    resolveServiceCatalog: (actor, id) => referenceExists(createDefaultServiceCatalogService, actor, id),
    // Ω3F-2a — lê o tipo do serviço no catálogo (tenant-scoped). null quando o id não resolve
    // (inexistente/cross-tenant) — nesse caso a regra de destino não se aplica.
    resolveServiceCatalogTypeInfo: async (actor, id) => {
      try {
        const service = await createDefaultServiceCatalogService();
        const serviceCatalog = await service.get(actor, id);

        return {
          serviceType: serviceCatalog.serviceType ?? null,
          requiresDestination: serviceCatalog.requiresDestination,
          opensCustody: Boolean(serviceCatalog.custodyProfileId),
          isVehicleService: serviceCatalog.isVehicleService,
        };
      } catch {
        return null;
      }
    },
    // Ω3F-3b (#4) — existência de tarifa aplicável (tenant+cliente) para o serviço, reusando o mesmo
    // resolveApplicableTariff do orçamento/financeiro. Projeta a Tarifa para booleano (só existência),
    // mantendo work-orders desacoplado. Falha → false (a validação #4 rejeita com 422; nunca 500).
    resolveApplicableTariffForOrder: async (actor, serviceCatalogId, customerId) => {
      try {
        const resolve = await createApplicableTariffResolver();
        const tariff = await resolve(actor.tenantId, serviceCatalogId, customerId);

        return Boolean(tariff);
      } catch {
        return false;
      }
    },
    // F2 R2.3 — disponibilidade vem da manutenção; falha de leitura não autoriza despacho.
    hasActiveMaintenance: async (actor, id) => {
      const service = await createDefaultMaintenanceOrderService();
      return service.hasActiveMaintenance(actor, id);
    },
    resolveCustomerSummary: (actor, id) =>
      resolveEntitySummary(createDefaultCustomerService, actor, id, (customer) => ({
        id: customer.id,
        name: customer.name,
        isActive: customer.isActive,
      })),
    resolveVehicleSummary: (actor, id) =>
      resolveEntitySummary(createDefaultVehicleService, actor, id, (vehicle) => ({
        id: vehicle.id,
        plate: vehicle.plate,
        model: vehicle.model,
      })),
    resolveTeamSummary: (actor, id) =>
      resolveEntitySummary(createDefaultTeamService, actor, id, (team) => ({
        id: team.id,
        name: team.name,
      })),
    resolveServiceCatalogSummary: (actor, id) =>
      resolveEntitySummary(createDefaultServiceCatalogService, actor, id, (service) => ({
        id: service.id,
        name: service.name,
        basePrice: service.basePrice ?? null,
      })),
    // Ω3F-8b — última posição do técnico atribuído: reusa FieldLocationService (listHistory, limit 1) —
    // o mesmo singleton em memória que a rota mobile alimenta. Falha/ausência → null (o mapa degrada:
    // sem posição real, cai na origem). LGPD: só o operatorUserId atribuído; coordenada nunca logada.
    resolveAssignedOperatorLocation: async (actor, operatorUserId) => {
      try {
        const service = await createDefaultFieldLocationService();
        const latest = await service.latestLiveForOperator(actor, operatorUserId);
        if (!latest) return null;
        return { latitude: latest.latitude, longitude: latest.longitude, capturedAt: latest.recordedAt };
      } catch {
        return null;
      }
    },
    // CHECKLIST P1 PR-04c-A — portos do conjunto de vistorias. DYNAMIC import de propósito: field-dispatch já
    // importa work-orders estaticamente e o módulo de checklists é vizinho dessa aresta; um import estático
    // aqui amarraria os três num nó difícil de desfazer (mesmo padrão de zeroFinancialItems/copyComments).
    //
    // `resolveApplicableChecklists` NÃO é montado aqui: entre o 04c-A e o 04c-B não existe rota nem permissão
    // que crie uma regra, então o conjunto resolvido é vazio POR CONSTRUÇÃO. O 04c-B liga o porto junto da tela.
    assertChecklistsPublished: async (actor, checklistIds) => {
      const { createDefaultChecklistService } = await import("../checklists/checklist.service.js");
      const service = await createDefaultChecklistService();
      const published = new Set((await service.listAvailableTemplates(actor)).map((template) => template.id));

      return checklistIds.filter((checklistId) => !published.has(checklistId));
    },
    // §10.2.5 — a vistoria já foi enviada ao técnico? Consulta as DUAS chaves de idempotência do
    // provisionamento: a nova (com etapa) e a LEGADA (ordens anteriores ao 04c, cuja run nasceu sem etapa na
    // chave). Perguntar só pela nova daria "não enviada" para toda ordem em voo — e o operador retiraria uma
    // vistoria que o guincheiro já está respondendo.
    // O FORMATO das chaves é o do provisionador do despacho (field-dispatch); ele é repetido aqui, e não
    // importado, porque field-dispatch importa work-orders — importar de volta fecharia o ciclo. O par de
    // formatos está fixado em teste dos dois lados.
    hasProvisionedChecklistRun: async (actor, { workOrderId, checklistId, role }) => {
      try {
        const { createDefaultChecklistService } = await import("../checklists/checklist.service.js");
        const service = await createDefaultChecklistService();
        const keys = [`dispatch:${workOrderId}:${checklistId}:${role}`, `dispatch:${workOrderId}:${checklistId}`];
        for (const key of keys) {
          if (await service.findRunByClientKey(actor, key)) return true;
        }

        return false;
      } catch {
        // Falha de leitura NÃO pode virar "pode remover": a trava existe para proteger prova. Sem resposta
        // confiável, o ajuste é recusado (fail-closed) — o oposto do fail-open do provisionamento, porque aqui
        // o erro destrói informação em vez de adiar trabalho.
        return true;
      }
    },
    // B-GUI-02 (Emenda 2.2) — a OS já foi enviada? Lê os despachos da OS no repositório PADRÃO do despacho (o mesmo que
    // as rotas usam: em memória, o singleton; no Prisma, o repositório com RLS da organização), na mesma escolha de
    // repositório de `hasActiveDispatchAtSite` (field-dispatch.service.ts). "Enviada" = algum despacho que não foi
    // cancelado. DYNAMIC import pelo mesmo motivo do de checklists: field-dispatch importa work-orders. Erro → verdadeiro
    // (fail-closed, como a irmã acima): aqui o erro deixaria entrar uma primária que o despacho nunca congelou (BLOQ 3).
    hasDispatchForWorkOrder: async (actor, { workOrderId }) => {
      try {
        const repository =
          env.CORE_SAAS_PERSISTENCE === "prisma"
            ? await (await import("../field-dispatch/field-dispatch-prisma.repository.js")).createPrismaFieldDispatchRepository()
            : (await import("../field-dispatch/field-dispatch.service.js")).getMemoryFieldDispatchRepositoryForTests();
        const limit = 100;
        for (let offset = 0; ; offset += limit) {
          const { items, total } = await repository.list({ tenantId: actor.tenantId, workOrderId, limit, offset });
          if (items.some((dispatch) => dispatch.status !== "cancelled")) return true;
          if (items.length === 0 || offset + limit >= total) return false;
        }
      } catch {
        return true;
      }
    },
    // B-SAN3-14 (R-A4) — fase e situação das vistorias da OS, para a trava da conclusão. SEM `catch`: a falha propaga e
    // o serviço recusa a conclusão (fail-closed). `roleAware` para enxergar a entrega; a lista é tenant-scoped.
    listChecklistRunPhases: async (actor, workOrderId) => {
      const { createDefaultChecklistService } = await import("../checklists/checklist.service.js");
      const service = await createDefaultChecklistService();
      const runs = await service.listRunsForWorkOrder(actor, workOrderId, undefined, { roleAware: true });

      return runs.map((run) => ({ role: run.role ?? null, status: run.status }));
    },
    // §10.2.9 — `isApplicabilityRuleCustomerScoped` fica DESLIGADO nesta fatia, e não por esquecimento: sem
    // rota que crie regra, nenhuma linha pode nascer `resolved`, logo nenhuma linha tem `rule_id` e não há o
    // que perguntar. A trava e o carimbo `ruleCustomerScoped` já existem no serviço e são exercitados na suíte
    // com o porto injetado; o 04c-B liga o porto real junto do CRUD de regras.
    // Rótulo do modelo para a linha da timeline. null quando não resolve — a mensagem omite o nome em vez de
    // inventar um (D-007).
    resolveChecklistLabel: async (actor, checklistId) => {
      try {
        const { createDefaultChecklistService } = await import("../checklists/checklist.service.js");
        const service = await createDefaultChecklistService();

        return (await service.getTemplate(actor, checklistId)).name;
      } catch {
        return null;
      }
    },
    // B-O6R-07a (Ω6R-SEC-002, §3.3) — perfil de campo do ator, para o escopo por objeto. Import dinâmico
    // no mesmo idioma dos resolvers vizinhos (mantém o módulo work-orders desacoplado do de perfis).
    //
    // O `catch` devolve undefined DE PROPÓSITO e isso é a recusa, não um afrouxamento: o único
    // consumidor é `assertMutationObjectScope`, que trata undefined como 403. Falha de leitura do
    // perfil nunca vira permissão.
    resolveActorOperatorProfileId: async (actor) => {
      try {
        const { createDefaultOperatorProfileService } = await import(
          "../operator-profiles/operator-profile.service.js"
        );
        const service = await createDefaultOperatorProfileService();

        return (await service.findByUserId(actor.tenantId, actor.userId))?.id;
      } catch {
        return undefined;
      }
    },
    // B-SAN3-13 (CRIT-3) — a MESMA leitura, SEM `catch`, para a LISTA: lá erro engolido = 200 encolhido = purga no
    // aparelho. Erro propaga e o serviço responde 503. O `sub` que não é UUID não chega aqui (o serviço o trata antes).
    resolveActorOperatorProfileIdStrict: async (actor) => {
      const { createDefaultOperatorProfileService } = await import("../operator-profiles/operator-profile.service.js");
      const service = await createDefaultOperatorProfileService();

      return (await service.findByUserId(actor.tenantId, actor.userId))?.id;
    },
    // B-O6R-07c-b1 ciclo 2 (P-TRAVA) — a metade "despacho em No local" do predicado da trava. Import DINÂMICO
    // (field-dispatch importa work-orders estaticamente; o estático aqui fecharia o ciclo), no idioma do resolver de
    // perfil acima. SEM `catch`, de propósito e ao contrário dos vizinhos: falha de leitura propaga e a atribuição não
    // acontece — erro nunca vira permissão para trocar o técnico.
    hasActiveDispatchAtSite: async (tenantId, workOrderId) => {
      const { hasActiveDispatchAtSite } = await import("../field-dispatch/field-dispatch.service.js");

      return hasActiveDispatchAtSite(tenantId, workOrderId);
    },
    // Ω3F-8b — bases = POIs de categoria "base" (Ω2-d; zero migration). Reusa PoiService (mesmo singleton
    // que a rota /pois). Falha → lista vazia (o mapa degrada sem quebrar).
    listMapBases: async (actor) => {
      try {
        const service = await createDefaultPoiService();
        const { items } = await service.list(actor, { limit: 100, is_active: true });
        return items
          .filter((poi) => poi.isActive && (poi.category ?? "").trim().toLowerCase() === "base")
          .map((poi) => ({ id: poi.id, name: poi.name, latitude: poi.latitude, longitude: poi.longitude }));
      } catch {
        return [];
      }
    },
  };
}

/**
 * Runs a resolver only when the OS actually carries the FK, so a work order with
 * no link short-circuits to null without a lookup.
 */
async function resolveSummary<T>(
  resolver: ((actor: WorkOrderActorContext, id: string) => Promise<T | null>) | undefined,
  actor: WorkOrderActorContext,
  id: string | undefined,
): Promise<T | null> {
  if (!id || !resolver) return null;

  return resolver(actor, id);
}

/**
 * Loads an entity via its tenant-scoped default service and projects it to a
 * small summary. A missing/cross-tenant id (get() throws not_found) yields null,
 * so unresolvable links never leak data and never fail the detail request.
 */
async function resolveEntitySummary<Entity, Summary>(
  createService: () => Promise<{ get(actor: WorkOrderActorContext, id: string): Promise<Entity> }>,
  actor: WorkOrderActorContext,
  id: string,
  project: (entity: Entity) => Summary,
): Promise<Summary | null> {
  try {
    const service = await createService();
    const entity = await service.get(actor, id);

    return project(entity);
  } catch {
    return null;
  }
}

type ReferenceLookupService = {
  get(actor: WorkOrderActorContext, id: string): Promise<unknown>;
};

async function referenceExists(
  createService: () => Promise<ReferenceLookupService>,
  actor: WorkOrderActorContext,
  id: string,
): Promise<boolean> {
  try {
    const service = await createService();
    await service.get(actor, id);

    return true;
  } catch {
    return false;
  }
}

export function getMemoryWorkOrderRepositoryForTests(): InMemoryWorkOrderRepository {
  return memoryRepository;
}

export async function createDefaultWorkOrderService(): Promise<WorkOrderService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryWorkOrderService();
  }

  defaultServicePromise ??= createPrismaWorkOrderService();

  return defaultServicePromise;
}

export function resetWorkOrderRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaWorkOrderService(): Promise<WorkOrderService> {
  const { createPrismaWorkOrderRepository } = await import("./work-order-prisma.repository.js");
  const repository = await createPrismaWorkOrderRepository();
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  const reachReader = new RlsUserAccessScopeRepository(prisma);
  const { createPrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
  const yards = await createPrismaYardRepository();
  const references: WorkOrderReferenceResolvers = {
    ...createDefaultReferenceResolvers(),
    // Id fora da forma de UUID (o `sub` de bancada, o ator do console) não tem linha gravada: alcance vazio, sem consultar.
    resolveActorReach: async ({ tenantId, userId }) => {
      if (!isWorkOrderUuid(tenantId) || !isWorkOrderUuid(userId)) return { scope: resolveUserAccessScope([]), recorded: false };
      const rows = await reachReader.listByUserForTenant(userId, tenantId);
      const scope = await resolveActorAccessScope({ listByUserForTenant: async () => rows }, { tenantId, userId });
      // O leitor devolve a filial antiga do cadastro como linha sintética, só quando não há nenhuma gravada.
      return { scope, recorded: rows.length > 0 && !rows.some((row) => row.id.startsWith("legacy-branch:")) };
    },
    resolveCreationReach: async ({ tenantId, userId }) =>
      isWorkOrderUuid(tenantId) && isWorkOrderUuid(userId)
        ? reachReader.readEffectiveReachForTenant(userId, tenantId)
        : resolveUserAccessScope([]),
    listActiveYards: async (tenantId, yardIds) => {
      if (yardIds?.length === 0) return [];
      const within = yardIds ? { allowedYardIds: yardIds, allowedBranchIds: [] } : {};
      const found = new Map<string, WorkOrderYardOption>();
      for (let offset = 0; ; offset += ACTIVE_YARDS_PAGE) {
        const { items, total } = await yards.listYards({ tenantId, active: true, limit: ACTIVE_YARDS_PAGE, offset, ...within });
        for (const { id, name } of items) found.set(id, { id, name });
        if (items.length === 0 || offset + ACTIVE_YARDS_PAGE >= total) break;
      }
      return [...found.values()].sort((left, right) => left.name.localeCompare(right.name, "pt-BR"));
    },
  };

  // Ω1b-2 — só o serviço Prisma recebe o geocoder real (gated por GEOCODING_ENABLED, default noop).
  return new WorkOrderService(repository, references, createDefaultGeocoder(yards));
}

const ACTIVE_YARDS_PAGE = 500;

function parseYardId(body: RawRecord): string | undefined {
  return parseOptionalUuid(body.yard_id ?? body.yardId, "yardId")?.toLowerCase();
}

function parseYardFilter(value: unknown): boolean {
  if (value === undefined || value === "") return false;
  if (value === "none") return true;
  throw new WorkOrderError(400, "WORK_ORDER_FILTER_INVALID", "invalid_yard_filter", "yard only accepts none.");
}

// B-LEG-M04-07 07e — `billing_status`: só existe o valor do corte da tela irmã ("concluídas sem faturar").
// Qualquer outro valor é 400 (o parâmetro é público no contrato; aceitar "invoiced" aqui inventaria um
// segundo corte que o mandato não pede). Molde do parseYardFilter acima.
function parseBillingStatusFilter(value: unknown): boolean {
  if (value === undefined || value === "") return false;
  if (value === "not_invoiced") return true;
  throw new WorkOrderError(400, "WORK_ORDER_FILTER_INVALID", "invalid_billing_status", "billing_status only accepts not_invoiced.");
}

// B-LEG-M04-07 07e — o corte de faturamento é de quem LÊ o financeiro da OS (a permissão da rota irmã
// /work-orders/:id/financial-items). Espelho do yardFilterForbiddenError (work-order-yard-change.ts).
function billingFilterForbiddenError(): WorkOrderError {
  return new WorkOrderError(
    403,
    "FORBIDDEN",
    "billing_filter_requires_financial_read",
    "O corte por faturamento exige a leitura do financeiro da OS.",
  );
}

function yardScopeUnavailableError(reason: "scope_resolver_unavailable" | "scope_resolution_failed"): WorkOrderError {
  return new WorkOrderError(503, "WORK_ORDER_SCOPE_UNAVAILABLE", reason, "Não foi possível conferir os seus pátios agora. Tente de novo.");
}

// CHECKLIST P1 PR-04c-A — a chave de identidade da linha, num lugar só: MODELO + ETAPA. `(ordem, modelo)`
// deixou de identificar uma linha quando a junta decidiu que o mesmo formulário pode servir coleta E entrega.
function checklistPhaseKey(line: { readonly checklistId: string; readonly role: WorkOrderChecklistRole }): string {
  return `${line.checklistId}:${line.role}`;
}

// Duas linhas do MESMO modelo na MESMA etapa tornariam indefinida qual vistoria o técnico recebe — é o que o
// unique parcial do banco impede, recusado aqui na borda com mensagem de negócio em vez de erro de driver.
function assertNoRepeatedChecklistPhase(items: readonly ChecklistSelectionItem[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    const key = checklistPhaseKey(item);
    if (seen.has(key)) throw workOrderChecklistDuplicateError();
    seen.add(key);
  }
}

// §2.8 (allowlist) — a metadata do evento carrega o que a operação precisa para entender a linha do tempo:
// modelo, etapa, proveniência e rótulo. NUNCA tenant_id, nunca o snapshot, e do escopo-cliente vai só o FATO
// (`ruleCustomerScoped`), jamais o id do cliente.
function checklistEventMetadata(
  link: WorkOrderChecklistLink,
  label: string | null,
  customerScoped: boolean,
): Record<string, unknown> {
  return {
    checklistId: link.checklistId,
    checklistLabel: label,
    role: link.role,
    source: link.source,
    ruleId: link.ruleId ?? null,
    ...(customerScoped ? { ruleCustomerScoped: true } : {}),
  };
}

// Ω3F-2a — destino normalizado do corpo (campos opcionais; espelho da origem).
type ParsedDestination = {
  readonly destinationAddress?: string;
  readonly destinationCity?: string;
  readonly destinationState?: string;
  readonly destinationZipCode?: string;
  readonly destinationLatitude?: number;
  readonly destinationLongitude?: number;
};

// Ω3F-2a (J-Ω3F-2 critico, obs 1/2) — destino REAL = endereço OU coordenada válida (não-sentinela 0/0,
// mesmo predicado do mapa). Cidade/estado/CEP soltos não bastam para um reboque (destino "lixo").
function hasDestination(destination: ParsedDestination): boolean {
  return (
    Boolean(destination.destinationAddress) ||
    hasValidCoordinate(destination.destinationLatitude, destination.destinationLongitude)
  );
}

// Ω3F-2a — verdadeiro quando o corpo do update toca em algum campo de destino (mesmo que para limpá-lo).
function bodyMentionsDestination(body: RawRecord): boolean {
  return (
    "destinationAddress" in body ||
    "destinationCity" in body ||
    "destinationState" in body ||
    "destinationZipCode" in body ||
    "destinationLatitude" in body ||
    "destinationLongitude" in body
  );
}

// Ω3F-2a (J-Ω3F-2 critico, furo #2) — destino efetivo do update: campo TOCADO pelo corpo vale o corpo;
// não-tocado mantém o persistido. Evita que limpar um campo (ex.: endereço) apague o destino por
// coordenada intacto e dispare 422 indevido.
function mergeDestination(current: WorkOrder, body: RawRecord, parsed: ParsedDestination): ParsedDestination {
  return {
    destinationAddress: "destinationAddress" in body ? parsed.destinationAddress : current.destinationAddress,
    destinationCity: "destinationCity" in body ? parsed.destinationCity : current.destinationCity,
    destinationState: "destinationState" in body ? parsed.destinationState : current.destinationState,
    destinationZipCode: "destinationZipCode" in body ? parsed.destinationZipCode : current.destinationZipCode,
    destinationLatitude: "destinationLatitude" in body ? parsed.destinationLatitude : current.destinationLatitude,
    destinationLongitude: "destinationLongitude" in body ? parsed.destinationLongitude : current.destinationLongitude,
  };
}

// Ω1b-2 — coordenada válida = número finito, dentro da faixa e não-sentinela 0/0 (mesmo predicado do mapa).
function hasValidCoordinate(latitude: number | undefined, longitude: number | undefined): boolean {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(latitude === 0 && longitude === 0)
  );
}

// B-LEG-M10-03b (o6r07c) — extrai SÓ o `work_order_id` para o escopo (`getForMutation`) rodar antes da validação
// completa do corpo. Sem um id string não-vazio, a recusa é a MESMA do parse (`invalid_tow_intake`).
function readIntakeWorkOrderIdForScope(payload: unknown): string {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const id = record.work_order_id;
  if (typeof id === "string" && id.trim() !== "") return id.trim();
  throw new WorkOrderError(400, "BAD_REQUEST", "invalid_tow_intake", "required_intake_field:work_order_id");
}

// Ω3F-6 — transição inválida no `cancel`: 422 (D-Ω3F-6-CANCEL), preservando código e reason do módulo.
function cancelTransitionError(from: WorkOrderStatus): WorkOrderError {
  return new WorkOrderError(
    422,
    "WORK_ORDER_STATUS_INVALID",
    "invalid_status_transition",
    `Cannot transition work order from ${from} to cancelled.`,
  );
}

// B-O6R-07c-b1 → B-SAN3-23 (Emenda 1.1, EM1-03) — o despacho não dá técnico a OS terminal (`completed`, `cancelled`,
// `rejected`, sem transição de saída): 409 `invalid_status_transition`. Um ponto só, usado na entrada do
// `assignFromDispatch` e na revalidação da regravação, para a corrida responder o mesmo erro da sequência.
function assertDispatchAssignable(workOrder: WorkOrder): void {
  if (WORK_ORDER_STATUS_TRANSITIONS[workOrder.status].length === 0) {
    throw new WorkOrderError(
      409,
      "WORK_ORDER_STATUS_INVALID",
      "invalid_status_transition",
      `Cannot assign a terminal work order in status ${workOrder.status}.`,
    );
  }
}

// B-SAN3-23 (R-08) — lista FECHADA de códigos que o TEMPO resolve na unidade do cancelamento: P2034 conflito/impasse
// (Prisma) · P2028 transação interativa expirada (nasce no `$transaction` do invólucro RLS) · 40P01 impasse · 40001
// serialização · 55P03 trava indisponível. Detecta pelo CÓDIGO, nunca pela mensagem, nas formas do Prisma 7 + adapter-pg
// (a mesma leitura em vários níveis de `work-order-financial.service.ts`). Lista local, o padrão por módulo da casa:
// importar o serviço financeiro aqui fecharia o ciclo de imports.
const CANCEL_TRANSIENT_DB_CODES: ReadonlySet<string> = new Set(["P2034", "P2028", "40P01", "40001", "55P03"]);

function isTransientCancelFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as {
    readonly code?: unknown;
    readonly meta?: { readonly code?: unknown; readonly driverAdapterError?: { readonly cause?: { readonly code?: unknown; readonly originalCode?: unknown } } };
    readonly cause?: { readonly code?: unknown; readonly originalCode?: unknown };
  };
  return [
    record.code,
    record.meta?.code,
    record.meta?.driverAdapterError?.cause?.code,
    record.meta?.driverAdapterError?.cause?.originalCode,
    record.cause?.code,
    record.cause?.originalCode,
  ].some((code) => typeof code === "string" && CANCEL_TRANSIENT_DB_CODES.has(code));
}

function defaultStatusMessage(status: WorkOrderStatus): string {
  const labels: Record<WorkOrderStatus, string> = {
    open: "Ordem de servico aberta.",
    assigned: "Ordem de servico atribuida.",
    accepted: "Ordem de servico aceita.",
    on_route: "Operador em deslocamento.",
    on_site: "Operador chegou ao local.",
    in_progress: "Atendimento iniciado.",
    paused: "Atendimento pausado.",
    completed: "Ordem de servico concluida.",
    cancelled: "Ordem de servico cancelada.",
    rejected: "Ordem de servico recusada.",
  };

  return labels[status];
}

function statusEventType(status: WorkOrderStatus) {
  if (status === "cancelled") return "work_order_cancelled" as const;
  if (status === "completed") return "work_order_completed" as const;
  return "work_order_status_changed" as const;
}

// ─── B-SAN3-16 (item 5) — os auxiliares de `recordFieldRequest` ─────────────────────────────────────────────────

/**
 * O efeito que o caller injeta: a fila de Aprovações, chamada ANTES do evento (Emenda 1.1 §2.4). Devolve o id dela.
 * O 3º argumento é a fila da própria unidade (item 67, Emenda 3): em banco, o mesmo `tx` do evento.
 */
export type FieldRequestEffects = {
  readonly openApproval?: (
    workOrder: WorkOrder,
    reason: string,
    approvals: FieldRequestUnit["approvals"],
  ) => Promise<string>;
};

export type FieldRequestOutcome = {
  readonly workOrder: WorkOrder;
  /** `false` quando a repetição durável achou o evento: nada foi gravado nesta chamada. */
  readonly created: boolean;
  /** Só no "não iniciou": quem atribuiu a OS por último, se não for o próprio ator (P8). */
  readonly dispatcherUserId?: string;
  /** O motivo como está (ou ficou) gravado no evento; no "não iniciou", já rotulado em PT-BR. */
  readonly reason: string;
};

// B-LEG-M10-03 (G-1/R4.4) — o desfecho da conclusão com pré-entrada. `accepted` para a escrita nova; `already_applied`
// para o replay durável (mesmo hash), sem nada gravado nesta chamada. O sync traduz o último para o balde já aplicado.
export type TowIntakeCompletionOutcome = {
  readonly status: "accepted" | "already_applied";
  readonly workOrder: WorkOrder;
};

const FIELD_REQUEST_EVENT_TYPES = {
  approval_request: "work_order_approval_requested",
  unable_to_start: "work_order_unable_to_start",
  yard_arrival: "work_order_yard_arrival",
} as const satisfies Record<FieldRequestKind, WorkOrderEventType>;

const FIELD_REQUEST_SOURCE = "mobile_sync";
const FIELD_REQUEST_URGENCIES: readonly string[] = ["low", "normal", "high", "critical"];
const FIELD_REQUEST_LIMITS = { approvalReason: 500, impact: 1000, unableReason: 200, note: 1000 } as const;
const FIELD_REQUEST_FIELD_LABELS: Readonly<Record<string, string>> = {
  reason: "O motivo",
  impact: "O impacto",
  note: "A observação",
};

// P8 (Q4 do §12.2 da Emenda 1) — os 5 motivos fixos do app chegam sem acento (`work_order_detail_screen.dart`,
// `_BlockSheet`); o servidor os rotula em PT-BR correto no evento e no aviso. Motivo fora do mapa segue como veio.
const UNABLE_TO_START_REASON_LABELS: Readonly<Record<string, string>> = {
  "Cliente ausente no local": "Cliente ausente no local",
  "Endereco nao localizado": "Endereço não localizado",
  "Veiculo inacessivel / impedimento": "Veículo inacessível / impedimento",
  "Condicoes de seguranca": "Condições de segurança",
  "Outro motivo": "Outro motivo",
};

type ParsedFieldRequest =
  | {
      readonly kind: "approval_request";
      readonly reason: string;
      readonly impact?: string;
      readonly urgency: string;
      readonly requestedAt?: string;
    }
  | {
      readonly kind: "unable_to_start";
      readonly reason: string;
      readonly note?: string;
      readonly occurredAt?: string;
    }
  | {
      readonly kind: "yard_arrival";
      readonly occurredAt?: string;
    };

function parseFieldRequestBody(kind: FieldRequestKind, body: RawRecord): ParsedFieldRequest {
  const deviceMetadata = isFieldRequestRecord(body.metadata) ? body.metadata : {};
  if (kind === "approval_request") {
    return {
      kind,
      reason: requiredFieldRequestText(body.reason, "reason", FIELD_REQUEST_LIMITS.approvalReason),
      impact: optionalFieldRequestText(body.impact, "impact", FIELD_REQUEST_LIMITS.impact),
      urgency: parseFieldRequestUrgency(body.urgency),
      requestedAt: deviceTime(deviceMetadata.requested_at),
    };
  }
  if (kind === "yard_arrival") return { kind, occurredAt: deviceTime(deviceMetadata.occurred_at) };
  const reason = requiredFieldRequestText(body.reason, "reason", FIELD_REQUEST_LIMITS.unableReason);
  return {
    kind,
    reason: Object.prototype.hasOwnProperty.call(UNABLE_TO_START_REASON_LABELS, reason)
      ? UNABLE_TO_START_REASON_LABELS[reason]!
      : reason,
    note: optionalFieldRequestText(body.note, "note", FIELD_REQUEST_LIMITS.note),
    occurredAt: deviceTime(deviceMetadata.occurred_at),
  };
}

function requiredFieldRequestText(value: unknown, field: string, max: number): string {
  const text = optionalFieldRequestText(value, field, max);
  if (!text) {
    throw new WorkOrderError(400, "WORK_ORDER_INVALID", "required_field", `${FIELD_REQUEST_FIELD_LABELS[field]} é obrigatório.`);
  }
  return text;
}

// Valor que não é texto conta como ausente (a regra de `parseRequiredString` do lote): o obrigatório cai em
// `required_field`, o opcional fica de fora.
function optionalFieldRequestText(value: unknown, field: string, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text.length > max) {
    throw new WorkOrderError(
      400,
      "WORK_ORDER_INVALID",
      "field_too_long",
      `${FIELD_REQUEST_FIELD_LABELS[field]} aceita até ${max} caracteres.`,
    );
  }
  return text || undefined;
}

function parseFieldRequestUrgency(value: unknown): string {
  if (value === undefined || value === null || value === "") return "normal";
  if (typeof value === "string" && FIELD_REQUEST_URGENCIES.includes(value.trim())) return value.trim();
  throw new WorkOrderError(400, "WORK_ORDER_INVALID", "invalid_urgency", "A urgência tem de ser baixa, normal, alta ou crítica.");
}

/** A hora do aparelho só entra como data ISO válida; o resto é descartado (nunca recusa o pedido por isso). */
function deviceTime(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

function isFieldRequestRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldRequestMessage(parsed: ParsedFieldRequest): string {
  if (parsed.kind === "yard_arrival") return "Chegada ao pátio registrada pelo técnico.";
  return parsed.kind === "approval_request"
    ? `Aprovação solicitada pelo técnico: ${parsed.reason}`
    : `Não foi possível iniciar: ${parsed.reason}`;
}

function recordedReason(event: WorkOrderEvent): string {
  return typeof event.metadata.reason === "string" ? event.metadata.reason : "";
}

/**
 * P8 [LEITURA do plano; o B10 mede] — quem recebe o aviso do "não iniciou": o ator do `work_order_assigned` MAIS
 * RECENTE da OS que não é o próprio ator. O despacho atribui com o ator de quem despachou, e a atribuição pela web
 * grava o mesmo evento. A linha do tempo vem em ordem crescente de `createdAt` nas duas persistências.
 */
function lastAssignerOtherThan(timeline: readonly WorkOrderEvent[], actor: WorkOrderActorContext): string | undefined {
  return timeline
    .filter((event) => event.eventType === "work_order_assigned" && event.actorUserId !== actor.userId)
    .at(-1)?.actorUserId;
}
