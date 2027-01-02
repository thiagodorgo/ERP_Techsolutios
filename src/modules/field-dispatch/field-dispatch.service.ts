import { parseOptionalMileage } from "../work-orders/work-order.validators.js";
import { createLogger } from "../../infra/logging/logger.js";
import { createDefaultVehicleService } from "../vehicles/vehicle.service.js";
import { getVehicleAssignmentRepository } from "../vehicle-assignments/index.js";

import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { env } from "../../config/env.js";
import { publishDomainEvent } from "../../infra/events/domain-event.publisher.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import {
  actorMutatesAssignedOnly,
  assignedToActorOperatorIds,
  WORK_ORDER_SERVICE_STARTED,
  WorkOrderError,
  type WorkOrder,
} from "../work-orders/work-order.types.js";
import { WORK_ORDER_STATUS_TRANSITIONS } from "../work-orders/work-order.validators.js";
import {
  createDefaultWorkOrderService,
  createMemoryWorkOrderService,
  getMemoryWorkOrderRepositoryForTests,
  type WorkOrderService,
} from "../work-orders/work-order.service.js";
import {
  createDefaultChecklistService,
  createMemoryChecklistService,
  type ChecklistService,
} from "../checklists/checklist.service.js";
import {
  createDefaultNotificationService,
  createMemoryNotificationService,
  type NotificationService,
} from "../notifications/notification.service.js";
import {
  hasCurrentOperatorAcceptance,
  InMemoryFieldDispatchRepository,
  summarizeFieldDispatches,
  type FieldDispatchRepository,
} from "./field-dispatch.repository.js";
import type { ChecklistRunRole } from "../checklists/checklist.types.js";
import {
  buildFieldDispatchAllocationScopeAuthorizer,
  buildPrismaFieldDispatchWorkOrderScopeResolver,
  type FieldDispatchAllocationScopeAuthorizer,
} from "./field-dispatch-allocation-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { checklistRoleRank, type WorkOrderChecklistLink } from "../work-orders/work-order-checklists.types.js";
import type {
  DispatchChecklistLine,
  FieldDispatch,
  FieldDispatchActorContext,
  FieldDispatchCreateRequest,
  FieldDispatchCreateResult,
  FieldDispatchEvent,
  FieldDispatchStatus,
  FieldDispatchTransitionResult,
  FieldDispatchTxScope,
  ListFieldDispatchesInput,
  ListFieldDispatchesResult,
} from "./field-dispatch.types.js";
import {
  FIELD_DISPATCH_TARGET_ROLES,
  FieldDispatchError,
  FieldDispatchVehicleChoiceError,
  FieldDispatchIdempotencyKeyTakenError,
} from "./field-dispatch.types.js";
import {
  assertNonTerminalStatus,
  assertStatusTransition,
  optionalString,
  parseFieldDispatchStatus,
  parseInitialFieldDispatchStatus,
  parseLimit,
  parseOffset,
  parseOptionalDispatchGroup,
  parseOptionalDispatchPriority,
  parseOptionalIdempotencyKey,
  parseOptionalSearch,
  parseOptionalUuid,
  parseRequiredUuid,
} from "./field-dispatch.validators.js";

const ACCEPTED_OR_LATER: readonly FieldDispatchStatus[] = ["accepted", "on_route", "arrived", "in_service"];

type RawRecord = Record<string, unknown>;

function vehicleChoiceRequired(current: FieldDispatch, fixedOfNew: { id?: string }) {
  return new FieldDispatchVehicleChoiceError({ currentTowVehicleId: current.towVehicleId ?? null, fixedTowVehicleId: fixedOfNew.id ?? null });
}

// B-APP-ACEITE-DESPACHO — a entrada e o desfecho da decisão do técnico (ver `decideAsTechnician`).
export type TechnicianDispatchDecisionInput = {
  readonly dispatchId: string;
  readonly expectedStatus: FieldDispatchStatus;
  readonly nextStatus: "accepted" | "failed";
  readonly reason?: string;
  readonly message: string;
  readonly eventMetadata: Record<string, unknown>;
};

export type TechnicianDispatchDecisionOutcome =
  | { readonly kind: "applied"; readonly dispatch: FieldDispatch; readonly changed?: boolean }
  | { readonly kind: "not_found" }
  | { readonly kind: "not_assigned"; readonly wasPreviouslyAssigned: boolean }
  | { readonly kind: "changed" };

// B-O6R-07c-b1 — os status em que um despacho ainda é "o trabalho em curso" de alguém (a devolução da
// atribuição ao despacho que sobrou, crítica ajuste 4). `draft` não conta: rascunho não atribui.
const ACTIVE_DISPATCH_STATUSES: ReadonlySet<FieldDispatchStatus> = new Set<FieldDispatchStatus>([
  "assigned",
  "accepted",
  "on_route",
  "arrived",
  "in_service",
  "reassigned",
]);

const dispatchLogger = createLogger();

// `D-07CB1-TRAVA-ATE-B2` + `D-DESP-INICIO-ATENDIMENTO` (decisões do dono, 17/10) — o atendimento começa em "No local":
// no DESPACHO é `arrived` (e o que vem depois, `in_service`); na OS é `on_site` (e `in_progress`, `paused`). Até o
// `B-O6R-07c-b2` existir, trocar o técnico daí em diante é RECUSADO (409), com a mensagem de que precisa de
// autorização; antes de "No local" (inclusive `on_route`), a troca vale na hora.
//
// B-O6R-07c-b1 ciclo 2 (P-TRAVA) — a trava mora num ponto só, `WorkOrderService.assertTechnicianChangeAllowed`, e a
// pergunta é sobre a OS INTEIRA: OS em `on_site`/`in_progress`/`paused` (`WORK_ORDER_SERVICE_STARTED`, de
// `work-order.types`) OU existe despacho ATIVO desta OS em `arrived`/`in_service` (este conjunto, respondido por
// `hasActiveDispatchAtSite` abaixo). O despacho pergunta; a OS decide.
const DISPATCH_SERVICE_STARTED: ReadonlySet<FieldDispatchStatus> = new Set<FieldDispatchStatus>(["arrived", "in_service"]);

// Ω3-c (port do crítico, Req C) — resolve o snapshot congelável de um checklist SEM que este módulo
// importe `checklists` diretamente (dependency-inverted; a raiz de composição injeta o resolver).
// Retorna null quando não há template publicado — o despacho segue sem checklist.
export type ChecklistSnapshotResolver = (tenantId: string, checklistId: string) => Promise<Record<string, unknown> | null>;

// D-CHK-DISPATCH-CREATE — provisiona a RUN do checklist como EFEITO DE DOMÍNIO do despacho (mesmo padrão de
// inversão de dependência do resolver de snapshot: a raiz de composição injeta um provisioner que fala com
// `checklists`, sem este módulo importar aquele). Deve ser IDEMPOTENTE (chave determinística por OS+checklist):
// re-despacho/reassign da mesma OS NÃO cria run duplicada. Sem injeção → no-op (despacho segue sem run).
export type ChecklistRunProvisioner = (input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly workOrderId: string;
  readonly checklistId: string;
  // CHECKLIST P1 PR-04c (§8/§9) — a FASE da linha que originou a execução. Entra na `client_run_key` (a
  // identidade da vistoria passou a incluir a fase) e é carimbada na própria execução.
  readonly role: ChecklistRunRole;
}) => Promise<void>;

// CHECKLIST P1 PR-04c (ciclo 4) — A PERGUNTA QUE O DESPACHO PRECISA FAZER: **esta vistoria foi ao campo?**
//
// Três ciclos desta fatia responderam essa pergunta com substitutos, e todos os substitutos erram:
//
//  · "dá para criar?" (TENTAR provisionar) — responde, mas ESCREVE. `provisionChecklistRun` pode criar
//    (basta uma publicação concorrente na janela entre `resolveChecklistSnapshot` e o laço) e pode carimbar
//    (`stampRunRole`, na adoção da chave legada). Auditoria que muta o que audita não é auditoria; e criar
//    aqui violaria a escolha (b) do §7.3, que reserva a execução à linha primária.
//  · "está congelada?" (`frozenSnapshot !== null`) — erra nas DUAS direções, porque quem congela e quem
//    provisiona são caminhos diferentes: o `create` é FAIL-OPEN (congela e a provisão pode falhar), logo
//    existe linha CONGELADA com zero execução; e o `reassign` provisiona SEM congelar (é read-only sobre
//    snapshots — ver `provisionChecklistRunForDispatch`), logo existe EXECUÇÃO VIVA com zero congelamento.
//    Este segundo estado é o de toda ordem legada recuperada por reatribuição — hoje, o universo inteiro.
//
// Por isso a pergunta ganhou um verbo próprio, READ-ONLY, com a mesma inversão de dependência do
// provisionador: a raiz de composição o constrói a partir do `ChecklistService`, e este módulo não importa
// aquele. Consulta as MESMAS duas chaves do provisionador — a com fase e, só para `generic`, a LEGADA —
// porque a pergunta é sobre a mesma identidade de vistoria que o provisionamento grava.
//
// NUNCA lança por decisão de negócio: `false` é "não existe execução". Um erro que escape daqui é falha de
// INFRAESTRUTURA, e o chamador o trata como tal (nunca como fato de negócio na tela do campo).
export type ChecklistRunLookup = (input: {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly workOrderId: string;
  readonly checklistId: string;
  readonly role: ChecklistRunRole;
}) => Promise<boolean>;

/** O alvo de um dos eventos que o despacho escreve na história da ORDEM: modelo + etapa daquela linha. */
export type WorkOrderChecklistSetEventInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly workOrderId: string;
  readonly checklistId: string;
  readonly role: ChecklistRunRole;
};

// CHECKLIST P1 PR-04c (§7) — o CONJUNTO de vistorias da ordem de serviço, visto pelo despacho.
//
// Os quatro verbos viajam JUNTOS num porto só, e isso é proposital: quem entrega o conjunto assume também o
// congelamento das linhas que não viram execução e a linha do tempo delas. Fosse um porto por verbo, daria
// para ligar a leitura e "esquecer" a auditoria — e a escolha (b) do §7.3 (persistir N, provisionar 1) só é
// honesta porque a vistoria diferida APARECE.
//
// O porto é OBRIGATÓRIO no construtor (não mais um parâmetro opcional), e isso é a correção de um buraco real:
// enquanto ele era opcional, as duas raízes de composição de PRODUÇÃO montavam o serviço sem ele e o despacho
// enxergava toda ordem pela visão sintética. Numa ordem cuja linha primária tenha fase CONCRETA — o ajuste do
// operador já cria uma — a execução nascia carimbada `generic`, proveniência ERRADA gravada em cima de prova e
// INCORRIGÍVEL (o carimbo de fase nunca sobrescreve), e no dia em que o porto fosse ligado a linha pediria a
// sua própria chave, daria miss, e nasceria uma segunda execução — uma unidade FATURADA nova. Com o parâmetro
// obrigatório, compor sem porto virou erro de compilação em vez de dano silencioso em produção.
//
// INTEGRAÇÃO: `load` tem, de propósito, a assinatura de `WorkOrderService.listChecklistLinks` — ligar o porto é
// devolver o que aquele método já devolve, sem tradução no meio.
export type WorkOrderChecklistSetPort = {
  /**
   * As linhas VIVAS da ordem, já na ordem de precedência (menor `order_index` primeiro, desempate por
   * `created_at`/`id`). Lista vazia ⇒ o despacho cai na visão sintética da ordem antiga.
   */
  readonly load: (tenantId: string, workOrderId: string) => Promise<readonly WorkOrderChecklistLink[]>;
  /**
   * Congela o formulário das linhas que NÃO são a primária (a primária já é congelada por
   * `WorkOrderService.freezeChecklistSnapshot`, que grava o espelho da ordem e a linha primária na mesma
   * escrita).
   *
   * Por que congelar uma vistoria que não vai a campo agora: o freeze é a garantia de que o técnico responde o
   * formulário como publicado no INSTANTE do despacho. Congelar só a primária deixaria a vistoria de entrega
   * sem essa garantia, e quando ela for provisionada (PR do app) seria congelada com um formulário de outra
   * época. Congelar N custa uma coluna JSONB e ZERO faturamento; não congelar custa a garantia.
   */
  readonly freeze: (input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly workOrderId: string;
    readonly entries: readonly {
      readonly checklistId: string;
      readonly role: ChecklistRunRole;
      readonly snapshot: Record<string, unknown> | null;
    }[];
  }) => Promise<void>;
  /**
   * Registra na história da ORDEM que uma vistoria do conjunto ficou para depois. É o que impede a escolha (b)
   * de ser silêncio: a linha do tempo da ORDEM (`work_order_events`, não a do despacho) é a que o aplicativo de
   * campo lê, então o guincheiro vê que existe uma segunda vistoria mesmo antes de o app saber abri-la.
   *
   * A implementação de produção (`buildWorkOrderChecklistSetPort`) grava nessa tabela; é a única que as duas
   * raízes de composição ligam. Um dublê de teste pode só contar chamadas — daí a suíte que exercita a
   * composição REAL e confere o evento na timeline da ordem, e não apenas a chamada ao porto.
   */
  readonly recordDeferred: (input: WorkOrderChecklistSetEventInput) => Promise<void>;
  /**
   * ALTA 9 — a VISTORIA PROMETIDA QUE NÃO FOI. O modelo foi arquivado/despublicado entre a criação da ordem e o
   * despacho: não há formulário para congelar, a vistoria não vai a campo, e antes desta fatia isso era um `if`
   * que não entrava — sumiço sem nenhuma linha, descoberto só no litígio.
   *
   * Simétrico ao `recordDeferred` e pela mesma razão: a falha JÁ era registrada na timeline do DESPACHO (que
   * serve o escritório) e notificada ao operador; o que faltava era o lado que chega a quem está com o veículo
   * na mão. Escrever em `work_order_events` é escrever na tela do guincheiro sem uma linha de Dart.
   */
  readonly recordMissingAtDispatch: (input: WorkOrderChecklistSetEventInput) => Promise<void>;
};

// D-CHK-DISPATCH-CREATE (achado MÉDIA do crítico, item 3b) — quando a provisão da run FALHA (fail-open), além
// do evento durável na timeline emite-se uma NOTIFICAÇÃO ao operador para a falha não ficar invisível. A aresta
// field-dispatch→notifications vive só na raiz de composição (dependency-inverted, como o provisioner): a raiz
// injeta um notifier que fala com o motor de notificações. Sem injeção → no-op. Best-effort (nunca 500).
export type ChecklistRunFailureNotifier = (input: {
  readonly tenantId: string;
  readonly recipientUserId: string;
  readonly workOrderId: string;
  readonly dispatchId: string;
  readonly checklistId: string;
  readonly reasonCode: string;
}) => Promise<void>;

export class FieldDispatchService {
  constructor(
    private readonly repository: FieldDispatchRepository,
    private readonly workOrderService: WorkOrderService,
    private readonly coreService: ICoreSaasService,
    private readonly resolveChecklistSnapshot: ChecklistSnapshotResolver = async () => null,
    private readonly provisionChecklistRun: ChecklistRunProvisioner = async () => {},
    private readonly notifyChecklistRunFailure: ChecklistRunFailureNotifier = async () => {},
    // OBRIGATÓRIO (CHECKLIST P1 PR-04c): ver a razão inteira no comentário de `WorkOrderChecklistSetPort`.
    // Parâmetro sem default depois de parâmetros com default é legal e é o ponto: nenhuma raiz de composição
    // consegue mais montar o despacho "esquecendo" o conjunto de vistorias.
    private readonly workOrderChecklistSet: WorkOrderChecklistSetPort,
    // OBRIGATÓRIO pela mesma razão, e não por simetria: um default aqui seria uma resposta INVENTADA sobre
    // prova. `async () => false` faria toda ordem de uma raiz desatenta declarar ao guincheiro que a vistoria
    // que ele tem na mão não foi enviada; `async () => true` calaria a vistoria que de fato sumiu. Não existe
    // default honesto para "esta vistoria foi ao campo?", então compor sem a leitura é erro de compilação.
    private readonly hasChecklistRun: ChecklistRunLookup,
    // B-MAPA-OPERADOR-ALOCA — autorizador de escopo do `operator` (opção A). OBRIGATÓRIO pela mesma razão do
    // `hasChecklistRun`: não existe default honesto para "este operador pode alocar esta OS?". `async () => true`
    // devolveria a qualquer operador o poder de alocar em qualquer OS do tenant (o furo que o bloco fecha);
    // `async () => false` bloquearia toda criação e ativação. Compor sem o autorizador é erro de compilação.
    private readonly allocationScopeAuthorizer: FieldDispatchAllocationScopeAuthorizer,
    private readonly reachUsers: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  async list(actor: FieldDispatchActorContext, query: RawRecord): Promise<ListFieldDispatchesResult> {
    const input: ListFieldDispatchesInput = {
      tenantId: actor.tenantId,
      status: query.status ? parseFieldDispatchStatus(query.status) : undefined,
      workOrderId: parseOptionalUuid(query.workOrderId, "workOrderId"),
      operatorUserId: parseOptionalUuid(query.operatorUserId, "operatorUserId"),
      search: parseOptionalSearch(query.search),
      group: parseOptionalDispatchGroup(query.group),
      priority: parseOptionalDispatchPriority(query.priority),
      includeSummary: query.includeSummary === "true",
      readWorkOrderFields: actor.permissions.includes("work_orders:read"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    const readScope = await this.workOrderService.readScopeFor(actor); // B-WO-LEITURA:despacho-lista
    if (!readScope) {
      // B-SEG-OS-PATIO — o despacho segue o pátio da OS dele; `undefined` = empresa inteira.
      const workOrderYardRead = await this.workOrderService.yardReadScopeFor(actor);
      return this.repository.list({ ...input, ...(workOrderYardRead ? { workOrderYardRead } : {}) });
    }
    // Papel de campo: o alvo é IMPOSTO (pedir outro operador é a interseção vazia, como `?assignedUserId=<colega>` no
    // B-SAN3-13), e só o despacho cuja OS ainda é dele (D-WO-LEITURA-DESPACHO-ALVO, emenda 1). `actor.userId` fora da
    // forma de UUID não chega a consultar o banco (`operator_user_id` é `@db.Uuid`): o repositório Prisma devolve a
    // página vazia, como `assignedToActorUuidOperatorIds` faz na lista de OS (o precedente que o plano cita).
    if (input.operatorUserId && input.operatorUserId !== actor.userId) {
      return {
        items: [], total: 0, limit: input.limit, offset: input.offset,
        summary: input.includeSummary ? summarizeFieldDispatches(new Map(), 0) : undefined,
      };
    }
    return this.repository.list({ ...input, operatorUserId: actor.userId, workOrderAssignedOperatorIn: assignedToActorOperatorIds(readScope) });
  }

  async create(actor: FieldDispatchActorContext, body: RawRecord): Promise<FieldDispatch> {
    return (await this.createOrReplay(actor, body)).dispatch;
  }

  // B-O6R-09 (P3 do plano v2) — a criação com chave de repetição opcional. `replayed: true` quando a chave já criou um
  // despacho com o MESMO pedido: devolve esse despacho como ele está agora, sem escrita, sem evento, sem atribuição e
  // sem evento de domínio (o controlador responde 200 sem nova auditoria).
  async createOrReplay(actor: FieldDispatchActorContext, body: RawRecord): Promise<FieldDispatchCreateResult> {
    const workOrderId = parseRequiredUuid(body.workOrderId, "workOrderId");
    const operatorUserId = parseRequiredUuid(body.operatorUserId ?? body.operatorId ?? body.userId, "operatorUserId");
    const explicitTowVehicleId = body.towVehicleId === null ? null : parseOptionalUuid(body.towVehicleId, "towVehicleId");
    const status = parseInitialFieldDispatchStatus(body.status);
    const idempotencyKey = parseOptionalIdempotencyKey(body.idempotencyKey);

    // P3 — a pré-consulta vem antes de qualquer leitura de negócio e de qualquer escrita (freeze, vistoria): a repetição
    // de um pedido que já deu certo não depende do estado de hoje da OS.
    if (idempotencyKey !== undefined) {
      const replay = await this.findReplay(actor, idempotencyKey, { workOrderId, operatorUserId, towVehicleId: explicitTowVehicleId, status });
      if (replay) return replay;
    }

    // B-SEG-OS-PATIO — só se despacha a OS que a pessoa lê, seja qual for o perfil: a de fora do alcance responde como a inexistente.
    if (!(await this.workOrderStillAssigned(actor, workOrderId))) throw dispatchWorkOrderNotFoundError(); // OS-PATIO:despacho-criar
    const workOrder = await this.assertWorkOrderBelongsToTenant(actor, workOrderId);
    await this.assertAllocationScope(actor, workOrder); // B-MAPA-OPERADOR-ALOCA:criar
    await this.assertOperatorBelongsToTenant(actor, operatorUserId);
    // B-O6R-07c-b1 (crítica, ajuste 3) — o despacho que nasce `assigned` atribui a OS: OS encerrada é recusada
    // ANTES de qualquer escrita (freeze, vistoria, despacho). O rascunho não atribui e passa.
    if (status !== "draft") {
      this.assertWorkOrderNotTerminal(workOrder);
      // P-TRAVA (ciclo 2) — pré-checagem pela trava ÚNICA da OS, antes do freeze, da vistoria e do despacho. A
      // chamada autoritativa é a de `assignFromDispatch`; esta só evita escrever o que seria desfeito.
      await this.workOrderService.assertTechnicianChangeAllowed(actor, workOrder, {
        userId: operatorUserId,
        operatorId: operatorUserId,
      });
    }

    const requestedTowVehicleId = explicitTowVehicleId === undefined ? (await this.workOrderService.isVehicleServiceStarted(workOrder, (tenantId, workOrderId) => hasVehicleDispatchAtSiteIn(this.repository, tenantId, workOrderId)) ? await previousAttemptVehicleIn(this.repository, actor.tenantId, workOrder) : workOrder.vehicleId) : explicitTowVehicleId; // VIATURA-TRAVA:omitida
    await this.assertPreviousVehicleKept(actor, workOrder, requestedTowVehicleId ?? null); // VIATURA-TRAVA:criar-pre
    const towVehicle = await this.resolveDispatchVehicle(actor, operatorUserId, requestedTowVehicleId);
    const towVehicleId = towVehicle.id;

    // Resolve os modelos antes de abrir a transação. O gancho congela a OS e as vistorias depois do INSERT.
    const lines = await this.loadDispatchChecklistLines(actor, workOrder);
    const frozen = await Promise.all(
      lines.map(async (line) => ({
        line,
        snapshot: await this.resolveChecklistSnapshot(actor.tenantId, line.checklistId),
      })),
    );

    const primary = frozen[0];
    const secondary = frozen.slice(1);
    const freezable = secondary.filter(({ snapshot }) => snapshot !== null);

    // Um conflito do INSERT recusa o despacho antes de atribuir a OS ou congelar as vistorias.
    // No Prisma, o gancho e a atualização do chamado fazem parte da mesma transação.
    // P3, a corrida: outro pedido com a mesma chave está com a transação aberta → este INSERT espera no índice único.
    // Se aquele faz commit, este recebe a chave tomada e devolve o vencedor (a captura fica FORA da transação, que já
    // voltou). Se aquele volta, este segue e cria o seu — nunca vê um despacho que foi desfeito.
    // Emenda 4 (P6) — o perfil de campo do técnico é lido ANTES da mãe: dentro dela, nada usa outra conexão.
    const createOperatorId = status === "draft" ? undefined : await this.workOrderService.resolveDispatchOperatorId(actor, operatorUserId);
    let dispatch: FieldDispatch;
    try {
      ({ dispatch } = await this.repository.createWithEvent(
        {
          dispatch: {
            tenantId: actor.tenantId,
            workOrderId,
            operatorUserId,
            towVehicleId,
            status,
            observation: optionalString(body.observation),
            reason: optionalString(body.reason),
            createdBy: actor.userId,
            updatedBy: actor.userId,
            metadata: { vehicleSource: towVehicle.source, fixedVehicleSkipped: towVehicle.skipped },
          },
          event: {
            eventType: "field_dispatch_created",
            toStatus: status,
            actorUserId: actor.userId,
            message: "Despacho operacional criado.",
            metadata: {
              operatorUserId,
              towVehicleId: towVehicleId ?? null,
              vehicleSource: towVehicle.source,
            },
          },
          idempotencyKey,
        },
        {
          beforeCommit: async (created, scope) => {
            await this.assertPreviousVehicleKept(actor, workOrder, created.towVehicleId, { scope, dispatchId: created.id }); // VIATURA-TRAVA:criar-tx
            if (status !== "draft") {
              await this.assignWorkOrderForDispatch(
                actor,
                {
                  workOrderId: created.workOrderId,
                  operatorUserId: created.operatorUserId,
                  dispatchId: created.id,
                  source: "field_dispatch",
                  operatorId: createOperatorId,
                },
                scope,
              );
            }

            // Preserva o formulário congelado quando o modelo deixou de estar publicado.
            await this.workOrderService.freezeChecklistSnapshot(
              actor,
              workOrder.id,
              primary?.snapshot ?? primary?.line.frozenSnapshot ?? null,
              scope.workOrders,
            );
            if (freezable.length > 0) {
              const input = {
                tenantId: actor.tenantId,
                actorUserId: actor.userId,
                workOrderId: workOrder.id,
                entries: freezable.map(({ line, snapshot }) => ({
                  checklistId: line.checklistId,
                  role: line.role,
                  snapshot,
                })),
              };
              if (scope.workOrders) {
                await scope.workOrders.freezeChecklistLinkSnapshots(input);
              } else {
                await this.workOrderChecklistSet.freeze(input);
              }
            }
          },
        },
      ));
    } catch (error) {
      if (idempotencyKey !== undefined) {
        const request = { workOrderId, operatorUserId, towVehicleId: explicitTowVehicleId, status };
        if (error instanceof FieldDispatchIdempotencyKeyTakenError) {
          return await this.replayCreate(actor, idempotencyKey, request);
        }
        // Se os dois índices puderem colidir, o Postgres pode reportar o da OS primeiro.
        if (error instanceof FieldDispatchError && error.reason === "active_dispatch_exists") {
          const replay = await this.findReplay(actor, idempotencyKey, request);
          if (replay) return replay;
        }
      }
      throw error;
    }

    // D-CHK-DISPATCH-CREATE — EFEITO DE DOMÍNIO NÃO-AMPLIFICADOR: depois de confirmar o despacho, provisiona a execução da
    // vistoria ligada à OS, SÓ quando há modelo publicado (mesma condição do freeze: linha viva E
    // `snapshot != null`). A autoridade é `field_dispatch:create` (já exigida na rota) — este efeito NÃO
    // re-checa `checklist_runs:create` do despachante (o provisioner chama o serviço de domínio, que não faz
    // checagem de permissão), então não amplifica permissão. Nem o conjunto muda isso: N vistorias continuam
    // sendo ZERO verificações de permissão a mais. FAIL-OPEN: a falha ao criar a execução NÃO bloqueia o
    // despacho; o erro é guardado para AUDITAR na timeline abaixo (nunca engolido em silêncio — senão o
    // guincheiro baixaria a OS sem execução e o checklist se perderia, que é o data-loss que aquele PR
    // consertou).
    //
    // CHECKLIST P1 PR-04c (§7.3, escolha (b) da junta) — SÓ A LINHA PRIMÁRIA VIRA EXECUÇÃO.
    // Medido no app de campo: nenhuma navegação em `lib/` passa `kind=delivery` e nenhuma tela alcança a de
    // comparação; a tela de detalhe mostra UM cartão de vistoria e a trava de conclusão fala do checklist
    // singular. Provisionar N execuções hoje entregaria N unidades FATURADAS que ninguém consegue preencher — e
    // execução vazia entra AUTOMATICAMENTE no dossiê de custódia, que é prova jurídica lida por autoridade.
    // Errar por diferir é aditivo e curável (o formulário certo já está congelado); errar por provisionar cobra
    // e polui prova, e nenhum dos dois se desfaz.
    let checklistRunProvisionError: unknown;
    if (primary && primary.snapshot) {
      try {
        await this.provisionChecklistRun({
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          workOrderId: workOrder.id,
          checklistId: primary.line.checklistId,
          role: primary.line.role,
        });
      } catch (error) {
        checklistRunProvisionError = error;
      }
    }

    // B-SAN3-14 (P2; decisão A do dono, `D-PORTAO-9-RECOMENDACOES-1011`: a vistoria de entrega nasce no despacho) — A
    // ENTREGA CONGELADA NESTE DESPACHO TAMBÉM VIRA EXECUÇÃO. A premissa da escolha (b) do §7.3 ("o app não alcança a
    // entrega") cai neste bloco: o app passa a abrir a entrega pela tela de execução, casando por (modelo, fase), e o
    // app antigo não a vê (porta `roleAware` da lista). Só a linha `delivery` com snapshot NESTE despacho: linha sem
    // congelamento nunca vai a campo (BLOQ 3). As outras secundárias seguem diferidas. Mesma autoridade, mesma
    // idempotência (a chave carrega a fase) e o mesmo fail-open auditado da primária. A OS concluída sem a entrega é
    // recusada no servidor (trava de conclusão, `work-order.service.ts`), para a entrega vazia não ir ao dossiê.
    const deliveryLines = secondary.filter(({ line, snapshot }) => line.role === "delivery" && snapshot !== null);
    const deliveryProvisionErrors: { readonly checklistId: string; readonly error: unknown }[] = [];
    for (const { line } of deliveryLines) {
      try {
        await this.provisionChecklistRun({
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          workOrderId: workOrder.id,
          checklistId: line.checklistId,
          role: line.role,
        });
      } catch (error) {
        deliveryProvisionErrors.push({ checklistId: line.checklistId, error });
      }
    }

    // As vistorias que NÃO viraram execução neste despacho, cada uma com a sua razão. Nenhuma some em silêncio:
    // a de modelo despublicado vira falha auditada (ALTA 9) e a diferida vira linha na história da ordem.
    //
    // ALTA 2 (ciclo 2 da revisão) — O AVISO SÓ SAI QUANDO O FATO NEGATIVO É VERDADEIRO.
    //
    // "Não há snapshot novo para congelar" não é o mesmo fato que "a vistoria não foi ao técnico". Uma ordem
    // despachada com sucesso, com a execução criada e o guincheiro respondendo, cujo modelo foi arquivado
    // DEPOIS: no re-despacho, `snapshot === null` — e a timeline da ORDEM (a que o aplicativo baixa) recebia
    // "Uma vistoria da coleta não foi enviada ao técnico: o modelo não está publicado". ELA FOI. É exatamente a
    // classe que o comentário do `provisionChecklistRunForDispatch` condena ("auditoria que afirma um fato
    // negativo falso é pior que auditoria ausente").
    //
    // CICLO 4 — O LAÇO PASSOU A FAZER A PERGUNTA CERTA, EM VEZ DE ADIVINHAR POR UM SUBSTITUTO.
    //
    // O ciclo 2 discriminou por `frozenSnapshot !== null` (lendo congelamento como envio) e o ciclo 3 inverteu
    // para `frozenSnapshot === null` (lendo ausência de congelamento como ausência de envio). Os dois erram,
    // porque CONGELAR e PROVISIONAR são caminhos diferentes: o `create` é fail-open (congela e a provisão pode
    // falhar ⇒ congelada sem execução) e o `reassign` provisiona sem congelar (⇒ execução sem congelamento —
    // o estado de toda ordem legada recuperada por reatribuição). E o ciclo 3 respondia TENTANDO provisionar,
    // o que escreve: uma publicação concorrente na janela entre a resolução do snapshot e este laço fazia o
    // `createRun` ter sucesso e nascer uma execução SECUNDÁRIA — unidade faturada nova, execução vazia no
    // dossiê de custódia e a escolha (b) do §7.3 violada por uma corrida.
    //
    // Agora a pergunta é feita direto e por LEITURA: existe execução desta vistoria? A decisão é uma só, sem
    // ramo estreito, e `frozenSnapshot` saiu dela — ele nunca foi a resposta.
    //
    //   snapshot vivo    ⇒ nada a declarar (a vistoria está publicada; a primária virou execução acima)
    //   execução existe  ⇒ SILÊNCIO, e agora o silêncio é verdadeiro
    //   nenhuma das duas ⇒ a vistoria prometida não foi, e a linha é verdadeira
    //
    // A leitura FALHANDO é o terceiro caso, e não pode ser confundido com os outros dois: incidente de
    // servidor não é decisão da organização. Ele vira `unexpected` só na timeline do DESPACHO, jamais na
    // história da ORDEM — a mesma regra que o `reassign` já pratica e escreve no próprio comentário 300 linhas
    // abaixo ("falha de infraestrutura NÃO vira linha na tela do campo").
    //
    // B-SAN3-14 (R-A11) — a entrega deixou de ser diferida: ela virou execução acima.
    const deferredLines = secondary
      .filter(({ line, snapshot }) => snapshot !== null && line.role !== "delivery")
      .map(({ line }) => line);
    const unpublishedLines: DispatchChecklistLine[] = [];
    const lookupFailedLines: DispatchChecklistLine[] = [];

    for (const { line, snapshot } of frozen) {
      if (snapshot !== null) continue;

      let alreadyInField: boolean;
      try {
        alreadyInField = await this.hasChecklistRun({
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          workOrderId: workOrder.id,
          checklistId: line.checklistId,
          role: line.role,
        });
      } catch {
        lookupFailedLines.push(line);
        continue;
      }

      if (!alreadyInField) {
        unpublishedLines.push(line);
      }
    }

    // D-CHK-DISPATCH-CREATE — auditoria FAIL-OPEN: se a provisão da execução falhou acima, registra a falha na
    // timeline do despacho (durável/visível) + notifica o operador. Reason CODIFICADO (§2.8), nunca o
    // error.message cru. O despacho segue 201. (`primary` é garantido não-nulo neste ramo.)
    if (checklistRunProvisionError && primary) {
      await this.recordChecklistRunFailure(
        actor,
        dispatch,
        primary.line.checklistId,
        classifyChecklistProvisionError(checklistRunProvisionError),
      );
    }

    // B-SAN3-14 — a mesma auditoria fail-open para a vistoria de entrega que não nasceu.
    for (const failure of deliveryProvisionErrors) {
      await this.recordChecklistRunFailure(
        actor,
        dispatch,
        failure.checklistId,
        classifyChecklistProvisionError(failure.error),
      );
    }

    // CHECKLIST P1 PR-04c (ALTA 9) — VISTORIA PROMETIDA QUE NÃO FOI.
    //
    // Até aqui, modelo sem publicação era um `if` que simplesmente não entrava (`checklistId && snapshot`):
    // skip SILENCIOSO, fora do caminho de auditoria, que só cobria EXCEÇÃO. Com a regra de aplicabilidade, a
    // vistoria foi prometida no nascimento da ordem; se o modelo for arquivado ou despublicado entre a criação
    // e o despacho, ela sumia sem uma linha na história — e ninguém descobria até o litígio. Agora vira falha
    // auditada + notificação, com razão codificada. O `event_type` já era admitido pelo CHECK (migração
    // 20260858000000): sem migração nova.
    //
    // DOIS registros, dois públicos, e nenhum dos dois é redundante: a timeline do DESPACHO + a notificação
    // servem o escritório (quem despachou precisa agir); `work_order_events` é a timeline da ORDEM, que o
    // aplicativo de campo baixa — é lá que a ausência chega a quem está com o veículo. O laudo do crítico media
    // exatamente isto: só o primeiro existia, e o guincheiro não via nada da vistoria prometida que não veio.
    for (const line of unpublishedLines) {
      await this.recordChecklistRunFailure(actor, dispatch, line.checklistId, "template_not_published");
      await this.workOrderChecklistSet.recordMissingAtDispatch({
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        workOrderId: dispatch.workOrderId,
        checklistId: line.checklistId,
        role: line.role,
      });
    }

    // CICLO 4 — INCIDENTE DE SERVIDOR NÃO VIRA FATO DE NEGÓCIO NA TELA DO CAMPO.
    //
    // A leitura de "esta vistoria foi ao campo?" não respondeu (banco fora do ar, timeout). O que se sabe é
    // que NÃO SE SABE — e escrever `template_not_published` aqui seria afirmar ao guincheiro, no documento
    // que vira prova, uma decisão que a organização não tomou. Um destinatário só, então: a timeline do
    // DESPACHO, que serve o escritório e é quem pode re-despachar. É a mesma regra que o `reassign` já
    // pratica e documenta no `catch` do provisionamento.
    for (const line of lookupFailedLines) {
      await this.recordChecklistRunFailure(actor, dispatch, line.checklistId, "unexpected");
    }

    // CHECKLIST P1 PR-04c (§7.3) — a contrapartida de provisionar só a primária: cada vistoria que ficou para
    // depois APARECE na história da ordem, que o app de campo lê. Diferir em silêncio seria a mesma doença que
    // a decisão do dono nomeia, pelo avesso — efeito sem superfície.
    for (const line of deferredLines) {
      await this.workOrderChecklistSet.recordDeferred({
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        workOrderId: dispatch.workOrderId,
        checklistId: line.checklistId,
        role: line.role,
      });
    }

    await publishDomainEvent(
      "field_dispatch.created",
      {
        entity_type: "field_dispatch",
        entity_id: dispatch.id,
        work_order_id: dispatch.workOrderId,
        operator_user_id: dispatch.operatorUserId,
        status: dispatch.status,
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return { dispatch, replayed: false };
  }

  // B-O6R-09 (P3; R2-02 da crítica r2) — a repetição compara o corpo com o pedido ORIGINAL (do evento de criação), nunca
  // com a linha atual: aceito, reatribuído ou rascunho ativado continuam sendo a mesma criação. Outro conteúdo com a
  // mesma chave → 422, sem escrita. Despacho com chave e sem evento de criação é impossível por P1 → 503, sem escrita.
  private async findReplay(
    actor: FieldDispatchActorContext,
    idempotencyKey: string,
    request: FieldDispatchCreateRequest,
  ): Promise<FieldDispatchCreateResult | undefined> {
    const found = await this.repository.findByIdempotencyKey({ tenantId: actor.tenantId, createdBy: actor.userId, idempotencyKey });
    if (!found) return undefined;
    const { workOrderId, operatorUserId, towVehicleId, status } = request;
    const { dispatch: existing, original } = found;
    if (!original) throw idempotencyRetryError();
    const vehicleDiffers = towVehicleId !== undefined && original.towVehicleId !== (towVehicleId ?? undefined);
    if (
      original.workOrderId !== workOrderId ||
      original.operatorUserId !== operatorUserId ||
      vehicleDiffers ||
      original.status !== status
    ) {
      throw new FieldDispatchError(
        422,
        "FIELD_DISPATCH_IDEMPOTENCY_KEY_REUSED",
        "idempotency_key_reused",
        "This idempotencyKey was already used for a different dispatch request.",
      );
    }
    return { dispatch: existing, replayed: true };
  }

  // A releitura do perdedor da corrida: a chave estava tomada, então o vencedor já fez commit e tem de existir.
  private async replayCreate(
    actor: FieldDispatchActorContext,
    idempotencyKey: string,
    request: FieldDispatchCreateRequest,
  ): Promise<FieldDispatchCreateResult> {
    const replay = await this.findReplay(actor, idempotencyKey, request);
    if (!replay) throw idempotencyRetryError();
    return replay;
  }

  async get(actor: FieldDispatchActorContext, dispatchId: string): Promise<FieldDispatch> {
    const dispatch = await this.repository.findById(actor.tenantId, parseRequiredUuid(dispatchId, "dispatchId"));

    if (!dispatch) {
      throw dispatchNotFoundError();
    }

    return dispatch;
  }

  /**
   * B-WO-LEITURA — o despacho para quem vai LER: para o papel de campo, só o que o tem como ALVO e cuja OS ainda é dele.
   * B-SEG-OS-PATIO — para quem não vê a empresa inteira, só o de OS que a pessoa lê. Os dois recortes resolvem ANTES do
   * `get`: na falha, o despacho que existe e o que não existe respondem o mesmo 503.
   */
  async getOwnTrackingStatus(actor: FieldDispatchActorContext, dispatch: FieldDispatch) {
    if (dispatch.operatorUserId !== actor.userId || dispatch.tenantId !== actor.tenantId) return undefined;
    if (dispatch.status === "completed" || dispatch.status === "cancelled" || dispatch.status === "failed") return "finished";

    const snapshot = await this.repository.readOwnTowTracking?.(actor.tenantId, dispatch.id, actor.userId)
      .catch(() => undefined);
    if (snapshot?.terminal) return "finished";
    if (!snapshot?.capturedAt) return "unavailable";
    return Date.now() - snapshot.capturedAt.getTime() > 15 * 60 * 1000 ? "stale" : "active";
  }

  async getForRead(actor: FieldDispatchActorContext, dispatchId: string): Promise<FieldDispatch> {
    const readScope = await this.workOrderService.readScopeFor(actor);
    const yardRead = await this.workOrderService.yardReadScopeFor(actor);
    const dispatch = await this.get(actor, dispatchId);
    if (readScope && !(dispatch.operatorUserId === actor.userId && (await this.workOrderStillAssigned(actor, dispatch.workOrderId)))) throw dispatchNotFoundError(); // B-WO-LEITURA:despacho-porta
    if (yardRead && !(await this.workOrderStillAssigned(actor, dispatch.workOrderId))) throw dispatchNotFoundError(); // OS-PATIO:despacho-porta
    return dispatch;
  }

  private async workOrderStillAssigned(actor: FieldDispatchActorContext, workOrderId: string): Promise<boolean> {
    try {
      await this.workOrderService.getForRead(actor, workOrderId);
      return true;
    } catch (error) {
      if (error instanceof WorkOrderError && (error.statusCode === 404 || error.statusCode === 400)) return false;
      throw error;
    }
  }

  // B-O6R-09 — o desfecho da transição condicional: o despacho mudou entre a leitura e a escrita → 409, sem nada gravado;
  // sumiu → 404.
  private transitionOutcome(result: FieldDispatchTransitionResult): FieldDispatch {
    if (result.kind === "ok") return result.dispatch;
    if (result.kind === "conflict") {
      throw new FieldDispatchError(
        409,
        "FIELD_DISPATCH_STATUS_CONFLICT",
        "dispatch_changed_concurrently",
        "The dispatch changed while this request was being processed; reload and try again.",
      );
    }
    throw new FieldDispatchError(404, "FIELD_DISPATCH_NOT_FOUND", "not_found", "Dispatch was not found.");
  }

  async changeStageFromMobile(
    actor: FieldDispatchActorContext,
    input: { readonly clientActionId: string; readonly dispatchId: string; readonly status: "arrived" | "in_service" | "completed"; readonly fingerprint: string; readonly mileageStart?: unknown; readonly mileageEnd?: unknown },
  ): Promise<{ readonly kind: "accepted" | "already_applied"; readonly dispatchId: string; readonly workOrderId: string }> {
    if (!actor.permissions.includes("field_dispatch:update")) {
      throw new FieldDispatchError(403, "FORBIDDEN", "permission_required", "The dispatch update permission is required.");
    }
    if (!(["arrived", "in_service", "completed"] as readonly string[]).includes(input.status)) {
      throw new FieldDispatchError(400, "FIELD_DISPATCH_INVALID", "invalid_stage", "The dispatch stage is invalid.");
    }
    if (!this.repository.findMobileStageReceipt || !this.repository.transitionMobileStage) {
      throw new FieldDispatchError(503, "SERVICE_UNAVAILABLE", "stage_sync_unavailable", "Dispatch stage sync is unavailable.");
    }
    const receipt = { tenantId: actor.tenantId, actorUserId: actor.userId, clientActionId: input.clientActionId, fingerprint: input.fingerprint, dispatchId: input.dispatchId.toLowerCase() };
    // Uma colisão é recusada sem devolver dados da pessoa que gravou a chave.
    const replay = await this.repository.findMobileStageReceipt(receipt);
    const current = actorMutatesAssignedOnly(actor) ? await this.get(actor, input.dispatchId) : await this.getForRead(actor, input.dispatchId);
    if (current.operatorUserId !== actor.userId && current.createdBy !== actor.userId) {
      throw new FieldDispatchError(409, "FIELD_DISPATCH_CONFLICT", "not_assigned_to_actor", "Dispatch is no longer assigned to this actor.");
    }
    this.assertDispatchMutationScope(actor, current);
    if (replay) return replay;
    try {
      assertStatusTransition(current.status, input.status);
    } catch (error) {
      // O primeiro envio pode ter confirmado depois da leitura do recibo e outra etapa já avançou.
      // Relê antes de tratar a transição como inválida; a autorização do despacho já foi conferida.
      if (error instanceof FieldDispatchError && error.reason === "invalid_status_transition") {
        const concurrentReplay = await this.repository.findMobileStageReceipt(receipt);
        if (concurrentReplay) return concurrentReplay;
      }
      throw error;
    }
    // Km inválido não pode impedir a conclusão; só valores utilizáveis chegam à unidade transacional.
    const optionalMileage = (value: unknown, field: string) => {
      try { return parseOptionalMileage(value, field); } catch (error) {
        if (error instanceof WorkOrderError && error.reason === "invalid_mileage") return undefined;
        throw error;
      }
    };
    const mileage = input.status === "completed" ? {
      start: optionalMileage(input.mileageStart, "mileageStart"), end: optionalMileage(input.mileageEnd, "mileageEnd"),
    } : undefined;
    const result = await this.repository.transitionMobileStage({
      tenantId: actor.tenantId,
      dispatchId: current.id,
      expected: { status: current.status, operatorUserId: current.operatorUserId },
      patch: { kind: "status", status: input.status, actorUserId: actor.userId },
      event: { eventType: statusEventType(input.status), fromStatus: current.status, toStatus: input.status, actorUserId: actor.userId, message: defaultStatusMessage(input.status) },
      validateOnly: current.status === input.status,
      mileage,
    }, receipt, current.workOrderId);
    if (result.kind === "accepted" && current.status !== input.status) {
      await publishDomainEvent("field_dispatch.status_changed", {
        entity_type: "field_dispatch", entity_id: current.id, work_order_id: current.workOrderId,
        operator_user_id: current.operatorUserId, from_status: current.status, to_status: input.status,
      }, { tenantId: actor.tenantId, actorId: actor.userId });
    }
    return result;
  }

  async changeStatus(actor: FieldDispatchActorContext, dispatchId: string, body: RawRecord): Promise<FieldDispatch> {
    return (await this.changeStatusOrNoop(actor, dispatchId, body)).dispatch;
  }

  // PRE537-01 (pré-revisão do #537) — o mesmo status sem texto não grava nada (R-A3), e quem audita precisa saber disso:
  // `changed: false` quando a chamada foi no-op, para a rota não registrar uma mudança de status que não aconteceu.
  async changeStatusOrNoop(
    actor: FieldDispatchActorContext,
    dispatchId: string,
    body: RawRecord,
  ): Promise<{ readonly dispatch: FieldDispatch; readonly changed: boolean }> {
    const outcome = { changed: false };
    const dispatch = await this.applyStatusChange(actor, dispatchId, body, outcome);
    return { dispatch, changed: outcome.changed };
  }

  private async applyStatusChange(
    actor: FieldDispatchActorContext,
    dispatchId: string,
    body: RawRecord,
    outcome: { changed: boolean },
  ): Promise<FieldDispatch> {
    // B-SEG-OS-PATIO — quem não é de campo só mexe no despacho de OS que lê (o 404 do inexistente); o de campo é cobrado abaixo.
    const current = actorMutatesAssignedOnly(actor) ? await this.get(actor, dispatchId) : await this.getForRead(actor, dispatchId); // OS-PATIO:despacho-situacao
    // B-O6R-07c-b1 (CA8, D-07c-DESPACHO-ALVO) — escopo por objeto ANTES da máquina de estados: o técnico de
    // campo só transiciona o despacho cujo `operatorUserId` é ele mesmo.
    this.assertDispatchMutationScope(actor, current);

    const nextStatus = parseFieldDispatchStatus(body.status);
    const message = optionalString(body.message) ?? defaultStatusMessage(nextStatus);
    const reason = optionalString(body.reason);
    const observation = optionalString(body.observation);


    // B-O6R-09 (R-A3 do plano v2; R2-03 da crítica r2) — a transição para o status ATUAL não escreve: nem linha, nem
    // carimbo, nem evento, nem evento de domínio. Com observação ou motivo, ela é RECUSADA (422), para nunca responder
    // sucesso descartando o texto (o painel "Alterar status" abre no status atual com a observação preenchida). O escopo
    // (403) já foi conferido acima. `validators.ts` não muda: a reatribuição a partir de `reassigned` depende de
    // `from === to` lá.
    if (nextStatus === current.status && (observation || reason)) {
      throw new FieldDispatchError(
        422,
        "FIELD_DISPATCH_STATUS_UNCHANGED",
        "status_unchanged",
        "The dispatch is already in this status; nothing was recorded.",
      );
    }
    if (nextStatus === "accepted") {
      const result = await this.acceptAsTechnician(actor, current, { message, reason, observation });
      outcome.changed = result.kind === "ok";
      if (result.kind !== "noop") return this.transitionOutcome(result);
      return (await this.readRecordedAcceptance(actor, current.id)) ?? this.transitionOutcome({ kind: "conflict" });
    }
    if (nextStatus === current.status) {
      if (["arrived", "in_service", "completed"].includes(nextStatus)) {
        const validation = await this.repository.transitionWithEvent({
          tenantId: actor.tenantId,
          dispatchId: current.id,
          expected: { status: current.status, operatorUserId: current.operatorUserId },
          patch: { kind: "status", status: nextStatus, actorUserId: actor.userId },
          event: { eventType: statusEventType(nextStatus), message },
          validateOnly: true,
        });
        if (validation.kind !== "noop") this.transitionOutcome(validation);
      }
      return current;
    }

    assertStatusTransition(current.status, nextStatus);
    if (nextStatus === "cancelled" && !reason) {
      throw new FieldDispatchError(400, "FIELD_DISPATCH_INVALID", "cancel_reason_required", "reason is required when cancelling a dispatch.");
    }

    // B-O6R-07c-b1 — ativar o rascunho atribui a OS: só quem despacha, e nunca numa OS encerrada.
    if (current.status === "draft" && nextStatus === "assigned") {
      this.assertMayActivateDraft(actor);
      await this.assertOperatorBelongsToTenant(actor, current.operatorUserId);
      const workOrder = await this.assertWorkOrderBelongsToTenant(actor, current.workOrderId);
      await this.assertAllocationScope(actor, workOrder); // B-MAPA-OPERADOR-ALOCA:ativar
      await this.assertPreviousVehicleKept(actor, workOrder, current.towVehicleId); // VIATURA-TRAVA:ativar-pre
      this.assertWorkOrderNotTerminal(workOrder);
      // P-TRAVA (ciclo 2) — a mesma trava, antes de o rascunho sair de `draft`.
      await this.workOrderService.assertTechnicianChangeAllowed(actor, workOrder, {
        userId: current.operatorUserId,
        operatorId: current.operatorUserId,
      });
      await this.assertWorkshopVehicleAvailable(actor, current.towVehicleId ?? undefined);
    }

    // B-O6R-09 (P1/P2/P4 do plano v2) — o status, o carimbo e o evento numa transação só, CONDICIONADA ao status e ao
    // técnico em que esta transição foi validada (inclusive para o técnico: ele não aceita o despacho que acabou de ir
    // para outro). Ativar o rascunho atribui a OS dentro dela (`beforeCommit`): se a OS recusa, o rascunho fica como
    // estava, sem compensação (o antigo `restoreState` saiu).
    const activatesDraft = current.status === "draft" && nextStatus === "assigned";
    const activationWorkOrder = activatesDraft ? await this.assertWorkOrderBelongsToTenant(actor, current.workOrderId) : undefined;
    // Emenda 4 (P6) — o perfil de campo do técnico, lido ANTES da mãe.
    const activationOperatorId = activatesDraft
      ? await this.workOrderService.resolveDispatchOperatorId(actor, current.operatorUserId)
      : undefined;
    const expectedState = { status: current.status, operatorUserId: current.operatorUserId };
    const result = await this.repository.transitionWithEvent(
      {
        tenantId: actor.tenantId,
        dispatchId: current.id,
        expected: expectedState,
        patch: { kind: "status", status: nextStatus, reason, observation, actorUserId: actor.userId },
        event: {
          eventType: statusEventType(nextStatus),
          fromStatus: current.status,
          toStatus: nextStatus,
          actorUserId: actor.userId,
          message,
          metadata: {
            reason,
            observation,
          },
        },
      },
      {
        beforeCommit: activatesDraft
          ? async (activated, scope) => {
              await this.assertPreviousVehicleKept(actor, activationWorkOrder!, activated.towVehicleId, { scope, dispatchId: activated.id }); // VIATURA-TRAVA:ativar-tx
              await this.assignWorkOrderForDispatch(
                actor,
                {
                  workOrderId: activated.workOrderId,
                  operatorUserId: activated.operatorUserId,
                  dispatchId: activated.id,
                  source: "field_dispatch",
                  previousStatus: current.status,
                  operatorId: activationOperatorId,
                },
                scope,
              );
            }
          : undefined,
      },
    );
    const updated = this.transitionOutcome(result);
    outcome.changed = true;

    if (nextStatus === "cancelled" || nextStatus === "failed") {
      await this.moveAssignmentToRemainingDispatch(actor, updated, current.status);
    }

    await publishDomainEvent(
      nextStatus === "cancelled" ? "field_dispatch.cancelled" : "field_dispatch.status_changed",
      {
        entity_type: "field_dispatch",
        entity_id: updated.id,
        work_order_id: updated.workOrderId,
        operator_user_id: updated.operatorUserId,
        from_status: current.status,
        to_status: nextStatus,
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return updated;
  }

  private async assertWorkshopVehicleAvailable(actor: FieldDispatchActorContext, vehicleId: string | undefined): Promise<void> {
    if (!vehicleId) return;
    if (!(await this.dispatchVehicleAvailable(actor, vehicleId))) throw this.towVehicleUnavailable();
  }

  private towVehicleUnavailable() {
    return new FieldDispatchError(422, "FIELD_DISPATCH_TOW_VEHICLE_UNAVAILABLE", "tow_vehicle_unavailable", "Este veículo não está disponível.");
  }

  private async vehicleInMaintenance(actor: FieldDispatchActorContext, vehicleId: string): Promise<boolean> {
    const { createDefaultMaintenanceOrderService } = await import("../maintenance-orders/maintenance-order.service.js");
    return (await createDefaultMaintenanceOrderService()).hasActiveMaintenance(actor, vehicleId);
  }

  private async dispatchVehicleAvailable(actor: FieldDispatchActorContext, vehicleId: string): Promise<"available" | "unavailable"> {
    try {
      const vehicle = await (await createDefaultVehicleService()).getVisible(actor, vehicleId);
      if (!vehicle.isActive) return "unavailable";
      if (await this.vehicleInMaintenance(actor, vehicleId)) return "unavailable";
      return "available";
    } catch { return "unavailable"; }
  }

  private async resolveDispatchVehicle(actor: FieldDispatchActorContext, operatorUserId: string, requestedTowVehicleId: string | null | undefined): Promise<{ id?: string; skipped: boolean; source: "fixed" | "chosen" | "none" }> {
    if (requestedTowVehicleId !== undefined) {
      if (requestedTowVehicleId === null) return { skipped: false, source: "none" };
      if ((await this.dispatchVehicleAvailable(actor, requestedTowVehicleId)) !== "available") throw this.towVehicleUnavailable();
      return { id: requestedTowVehicleId, skipped: false, source: "chosen" };
    }
    const fixed = await (await getVehicleAssignmentRepository()).fixedForOperator(actor.tenantId, operatorUserId);
    if (!fixed) return { skipped: false, source: "none" };
    if ((await this.dispatchVehicleAvailable(actor, fixed.vehicleId)) !== "available") return { skipped: true, source: "none" };
    return { id: fixed.vehicleId, skipped: false, source: "fixed" };
  }

  async decorateTowVehicles(actor: FieldDispatchActorContext, dispatches: readonly FieldDispatch[]): Promise<FieldDispatch[]> {
    const vehicles = await createDefaultVehicleService();
    const summaries = new Map<string, NonNullable<FieldDispatch["towVehicle"]>>();
    for (const vehicleId of new Set(dispatches.map(dispatch => dispatch.towVehicleId).filter((id): id is string => Boolean(id)))) {
      try {
        // Só os carros de despachos já autorizados; não abre a lista nem os benefícios da Frota.
        const vehicle = await vehicles.get(actor, vehicleId);
        summaries.set(vehicleId, { id: vehicle.id, plate: vehicle.plate, model: vehicle.model, type: vehicle.type ?? null });
      } catch { /* Carro antigo ausente não inventa resumo. */ }
    }
    return dispatches.map(dispatch => ({ ...dispatch, towVehicle: dispatch.towVehicleId ? summaries.get(dispatch.towVehicleId) ?? null : null }));
  }

  async changeVehicle(actor: FieldDispatchActorContext, dispatchId: string, body: RawRecord): Promise<{ dispatch: FieldDispatch; changed: boolean }> {
    if (!actor.permissions.includes("field_dispatch:create")) throw new FieldDispatchError(403, "FORBIDDEN", "permission_required", "Acesso não permitido.");
    const current = await this.getForRead(actor, dispatchId);
    assertNonTerminalStatus(current.status); // VEHICLE_CHANGE
    const workOrder = await this.assertWorkOrderBelongsToTenant(actor, current.workOrderId);
    await this.assertAllocationScope(actor, workOrder); // VIATURA-TRAVA:alcance
    if (body.towVehicleId === undefined) throw new FieldDispatchError(400, "FIELD_DISPATCH_INVALID", "tow_vehicle_required", "Escolha uma viatura ou nenhum veículo.");
    const requested = body.towVehicleId === null ? null : parseRequiredUuid(body.towVehicleId, "towVehicleId");
    await this.assertVehicleKept(actor, workOrder, { currentVehicleId: current.towVehicleId, nextVehicleId: requested, reason: "vehicle_change_after_arrival" }); // VIATURA-TRAVA:trocar-pre
    const vehicle = await this.resolveDispatchVehicle(actor, current.operatorUserId, requested);
    if ((vehicle.id ?? null) === current.towVehicleId) return { dispatch: current, changed: false };
    const result = await this.repository.transitionWithEvent({ tenantId: actor.tenantId, dispatchId: current.id,
      expected: { status: current.status, operatorUserId: current.operatorUserId, towVehicleId: current.towVehicleId },
      patch: { kind: "vehicle", towVehicleId: vehicle.id ?? null, actorUserId: actor.userId, metadata: { ...current.metadata, vehicleSource: vehicle.source, fixedVehicleSkipped: false } },
      event: { eventType: "field_dispatch_vehicle_changed", fromStatus: current.status, toStatus: current.status, actorUserId: actor.userId,
        message: "Viatura do chamado alterada.", metadata: { previousTowVehicleId: current.towVehicleId, towVehicleId: vehicle.id ?? null, operatorUserId: current.operatorUserId, vehicleSource: vehicle.source } },
    }, {
      beforeCommit: async (_changed, scope) => {
        await this.assertVehicleKept(actor, workOrder, { currentVehicleId: current.towVehicleId, nextVehicleId: vehicle.id ?? null, reason: "vehicle_change_after_arrival" }, { scope, previousStatus: current.status }); // VIATURA-TRAVA:trocar-tx
      },
    });
    const updated = this.transitionOutcome(result);
    await publishDomainEvent("field_dispatch.vehicle_changed", { entity_type: "field_dispatch", entity_id: updated.id,
      work_order_id: updated.workOrderId, operator_user_id: updated.operatorUserId },
      { tenantId: actor.tenantId, actorId: actor.userId });
    return { dispatch: updated, changed: true };
  }

  async reassign(actor: FieldDispatchActorContext, dispatchId: string, body: RawRecord): Promise<FieldDispatch> {
    const current = await this.getForRead(actor, dispatchId); // OS-PATIO:despacho-reatribuir
    assertNonTerminalStatus(current.status);
    assertStatusTransition(current.status, "reassigned");

    const operatorUserId = parseRequiredUuid(body.operatorUserId ?? body.operatorId ?? body.userId, "operatorUserId");
    const requested = body.towVehicleId === null ? null : parseOptionalUuid(body.towVehicleId, "towVehicleId");
    await this.assertOperatorBelongsToTenant(actor, operatorUserId);
    // B-O6R-07c-b1 — reatribuir o despacho reatribui a OS (`D1-07c` = (c)); OS encerrada é recusada antes.
    const workOrder = await this.assertWorkOrderBelongsToTenant(actor, current.workOrderId);
    this.assertWorkOrderNotTerminal(workOrder);
    // B-O6R-07c-b1 ciclo 2 (P-TRAVA, corolário) — reatribuir à MESMA pessoa não troca ninguém e NÃO ESCREVE nada:
    // nem `repository.reassign` (que mudaria o status para `reassigned` e apagaria a marca de "No local" — a via X1
    // do ciclo 1), nem evento, nem atribuição da OS. Devolve o despacho como está.
    if (operatorUserId === current.operatorUserId) {
      return current;
    }
    // `D-07CB1-TRAVA-ATE-B2` — pré-checagem pela trava ÚNICA da OS, antes de mexer no despacho.
    await this.workOrderService.assertTechnicianChangeAllowed(actor, workOrder, {
      userId: operatorUserId,
      operatorId: operatorUserId,
    });

    const fixedOfNew = await this.resolveDispatchVehicle(actor, operatorUserId, undefined);
    const vehicleSource = current.metadata.vehicleSource ?? "fixed";
    if (vehicleSource === "chosen" && requested === undefined) throw vehicleChoiceRequired(current, fixedOfNew);
    const reassignedVehicleId = requested === undefined ? fixedOfNew?.id : requested ?? undefined;
    const chosen = requested === undefined ? fixedOfNew : await this.resolveDispatchVehicle(actor, operatorUserId, requested);
    const towVehicleId = reassignedVehicleId ?? null;
    await this.assertVehicleKept(actor, workOrder, { currentVehicleId: current.towVehicleId, nextVehicleId: towVehicleId, reason: "vehicle_change_after_arrival" }); // VIATURA-TRAVA:reatribuir-pre

    // B-O6R-09 (P1/P2/P4 do plano v2) — a reatribuição e o evento numa transação só, condicionada ao status e ao técnico
    // validados; a OS é atribuída ao técnico novo dentro dela (`beforeCommit`). Se a OS recusa, o despacho fica
    // EXATAMENTE como estava, inclusive `operator_assigned_at` (o rollback desfaz o efeito do gatilho), e a recusa
    // atravessa — o antigo `restoreState` saiu. O técnico antigo continua com a linha em `work_order_assignments` (é
    // ex-técnico da OS a partir daqui: o trabalho offline dele vira conflito, `D2-07c`).
    const expectedBeforeReassign = { status: current.status, operatorUserId: current.operatorUserId, towVehicleId: current.towVehicleId };
    // Emenda 4 (P6) — o perfil de campo do técnico novo, lido ANTES da mãe.
    const reassignOperatorId = await this.workOrderService.resolveDispatchOperatorId(actor, operatorUserId);
    const result = await this.repository.transitionWithEvent(
      {
        tenantId: actor.tenantId,
        dispatchId: current.id,
        expected: expectedBeforeReassign,
        patch: {
          kind: "reassign",
          operatorUserId,
          towVehicleId,
          metadata: { ...current.metadata, vehicleSource: chosen.source, fixedVehicleSkipped: chosen.skipped },
          reason: optionalString(body.reason),
          observation: optionalString(body.observation),
          actorUserId: actor.userId,
        },
        event: {
          eventType: "field_dispatch_reassigned",
          fromStatus: current.status,
          toStatus: "reassigned",
          actorUserId: actor.userId,
          message: optionalString(body.message) ?? "Despacho operacional reatribuido.",
          metadata: {
            previousOperatorUserId: current.operatorUserId,
            operatorUserId,
            towVehicleId,
            previousTowVehicleId: current.towVehicleId,
            vehicleSource: chosen.source,
            reason: optionalString(body.reason),
          },
        },
      },
      {
        beforeCommit: async (reassigned, scope) => {
          await this.assertVehicleKept(actor, workOrder, { currentVehicleId: current.towVehicleId, nextVehicleId: towVehicleId, reason: "vehicle_change_after_arrival" }, { scope, previousStatus: current.status }); // VIATURA-TRAVA:reatribuir-tx
          await this.assignWorkOrderForDispatch(
            actor,
            {
              workOrderId: reassigned.workOrderId,
              operatorUserId: reassigned.operatorUserId,
              dispatchId: reassigned.id,
              source: "field_dispatch_reassign",
              reason: optionalString(body.reason),
              previousStatus: current.status,
              operatorId: reassignOperatorId,
            },
            scope,
          );
        },
      },
    );
    const updated = this.transitionOutcome(result);

    // D-CHK-DISPATCH-CREATE (achado MÉDIA do crítico, item 3a) — AUTO-RECUPERAÇÃO: o reassign também provisiona
    // a run (idempotente). Se a provisão do create deu certo, o findRunByClientKey a devolve sem duplicar; se
    // FALHOU na criação, reatribuir agora RECRIA a run — o reassign passa a ser um caminho real de recuperação
    // (antes o único retry era um novo despacho). Fail-open + auditado + notificado, igual ao create.
    await this.provisionChecklistRunForDispatch(actor, updated);

    await publishDomainEvent(
      "field_dispatch.reassigned",
      {
        entity_type: "field_dispatch",
        entity_id: updated.id,
        work_order_id: updated.workOrderId,
        operator_user_id: updated.operatorUserId,
        previous_operator_user_id: current.operatorUserId,
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return updated;
  }

  async timeline(actor: FieldDispatchActorContext, dispatchId: string): Promise<readonly FieldDispatchEvent[]> {
    const dispatch = await this.get(actor, dispatchId);

    return this.repository.listTimeline(actor.tenantId, dispatch.id);
  }

  /**
   * B-APP-ACEITE-DESPACHO — o recibo durável de uma decisão enviada pelo app (organização + ator + `client_action_id`),
   * com o despacho como ele está agora. Só o próprio ator acha o próprio recibo.
   */
  async findTechnicianDecisionReceipt(
    actor: FieldDispatchActorContext,
    clientActionId: string,
  ): Promise<{ readonly event: FieldDispatchEvent; readonly dispatch: FieldDispatch | undefined } | undefined> {
    const event = await this.repository.findSyncReceipt(actor.tenantId, actor.userId, clientActionId);
    if (!event) return undefined;
    return { event, dispatch: await this.repository.findById(actor.tenantId, event.dispatchId) };
  }

  /**
   * B-APP-ACEITE-DESPACHO — a decisão do PRÓPRIO técnico sobre o despacho que é dele: aceitar (`accepted`) ou recusar
   * (`failed`). Não lança por escopo: devolve o desfecho para o lote do app decidir o balde, sem revelar nada de quem
   * não é o ator. A transição e o evento (com o recibo interno no metadado) vão numa transação só, condicionada ao
   * status e ao técnico lidos aqui (o CAS do repositório); o perdedor de uma corrida volta como `changed`, sem escrita.
   *
   * - despacho inexistente ou de outra organização → `not_found`;
   * - o despacho não é do ator → `not_assigned`, com `wasPreviouslyAssigned` quando ele já foi o técnico (o evento de
   *   reatribuição que o tirou) — a regra `D2-07c` dos outros lotes do app;
   * - status diferente do que o app viu, ou a OS já não está com o ator → `changed`.
   */
  async decideAsTechnician(
    actor: FieldDispatchActorContext,
    input: TechnicianDispatchDecisionInput,
  ): Promise<TechnicianDispatchDecisionOutcome> {
    const current = await this.repository.findById(actor.tenantId, input.dispatchId);
    if (!current) return { kind: "not_found" };
    if (current.operatorUserId !== actor.userId) {
      const timeline = await this.repository.listTimeline(actor.tenantId, current.id);
      const wasPreviouslyAssigned = timeline.some(
        (event) => event.eventType === "field_dispatch_reassigned" && event.metadata.previousOperatorUserId === actor.userId,
      );
      return { kind: "not_assigned", wasPreviouslyAssigned };
    }
    if (input.nextStatus === "accepted") {
      const result = await this.acceptAsTechnician(actor, current, { message: input.message, metadata: input.eventMetadata, expectedStatus: input.expectedStatus });
      if (result.kind === "not_found") return { kind: "not_found" };
      if (result.kind === "conflict") return { kind: "changed" };
      if (result.kind === "ok") return { kind: "applied", changed: true, dispatch: result.dispatch };
      const recorded = await this.readRecordedAcceptance(actor, current.id);
      return recorded ? { kind: "applied", changed: false, dispatch: recorded } : { kind: "changed" };
    }
    if (current.status !== input.expectedStatus) return { kind: "changed" };
    if (!(await this.workOrderStillAssigned(actor, current.workOrderId))) return { kind: "changed" };
    assertStatusTransition(current.status, input.nextStatus);

    const result = await this.repository.transitionWithEvent({
      tenantId: actor.tenantId,
      dispatchId: current.id,
      expected: { status: current.status, operatorUserId: actor.userId },
      patch: { kind: "status", status: input.nextStatus, reason: input.reason, actorUserId: actor.userId },
      event: {
        eventType: statusEventType(input.nextStatus),
        fromStatus: current.status,
        toStatus: input.nextStatus,
        actorUserId: actor.userId,
        message: input.message,
        metadata: input.eventMetadata,
      },
    });
    if (result.kind === "not_found") return { kind: "not_found" };
    if (result.kind === "conflict" || result.kind === "noop") return { kind: "changed" };
    const updated = result.dispatch;

    if (input.nextStatus === "failed") {
      await this.moveAssignmentToRemainingDispatch(actor, updated, current.status);
    }

    await publishDomainEvent(
      "field_dispatch.status_changed",
      {
        entity_type: "field_dispatch",
        entity_id: updated.id,
        work_order_id: updated.workOrderId,
        operator_user_id: updated.operatorUserId,
        from_status: current.status,
        to_status: input.nextStatus,
      },
      { tenantId: actor.tenantId, actorId: actor.userId },
    );

    return { kind: "applied", dispatch: updated };
  }

  /** A noop is a repeated acceptance only if the re-read dispatch still holds it for this technician. */
  private async readRecordedAcceptance(actor: FieldDispatchActorContext, dispatchId: string): Promise<FieldDispatch | undefined> {
    const dispatch = await this.repository.findById(actor.tenantId, dispatchId);
    if (!dispatch || dispatch.operatorUserId !== actor.userId) return undefined;
    return ACCEPTED_OR_LATER.includes(dispatch.status) && hasCurrentOperatorAcceptance(dispatch) ? dispatch : undefined;
  }

  /** The technician's acceptance records its own timestamp even if the OS already advanced the dispatch. */
  private async acceptAsTechnician(
    actor: FieldDispatchActorContext,
    current: FieldDispatch,
    options: { readonly message: string; readonly metadata?: Record<string, unknown>; readonly expectedStatus?: FieldDispatchStatus; readonly reason?: string; readonly observation?: string },
  ): Promise<FieldDispatchTransitionResult> {
    const { message, metadata, expectedStatus, reason, observation } = options;
    if (current.operatorUserId !== actor.userId) {
      throw new FieldDispatchError(403, "FIELD_DISPATCH_FORBIDDEN", "not_assigned_to_actor", "Only the assigned technician may accept the dispatch.");
    }
    const advanced = ACCEPTED_OR_LATER.includes(current.status);
    if (expectedStatus && current.status !== expectedStatus && !advanced) return { kind: "conflict" };
    if (!advanced) assertStatusTransition(current.status, "accepted");
    const result = await this.repository.transitionWithEvent({
      tenantId: actor.tenantId, dispatchId: current.id,
      expected: { status: current.status, operatorUserId: actor.userId },
      patch: { kind: "accept", status: advanced ? current.status : "accepted", actorUserId: actor.userId, reason, observation },
      event: { eventType: statusEventType("accepted"), fromStatus: current.status, toStatus: "accepted",
        actorUserId: actor.userId, message, metadata },
    }, {
      beforeCommit: (accepted, scope) => this.workOrderService.acceptFromDispatch(actor, accepted.workOrderId, accepted.id, scope.workOrders, { preserveStatus: advanced }),
    });
    if (result.kind === "ok") await publishDomainEvent("field_dispatch.status_changed", {
      entity_type: "field_dispatch", entity_id: result.dispatch.id, work_order_id: result.dispatch.workOrderId,
      operator_user_id: result.dispatch.operatorUserId, from_status: current.status, to_status: result.dispatch.status,
    }, { tenantId: actor.tenantId, actorId: actor.userId });
    return result;
  }

  // D-CHK-DISPATCH-CREATE — provisão IDEMPOTENTE da run a partir de um despacho já existente (usada pelo
  // reassign como auto-recuperação). READ-only sobre snapshots: NÃO re-congela nada (nem a coluna da ordem, nem
  // as linhas do conjunto) — quem congela é o despacho, no instante em que a ordem foi prometida ao campo.
  // Fail-open: erro NÃO é relançado; vira registro auditado + notificação (e, quando o fato é de negócio, linha
  // na história da ordem). Carregar a OS é best-effort — o reassign já concluiu; recriar a execução é cortesia
  // de recuperação, não pré-condição.
  private async provisionChecklistRunForDispatch(
    actor: FieldDispatchActorContext,
    dispatch: FieldDispatch,
  ): Promise<void> {
    let workOrder: WorkOrder | null;
    try {
      workOrder = await this.workOrderService.get(actor, dispatch.workOrderId);
    } catch {
      return;
    }

    // CHECKLIST P1 PR-04c (§7.1.6) — só a PRIMÁRIA, aqui também. O reassign é recuperação da execução que o
    // despacho já prometeu, não uma segunda chance de o conjunto inteiro virar execução.
    //
    // B-SAN3-14 (R-A7) — …e a ENTREGA, que o despacho passou a prometer (P2). Cada linha `delivery` passa pela MESMA
    // trava de congelamento da primária: a entrega acrescentada depois do despacho não vira execução e vira
    // `checklist_not_frozen` na linha do tempo do despacho. As outras secundárias seguem fora.
    const lines = await this.loadDispatchChecklistLines(actor, workOrder);
    const primary = lines[0];
    if (!primary) {
      return;
    }
    const dispatchLines = lines.slice(1);
    const deliveryLines = dispatchLines.filter((line) => line.role === "delivery");

    // CHECKLIST P1 PR-04c (BLOQ 3, §7.4.3) — GUARD DURO: nenhuma linha de junção sem freeze vira execução.
    //
    // O caminho perigoso é exatamente este: o reassign é READ-only sobre snapshots (não re-congela, comentário
    // acima) e roda em TODA reatribuição. Uma vistoria acrescentada ao conjunto DEPOIS do despacho tem
    // `checklist_snapshot` nulo — provisioná-la mandaria ao técnico um formulário que o congelamento nunca viu,
    // e se o modelo mudou nesse intervalo ele preencheria uma versão diferente da que o despacho prometeu.
    // Invariante Ω3-c (E1/E3) quebrado, com a execução ainda por cima FATURADA.
    //
    // A visão sintética (ordem antiga, sem linha de junção) não entra nesta trava: ali não há freeze de linha
    // nenhum para respeitar, e resolver ao vivo é o que faz do reassign um caminho real de recuperação quando a
    // provisão do create falhou.
    //
    // MÉDIA 3 (ciclo 2 da revisão) — A TRAVA NÃO É MUDA. O `return` seco daqui era o mesmo silêncio que o
    // comentário logo abaixo declara eliminado: a reatribuição saía sem provisionar e sem uma linha em nenhuma
    // das duas timelines, e quem reatribuiu ficava achando que a vistoria seguiu junto. O fato é de negócio e é
    // verdadeiro — a vistoria entrou na ordem depois do despacho, então nenhum despacho congelou o formulário
    // dela — e por isso vira registro auditado, com razão própria (`checklist_not_frozen`, NUNCA colapsada em
    // `template_not_published`: o modelo pode estar publicadíssimo).
    //
    // Só a timeline do DESPACHO, de propósito: o destinatário é quem despacha (a correção é re-despachar a
    // ordem, que congela a linha nova). Escrever na timeline da ORDEM usaria a frase de `recordMissingAtDispatch`
    // — "o modelo não está publicado" — que aqui seria falsa.
    if (primary.fromJunction && primary.frozenSnapshot === null) {
      await this.recordChecklistRunFailure(actor, dispatch, primary.checklistId, "checklist_not_frozen");
    } else {
      await this.reprovisionDispatchLine(actor, dispatch, primary);
    }

    for (const delivery of deliveryLines) {
      if (delivery.fromJunction && delivery.frozenSnapshot === null) {
        await this.recordChecklistRunFailure(actor, dispatch, delivery.checklistId, "checklist_not_frozen");
        continue;
      }
      await this.reprovisionDispatchLine(actor, dispatch, delivery);
    }
  }

  // A tentativa de (re)provisionar UMA linha já congelada, no reassign. Ver a doutrina logo abaixo.
  private async reprovisionDispatchLine(
    actor: FieldDispatchActorContext,
    dispatch: FieldDispatch,
    line: DispatchChecklistLine,
  ): Promise<void> {

    // CHECKLIST P1 PR-04c — NÃO HÁ MAIS PRÉ-GATE DE PUBLICAÇÃO AQUI, e a ausência é deliberada.
    //
    // O que existia era `if (!snapshot) return` — resolver o modelo ao vivo e, se ele não estivesse mais
    // publicado, SAIR EM SILÊNCIO. Duas coisas estavam erradas nisso, e nenhuma se conserta reintroduzindo o
    // gate:
    //
    //  1. O silêncio é a doença que a ALTA 9 matou no `create`: a vistoria prometida na criação da ordem some
    //     e ninguém descobre até o litígio. Aqui o sumiço era ainda mais invisível, porque o reassign é o
    //     caminho de RECUPERAÇÃO de quem já teve a provisão do despacho falhando.
    //  2. Um pré-gate dispara ANTES de saber se a execução já existe — e a execução existe no caso normal. Uma
    //     ordem despachada com sucesso cujo modelo foi arquivado DEPOIS geraria, a cada reatribuição, um aviso
    //     dizendo que a vistoria não foi enviada. Ela FOI: o guincheiro está com ela na mão. Auditoria que
    //     afirma um fato negativo falso é pior que auditoria ausente.
    //
    // A ordem certa é a inversa: TENTAR e deixar a tentativa responder. O provisionamento é idempotente e
    // consulta as duas chaves antes de qualquer coisa — execução existente devolve cedo, sem erro e sem
    // registro. Só quando não há execução E o modelo não pode mais ser executado é que se produz uma linha, e
    // ela é verdadeira. (O snapshot congelado da linha não substitui essa pergunta: ele é a prova do que foi
    // prometido, não uma licença para executar um modelo que a organização retirou.)
    //
    // ESTA DOUTRINA É DAQUI, E NÃO SE COPIA PARA O LAÇO DE AUDITORIA DO `create` (ciclo 4 da revisão). Tentar
    // é certo AQUI porque o trabalho do reassign É criar a execução: ele é o caminho de recuperação, e a
    // criação é o resultado desejado. O laço do `create` só AUDITA — criar ali é efeito colateral proibido
    // (§7.3 reserva a execução à primária) e chega a acontecer por corrida, então lá a pergunta é feita por
    // LEITURA (`hasChecklistRun`). Mesma pergunta, instrumentos diferentes, porque o que se pode escrever é
    // diferente. Foi copiar este parágrafo para lá que produziu o BLOQUEANTE 2.
    try {
      await this.provisionChecklistRun({
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        workOrderId: dispatch.workOrderId,
        checklistId: line.checklistId,
        role: line.role,
      });
    } catch (error) {
      const reason = normalizeChecklistProvisionReason(classifyChecklistProvisionError(error));
      await this.recordChecklistRunFailure(actor, dispatch, line.checklistId, reason);

      // Simetria com o `create`: quando a razão é o modelo indisponível, a ausência da vistoria também vai para
      // a história da ORDEM — o técnico que acabou de RECEBER a reatribuição é justamente quem precisa saber
      // que a vistoria prometida não vem. Falha de infraestrutura (`unexpected`) NÃO vira linha na tela do
      // campo: ali só entra fato de negócio, não incidente de servidor.
      if (reason === "template_not_published") {
        await this.workOrderChecklistSet.recordMissingAtDispatch({
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          workOrderId: dispatch.workOrderId,
          checklistId: line.checklistId,
          role: line.role,
        });
      }
    }
  }

  // CHECKLIST P1 PR-04c (§5.3) — o conjunto de vistorias da ordem, com a PRECEDÊNCIA de leitura derivada,
  // nunca gravada: a junção viva manda; sem ela, a ordem antiga é lida como UMA vistoria de fase genérica; sem
  // nem isso, o conjunto é vazio (a ordem sem vistoria de hoje, que segue sendo estado legítimo).
  //
  // A visão sintética é o que permite esta fatia entrar SEM backfill: nenhuma ordem existente é reescrita e,
  // ainda assim, todo o caminho novo passa a valer para elas.
  private async loadDispatchChecklistLines(
    actor: FieldDispatchActorContext,
    workOrder: WorkOrder,
  ): Promise<readonly DispatchChecklistLine[]> {
    const live = await this.workOrderChecklistSet.load(actor.tenantId, workOrder.id);

    if (live.length > 0) {
      // A ordem de precedência é do porto (que conhece `order_index`, `created_at` e `id`). O `sort` aqui é
      // rede secundária e ESTÁVEL: preserva o desempate do porto e só protege contra uma listagem fora de
      // ordem trocar qual vistoria é a primária — que trocaria qual vistoria vai a campo.
      return [...live]
        .sort((a, b) => checklistRoleRank(a.role) - checklistRoleRank(b.role) || a.orderIndex - b.orderIndex)
        .map((link) => ({
          checklistId: link.checklistId,
          role: link.role,
          orderIndex: link.orderIndex,
          fromJunction: true,
          frozenSnapshot: link.checklistSnapshot ?? null,
        }));
    }

    return workOrder.checklistId
      ? [
          {
            checklistId: workOrder.checklistId,
            role: "generic",
            orderIndex: 0,
            fromJunction: false,
            frozenSnapshot: workOrder.checklistSnapshot ?? null,
          },
        ]
      : [];
  }

  // D-CHK-DISPATCH-CREATE — registra a FALHA fail-open da provisão da run: (1) evento DURÁVEL na timeline do
  // despacho (reason CODIFICADO, §2.8 — item 4) e (2) NOTIFICAÇÃO ao operador (item 3b), para a falha não ficar
  // invisível ao guincheiro/operação. Cada efeito é best-effort próprio: a auditoria/notificação NUNCA pode
  // converter-se num 500 com despacho órfão. O conserto PRIMÁRIO do não-500 é a migração 20260858000000 (que
  // admite o event_type novo no CHECK; sem ela o INSERT do evento estouraria 23514); este try/catch é a REDE
  // SECUNDÁRIA. "nunca em silêncio": o registro primário é o evento de timeline — o catch só cobre um erro
  // INESPERADO de escrita (com a migração aplicada, o caminho feliz sempre grava o evento).
  //
  // CHECKLIST P1 PR-04c (ALTA 9) — passa a receber a RAZÃO já classificada, em vez do erro. Motivo: nem toda
  // vistoria que não foi a campo veio de uma exceção. Modelo despublicado entre a criação da ordem e o despacho
  // não lança nada — simplesmente não há formulário para congelar — e antes disso era um `if` que não entrava.
  // Uma vistoria prometida pela regra e não entregue precisa de linha na história nos DOIS casos.
  private async recordChecklistRunFailure(
    actor: FieldDispatchActorContext,
    dispatch: FieldDispatch,
    checklistId: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.repository.createEvent({
        tenantId: actor.tenantId,
        dispatchId: dispatch.id,
        workOrderId: dispatch.workOrderId,
        eventType: "field_dispatch_checklist_run_failed",
        toStatus: dispatch.status,
        actorUserId: actor.userId,
        message: checklistRunFailureMessage(reason),
        metadata: {
          checklistId,
          reason,
        },
      });
    } catch {
      // Rede secundária (item 1): impede que um erro INESPERADO de escrita da auditoria vire um 500 com
      // despacho órfão. Com a migração 20260858000000 aplicada, o INSERT do evento não estoura mais 23514.
    }

    try {
      await this.notifyChecklistRunFailure({
        tenantId: actor.tenantId,
        recipientUserId: actor.userId,
        workOrderId: dispatch.workOrderId,
        dispatchId: dispatch.id,
        checklistId,
        reasonCode: reason,
      });
    } catch {
      // Notificação é best-effort — nunca bloqueia/500 o despacho.
    }
  }

  // B-O6R-07c-b1 (Ω6R-SEC-002, a via `PATCH /operations/dispatches/:dispatchId/status`) — ESCOPO DO DESPACHO
  // PELO ALVO, não pela atribuição da OS (`D-07c-DESPACHO-ALVO`, mantida pela emenda): o técnico de campo só
  // transiciona o despacho cujo `operatorUserId` é ele. É a premissa do Traccar (`B-TRC-01` lê o `accepted_at`
  // que esta via grava). Papel `tenant_wide` (gestão, despacho) não passa por aqui; a união de papéis segue a
  // regra de presença de `actorMutatesAssignedOnly`.
  private assertDispatchMutationScope(actor: FieldDispatchActorContext, dispatch: FieldDispatch): void {
    if (!actorMutatesAssignedOnly(actor)) return;

    if (dispatch.operatorUserId !== actor.userId) {
      throw new FieldDispatchError(
        403,
        "FIELD_DISPATCH_NOT_ASSIGNED",
        "not_assigned_to_actor",
        "Field actors can only change dispatches assigned to them.",
      );
    }
  }

  // B-O6R-07c-b1 (crítica, ajuste 3) — tirar um despacho do rascunho (`draft → assigned`) passou a ATRIBUIR a OS.
  // O papel de campo não tem `work_orders:assign` nem `field_dispatch:create`; deixá-lo ativar o próprio
  // rascunho seria deixá-lo atribuir a OS a si mesmo. Fica com quem despacha.
  //
  // Ciclo 2 (P-ALOCA, achado C1-A3) — o critério é a PERMISSÃO de alocar (`field_dispatch:create`), não o papel:
  // ativar atribui a OS, e o `operator` (só `field_dispatch:read/update`) também não aloca.
  private assertMayActivateDraft(actor: FieldDispatchActorContext): void {
    if (actor.permissions.includes("field_dispatch:create")) return;

    throw new FieldDispatchError(
      403,
      "FIELD_DISPATCH_FORBIDDEN",
      "dispatch_activation_requires_dispatcher",
      "Only dispatchers can activate a draft dispatch.",
    );
  }

  // B-O6R-07c-b1 (crítica, ajuste 3) — despachar passou a atribuir, e a OS encerrada (`completed`, `cancelled`,
  // `rejected`: sem transição de saída) não ganha técnico novo. O rascunho não atribui, então não é barrado aqui:
  // a trava roda quando ele for ativado.
  private assertWorkOrderNotTerminal(workOrder: WorkOrder): void {
    if (WORK_ORDER_STATUS_TRANSITIONS[workOrder.status].length === 0) {
      throw new FieldDispatchError(
        409,
        "FIELD_DISPATCH_WORK_ORDER_TERMINAL",
        "invalid_status_transition",
        `Cannot dispatch or reassign a terminal work order in status ${workOrder.status}.`,
      );
    }
  }

  // A guarda relê pela conexão da mãe antes de qualquer efeito da atribuição.
  private async assertVehicleKept(
    actor: FieldDispatchActorContext,
    workOrder: WorkOrder,
    change: Parameters<WorkOrderService["assertVehicleChangeAllowed"]>[2],
    tx?: { scope: FieldDispatchTxScope; previousStatus?: FieldDispatchStatus },
  ): Promise<void> {
    try {
      const reread = tx
        ? (tx.scope.workOrders ? await tx.scope.workOrders.findById(actor.tenantId, workOrder.id) : await this.workOrderService.get(actor, workOrder.id))
        : workOrder;
      if (!reread) throw dispatchWorkOrderNotFoundError();
      await this.workOrderService.assertVehicleChangeAllowed(actor, reread, change,
        async (tenantId, workOrderId) => (tx?.previousStatus !== undefined && DISPATCH_SERVICE_STARTED.has(tx.previousStatus)) || await hasVehicleDispatchAtSiteIn(tx?.scope.dispatches ?? this.repository, tenantId, workOrderId));
    } catch (error) {
      if (error instanceof WorkOrderError) throw new FieldDispatchError(error.statusCode, error.code, error.reason, error.message);
      throw error;
    }
  }

  private async assertPreviousVehicleKept(
    actor: FieldDispatchActorContext,
    workOrder: WorkOrder,
    nextVehicleId: string | null,
    tx?: { scope: FieldDispatchTxScope; dispatchId: string },
  ): Promise<void> {
    try {
      const reread = tx
        ? (tx.scope.workOrders ? await tx.scope.workOrders.findById(actor.tenantId, workOrder.id) : await this.workOrderService.get(actor, workOrder.id))
        : workOrder;
      if (!reread) throw dispatchWorkOrderNotFoundError();
      const currentVehicleId = await previousAttemptVehicleIn(tx?.scope.dispatches ?? this.repository, actor.tenantId, reread, tx?.dispatchId);
      await this.assertVehicleKept(actor, reread, { currentVehicleId, nextVehicleId, reason: "previous_vehicle_required" }, tx);
    } catch (error) {
      if (error instanceof WorkOrderError) throw new FieldDispatchError(error.statusCode, error.code, error.reason, error.message);
      throw error;
    }
  }

  // `D1-07c` = (c) — despachar é atribuir. A recusa da OS (404, 409) atravessa como `FieldDispatchError` com o
  // mesmo status/código/motivo. Com o escopo da mãe (Emenda 4), a atribuição é gravada na transação do despacho e a
  // recusa faz a mãe voltar inteira: não há compensação. Sem escopo, é a chamada de depois do commit
  // (`moveAssignmentToRemainingDispatch`), que não muda.
  private async assignWorkOrderForDispatch(
    actor: FieldDispatchActorContext,
    input: {
      readonly workOrderId: string;
      readonly operatorUserId: string;
      readonly dispatchId: string;
      readonly source: "field_dispatch" | "field_dispatch_reassign";
      readonly reason?: string;
      /** Emenda 4 (P7) — o status do despacho ANTES da transição em curso (ausente na criação). */
      readonly previousStatus?: FieldDispatchStatus;
      /** Emenda 4 (P6) — o perfil de campo do técnico, resolvido antes da mãe. */
      readonly operatorId?: string;
    },
    scope?: FieldDispatchTxScope,
  ): Promise<void> {
    try {
      await this.workOrderService.assignFromDispatch(
        actor,
        {
          workOrderId: input.workOrderId,
          operatorUserId: input.operatorUserId,
          dispatchId: input.dispatchId,
          source: input.source,
          message: input.reason,
        },
        // Emenda 4 — com o escopo da mãe, a OS é lida e gravada pela `tx` dela, e a trava lê `field_dispatches` na mesma
        // transação. Dentro dela, a escrita do próprio despacho é visível, e o status novo nunca é "No local"; por isso a
        // trava também responde "sim" quando o status ANTERIOR do despacho em transição era `arrived`/`in_service` (P7).
        scope
          ? {
              repository: scope.workOrders,
              operatorId: input.operatorId,
              hasActiveDispatchAtSite: async (tenantId, workOrderId) =>
                (input.previousStatus !== undefined && DISPATCH_SERVICE_STARTED.has(input.previousStatus)) ||
                (await hasActiveDispatchAtSiteIn(scope.dispatches, tenantId, workOrderId)),
            }
          : undefined,
      );
    } catch (error) {
      if (error instanceof WorkOrderError) {
        throw new FieldDispatchError(error.statusCode, error.code, error.reason, error.message);
      }
      throw error;
    }
  }

  // B-O6R-07c-b1 (crítica, ajuste 4) — cancelar ou falhar o despacho cujo alvo É o técnico atual da OS, havendo
  // outro despacho ativo da mesma OS: a atribuição passa ao alvo do despacho ativo mais recente. Sem outro ativo, a
  // atribuição FICA (a OS não volta a `open` nem perde o técnico por um cancelamento; quem redistribui é o
  // despachante). Despacho cancelado de alvo que já não é o técnico da OS não mexe em nada.
  //
  // Best-effort e DECLARADO: o cancelamento já foi gravado; uma falha aqui não o desfaz nem vira 500 — vai para o
  // log com o motivo (nunca o erro cru), e o despachante corrige reatribuindo.
  //
  // Ciclo 2 (P-TRAVA, vias V4/V5 do ciclo 1) — `closedPreviousStatus` é o status do despacho ANTES de fechar. Se ele
  // estava em "No local" (`arrived`/`in_service`), o técnico dele estava no cliente: a OS fica com ele (o fechamento
  // não vira troca de técnico pela porta dos fundos). A devolução feita por quem só ENCERRA (o `operator`, que não
  // aloca) é declarada e aceita (plano do ciclo 2, §2.5): o alvo do despacho restante foi escolhido antes, por quem
  // aloca; o operator não escolhe técnico nenhum.
  private async moveAssignmentToRemainingDispatch(
    actor: FieldDispatchActorContext,
    closed: FieldDispatch,
    closedPreviousStatus: FieldDispatchStatus,
  ): Promise<void> {
    try {
      // `D-07CB1-TRAVA-ATE-B2` — o despacho fechado estava em "No local": a OS não muda de técnico sozinha.
      if (DISPATCH_SERVICE_STARTED.has(closedPreviousStatus)) return;
      const workOrder = await this.workOrderService.get(actor, closed.workOrderId);
      if (WORK_ORDER_STATUS_TRANSITIONS[workOrder.status].length === 0) return;
      if (workOrder.assignedUserId !== closed.operatorUserId) return;
      // `D-07CB1-TRAVA-ATE-B2` — com o atendimento iniciado, a OS não muda de técnico sozinha: fica como está.
      if (WORK_ORDER_SERVICE_STARTED.has(workOrder.status)) return;

      const { items } = await this.repository.list({
        tenantId: actor.tenantId,
        workOrderId: closed.workOrderId,
        limit: 100,
        offset: 0,
      });
      const remaining = items.find((candidate) => candidate.id !== closed.id && ACTIVE_DISPATCH_STATUSES.has(candidate.status));
      if (!remaining || remaining.operatorUserId === closed.operatorUserId) return;

      await this.assertOperatorBelongsToTenant(actor, remaining.operatorUserId);
      await this.assignWorkOrderForDispatch(actor, {
        workOrderId: remaining.workOrderId,
        operatorUserId: remaining.operatorUserId,
        dispatchId: remaining.id,
        source: "field_dispatch_reassign",
      });
    } catch (error) {
      dispatchLogger.warn(
        {
          dispatchId: closed.id,
          reason: error instanceof FieldDispatchError || error instanceof WorkOrderError ? error.reason : "unexpected",
        },
        "b-o6r-07c-b1: assignment not moved to the remaining active dispatch",
      );
    }
  }

  // Ω3-c — passa a RETORNAR a OS (antes descartava) para o `create` ler o `checklistId` e congelar o
  // snapshot. Mesmo mapeamento de 404.
  private async assertWorkOrderBelongsToTenant(actor: FieldDispatchActorContext, workOrderId: string): Promise<WorkOrder> {
    try {
      return await this.workOrderService.get(actor, workOrderId);
    } catch (error) {
      if (error instanceof WorkOrderError && error.statusCode === 404) {
        throw dispatchWorkOrderNotFoundError();
      }
      throw error;
    }
  }

  // B-MAPA-OPERADOR-ALOCA — o autorizador restringe o `operator` ao pátio que a OS exige (opção A). Falso vira o
  // MESMO 404 uniforme da OS inexistente (não revela a existência de OS fora do escopo do operador).
  private async assertAllocationScope(
    actor: FieldDispatchActorContext,
    workOrder: { id: string },
  ): Promise<void> {
    if (await this.allocationScopeAuthorizer(actor, workOrder)) return;
    throw dispatchWorkOrderNotFoundError();
  }

  // D1/D3 — valida que o ALVO (operatorUserId) existe no tenant (404) E é técnico de campo (422).
  // Existência é checada ANTES do papel (404 não é mascarado por 422). Guard único → cobre create E
  // reassign. Checa o CONJUNTO `roles` (plural), não só o primeiro (D1.a).
  private async assertOperatorBelongsToTenant(actor: FieldDispatchActorContext, operatorUserId: string): Promise<void> {
    const { tenantId } = actor;
    const reach = await this.reachUsers({ tenantId, actorUserId: actor.userId, userIds: [operatorUserId] });
    if (!canReadUserTarget(reach.actorScope, reach.scopeOf(operatorUserId), isSamePerson(operatorUserId, actor.userId))) throw new FieldDispatchError(404, "FIELD_OPERATOR_NOT_FOUND", "not_found", "Field operator was not found."); // usuario-alvo=despacho-operador
    let user: Awaited<ReturnType<ICoreSaasService["getUserForTenant"]>>;
    try {
      user = await this.coreService.getUserForTenant(operatorUserId, tenantId);
    } catch {
      throw new FieldDispatchError(404, "FIELD_OPERATOR_NOT_FOUND", "not_found", "Field operator was not found.");
    }

    const roles = user.roles ?? [];
    const isFieldTarget = roles.some((role) => (FIELD_DISPATCH_TARGET_ROLES as readonly string[]).includes(role));
    if (!isFieldTarget) {
      throw new FieldDispatchError(
        422,
        "FIELD_DISPATCH_TARGET_INVALID",
        "target_not_field_technician",
        "The dispatch target must be a field technician.",
      );
    }
  }
}

const memoryRepository = new InMemoryFieldDispatchRepository();
export async function vehicleOfWorkOrders(tenantId: string, ids: readonly string[]): Promise<Map<string, { vehicleId: string | null; managed: boolean }>> {
  const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
    ? await (await import("./field-dispatch-prisma.repository.js")).createPrismaFieldDispatchRepository() : memoryRepository;
  return repository.vehicleOfWorkOrders(tenantId, ids);
}
let defaultServicePromise: Promise<FieldDispatchService> | undefined;

// B-O6R-07c-b1 ciclo 2 (P-TRAVA, peça (a)) — existe despacho ATIVO desta OS em "No local" (`arrived`) ou depois
// (`in_service`)? É a pergunta que o `WorkOrderService` faz ao despacho (resolver `hasActiveDispatchAtSite`, por
// import dinâmico) antes de trocar o técnico. Lê o repositório PADRÃO deste módulo — o mesmo que as rotas usam:
// em memória, o singleton; no Prisma, o repositório com RLS da organização. Sem `catch`: erro de leitura propaga
// (a troca não acontece). `arrived`/`in_service` só existem em despacho ativo (não terminal).
export async function hasActiveDispatchAtSite(tenantId: string, workOrderId: string): Promise<boolean> {
  const repository: FieldDispatchRepository =
    env.CORE_SAAS_PERSISTENCE === "prisma"
      ? await (await import("./field-dispatch-prisma.repository.js")).createPrismaFieldDispatchRepository()
      : memoryRepository;
  return hasActiveDispatchAtSiteIn(repository, tenantId, workOrderId);
}

// A tentativa anterior inclui despachos encerrados e pode estar em qualquer página do histórico.
export async function previousAttemptVehicleIn(
  repository: Pick<FieldDispatchRepository, "list">,
  tenantId: string,
  workOrder: Pick<WorkOrder, "id" | "vehicleId">,
  excludeDispatchId?: string,
): Promise<string | null> {
  const attempts: FieldDispatch[] = [];
  for (let offset = 0;; offset += 100) {
    const page = await repository.list({ tenantId, workOrderId: workOrder.id, offset, limit: 100 });
    attempts.push(...page.items.filter(candidate => candidate.status !== "draft" && candidate.id !== excludeDispatchId)); // VIATURA-TRAVA:anterior
    if (offset + page.items.length >= page.total || page.items.length === 0) break;
  }
  attempts.sort((a, b) => Number(hasVehicleArrival(b)) - Number(hasVehicleArrival(a))
    || (b.arrivedAt?.getTime() ?? -Infinity) - (a.arrivedAt?.getTime() ?? -Infinity)
    || (b.operatorAssignedAt ?? b.createdAt).getTime() - (a.operatorAssignedAt ?? a.createdAt).getTime()
    || b.id.localeCompare(a.id));
  return attempts[0] ? attempts[0].towVehicleId : workOrder.vehicleId ?? null;
}

function hasVehicleArrival(dispatch: FieldDispatch): boolean {
  return dispatch.arrivedAt != null || DISPATCH_SERVICE_STARTED.has(dispatch.status);
}

// Só a viatura consulta a chegada histórica: encerrar ou reatribuir não desfaz a chegada.
export async function hasVehicleDispatchAtSiteIn(
  repository: Pick<FieldDispatchRepository, "list">,
  tenantId: string,
  workOrderId: string,
): Promise<boolean> {
  for (let offset = 0;; offset += 100) {
    const page = await repository.list({ tenantId, workOrderId, offset, limit: 100 });
    if (page.items.some(dispatch => dispatch.status !== "draft" && hasVehicleArrival(dispatch))) return true; // VIATURA-TRAVA:historico
    if (offset + page.items.length >= page.total || page.items.length === 0) return false; // VIATURA-TRAVA:paginas
  }
}

export async function vehicleArrivalHistory(tenantId: string, workOrder: Pick<WorkOrder, "id" | "vehicleId">): Promise<{ started: boolean; vehicleId: string | null }> {
  const repository: FieldDispatchRepository = env.CORE_SAAS_PERSISTENCE === "prisma"
    ? await (await import("./field-dispatch-prisma.repository.js")).createPrismaFieldDispatchRepository()
    : memoryRepository;
  return {
    started: await hasVehicleDispatchAtSiteIn(repository, tenantId, workOrder.id),
    vehicleId: await previousAttemptVehicleIn(repository, tenantId, workOrder),
  };
}

// B-O6R-09 · Emenda 4 — o predicado "No local" num ponto só, sobre um repositório dado: o padrão (acima) ou o da
// transação da mãe do despacho (`FieldDispatchTxScope.dispatches`), que enxerga a escrita da própria mãe.
export async function hasActiveDispatchAtSiteIn(
  repository: Pick<FieldDispatchRepository, "list">,
  tenantId: string,
  workOrderId: string,
): Promise<boolean> {
  const { items } = await repository.list({ tenantId, workOrderId, limit: 100, offset: 0 });
  return items.some((dispatch) => DISPATCH_SERVICE_STARTED.has(dispatch.status));
}

// D-CHK-DISPATCH-CREATE — constrói o provisioner de execução a partir de um ChecklistService concreto (a aresta
// field-dispatch→checklists vive só na raiz de composição, não na classe). IDEMPOTENTE por chave determinística:
// pré-consulta a execução pela client_run_key e NÃO recria (nem re-emite evento) se já existir — re-despacho e
// reassign da mesma OS não duplicam. A corrida remanescente é barrada de novo no serviço/unique (createRun
// devolve a existente na colisão P2002). started_by = despachante.
//
// CHECKLIST P1 PR-04c (BLOQ 2, §8) — A CHAVE GANHOU A FASE, E POR ISSO GANHOU UM FALLBACK.
//
// A chave passou a ser `dispatch:<ordem>:<modelo>:<fase>`, porque a identidade da vistoria passou a incluir a
// fase (a mesma ordem pode ter coleta e entrega do mesmo modelo). Trocar a FORMA de uma chave de idempotência
// tem um custo que não aparece em teste feliz: toda ordem EM VOO no dia do deploy — despachada, guincheiro
// respondendo — tem execução gravada com a chave ANTIGA `dispatch:<ordem>:<modelo>`. Bastaria um `reassign`
// (caminho normal de recuperação, que roda o provisionamento SEMPRE) para a consulta pela chave nova dar miss:
// nasceria uma SEGUNDA execução vazia do mesmo modelo, com `created:true` — e, como a métrica FATURADA
// `checklist_runs_count` deduplica por `event.id`, uma emissão nova é uma UNIDADE COBRADA nova. Pior: duas
// execuções da mesma fase deixam a busca por fase ambígua, e a tela de comparação passa a RECUSAR comparar.
// Cobrança e prova, no mesmo bug.
//
// Por isso o miss consulta a chave LEGADA e, achando, ADOTA: carimba a fase na execução que já existe, não cria
// nada e não publica `checklist_run.created`.
//
// Duas escolhas dentro da adoção, ambas deliberadas:
//  - A chave legada NÃO é reescrita para o formato novo. Ela é a chave durável de idempotência do replay
//    offline do app; mutá-la "para arrumar o formato" trocaria um risco conhecido por um desconhecido. O custo
//    de não reescrever é uma consulta indexada a mais por despacho de ordem legada. Aceito.
//  - Só a fase GENÉRICA adota. A chave legada nasceu num mundo sem fase, e a linha primária de uma ordem dessas
//    é sempre a genérica (é assim que a promoção preguiçosa materializa a vistoria legada). Deixar uma linha de
//    coleta adotar essa execução carimbaria nela uma fase que ela nunca teve — proveniência inventada (D-007)
//    em cima de prova.
//
// EXPORTADO: esta regra é o que decide se uma ordem em voo ganha uma execução — e uma unidade faturada — a mais
// no dia do deploy. Ela precisa ser exercitável com os dois formatos de chave vivos ao mesmo tempo, sem
// depender de um despacho HTTP inteiro para chegar até ela.
export function buildChecklistRunProvisioner(checklistService: ChecklistService): ChecklistRunProvisioner {
  return async ({ tenantId, actorUserId, workOrderId, checklistId, role }) => {
    const clientRunKey = `dispatch:${workOrderId}:${checklistId}:${role}`;
    const actorContext = { tenantId, userId: actorUserId };
    const existing = await checklistService.findRunByClientKey(actorContext, clientRunKey);

    if (existing) {
      return;
    }

    if (role === "generic") {
      const legacy = await checklistService.findRunByClientKey(actorContext, `dispatch:${workOrderId}:${checklistId}`);

      if (legacy) {
        // ADOÇÃO: a execução em voo continua sendo a mesma (mesmo id, mesmas respostas do guincheiro, mesma
        // chave) — só passa a ter proveniência de fase. `stampRunRole` não sobrescreve fase já gravada.
        await checklistService.stampRunRole(actorContext, legacy.id, role);
        return;
      }
    }

    await checklistService.provisionDispatchRun(actorContext, {
      checklistId,
      clientRunKey,
      relatedEntityType: "work_order",
      relatedEntityId: workOrderId,
      role,
    });
  };
}

// CHECKLIST P1 PR-04c (ciclo 4) — A LEITURA, construída do MESMO `ChecklistService` que o provisionador.
//
// Espelha, sem escrever nada, a identidade que `buildChecklistRunProvisioner` grava: a chave com fase e, só
// para `generic`, a chave LEGADA. O par de formatos é repetido em três lugares (aqui, no provisionador acima e
// em `hasProvisionedChecklistRun`, na raiz de composição de work-orders, que explica por que não importa o
// formato de volta — fecharia o ciclo de import). Perguntar só pela chave nova daria "não foi ao campo" para
// toda ordem em voo no dia do deploy — e o guincheiro receberia, na timeline da própria ordem, a negação de
// uma vistoria que está aberta no aparelho dele.
//
// EXPORTADO pela mesma razão que o provisionador: é a regra que decide se um fato negativo é declarado sobre
// prova jurídica, e precisa ser exercitável com os dois formatos de chave vivos ao mesmo tempo.
export function buildChecklistRunLookup(checklistService: ChecklistService): ChecklistRunLookup {
  return async ({ tenantId, actorUserId, workOrderId, checklistId, role }) => {
    const actorContext = { tenantId, userId: actorUserId };

    if (await checklistService.findRunByClientKey(actorContext, `dispatch:${workOrderId}:${checklistId}:${role}`)) {
      return true;
    }

    // A chave legada nasceu num mundo sem fase, e a linha primária de uma ordem dessas é sempre a genérica —
    // a mesma restrição da ADOÇÃO no provisionador. Deixar uma linha de coleta enxergar aquela execução faria
    // o despacho calar a coleta por causa de uma vistoria que nunca teve fase.
    if (role !== "generic") {
      return false;
    }

    return (await checklistService.findRunByClientKey(actorContext, `dispatch:${workOrderId}:${checklistId}`)) !== null;
  };
}

// D-CHK-DISPATCH-CREATE (item 3b) — constrói o notifier de falha de provisão a partir do motor de notificações
// concreto (a aresta field-dispatch→notifications vive só na raiz de composição, não na classe). Best-effort no
// serviço (envolto em try/catch). Idempotência por dispatch+checklist evita notificação repetida se o reassign
// também falhar. Metadata sanitizado pelo próprio NotificationService (§2.8).
function buildChecklistRunFailureNotifier(notificationService: NotificationService): ChecklistRunFailureNotifier {
  return async ({ tenantId, recipientUserId, workOrderId, dispatchId, checklistId, reasonCode }) => {
    await notificationService.createNotification({
      tenantId,
      recipientUserId,
      type: "field_dispatch.checklist_run_failed",
      title: "Falha ao preparar o checklist do despacho",
      message:
        "Nao foi possivel criar automaticamente a execucao do checklist deste despacho. Reatribua o despacho ou tente novamente.",
      severity: "warning",
      sourceType: "field_dispatch",
      sourceId: dispatchId,
      actionUrl: `/operations/dispatches/${dispatchId}`,
      idempotencyKey: `field_dispatch_checklist_run_failed:${dispatchId}:${checklistId}`,
      metadata: {
        workOrderId,
        checklistId,
        reason: reasonCode,
      },
    });
  };
}

// D-CHK-DISPATCH-CREATE (achado BAIXO do crítico+coordenador, item 4) — reason CODIFICADO para a auditoria,
// NUNCA o `error.message` cru (que, para erros inesperados de Prisma, pode ecoar nome de constraint/coluna/
// valor de entrada — §2.8). ChecklistError expõe um `reason` curto/codificado (ex.: `checklist_not_published`,
// `checklist_not_found`); é duck-typed aqui para NÃO acoplar field-dispatch ao módulo de checklists (a aresta
// vive só na raiz de composição). Erros fora dessa taxonomia viram `unexpected`.
function classifyChecklistProvisionError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    typeof (error as { reason?: unknown }).reason === "string" &&
    (error as { reason: string }).reason.trim() !== ""
  ) {
    return (error as { reason: string }).reason;
  }

  return "unexpected";
}

// CHECKLIST P1 PR-04c — UM FATO, UM CÓDIGO.
//
// O módulo de vistorias distingue "modelo não publicado" (409) de "modelo não encontrado" (404 — arquivado ou
// apagado). Para o DESPACHO os dois são a mesma ocorrência: não há formulário publicado para mandar a campo. O
// `create` já os colapsa sem querer, porque `snapshotPublishedTemplate` devolve `null` nos dois casos e a
// auditoria sai como `template_not_published`; só o caminho do reassign, que descobre o fato pela EXCEÇÃO do
// provisionamento, vazava os códigos internos. Duas grafias para o mesmo evento é uma métrica que ninguém
// consegue somar seis meses depois — e foi assim que este achado entrou como resíduo não declarado.
//
// O que NÃO é colapsado: qualquer outra razão (inclusive `unexpected`) segue com o próprio nome. Falha de
// infraestrutura não pode se disfarçar de decisão de negócio.
const TEMPLATE_UNAVAILABLE_REASONS: readonly string[] = ["checklist_not_published", "checklist_not_found"];

function normalizeChecklistProvisionReason(reason: string): string {
  return TEMPLATE_UNAVAILABLE_REASONS.includes(reason) ? "template_not_published" : reason;
}

// A frase que o escritório lê na timeline do despacho, por RAZÃO. Cada fato tem a sua: dizer "o modelo não está
// publicado" quando a causa foi outra é a mesma doença do fato negativo falso, um nível abaixo. O ramo genérico
// cobre incidente de infraestrutura (`unexpected`), que não tem frase de negócio para dar.
function checklistRunFailureMessage(reason: string): string {
  if (reason === "template_not_published") {
    return "A vistoria não foi enviada ao técnico: o modelo não está publicado.";
  }

  if (reason === "checklist_not_frozen") {
    return "A vistoria não foi enviada ao técnico: ela entrou nesta ordem de serviço depois do despacho.";
  }

  return "Falha ao provisionar a execução do checklist do despacho (despacho mantido).";
}

// CHECKLIST P1 PR-04c — A LIGAÇÃO DO PORTO, num lugar só.
//
// Os quatro verbos caem em quatro membros públicos de `WorkOrderService`, sem tradução no meio. `load` vai
// para `listChecklistLinks` (as linhas VIVAS e CRUAS, com `checklistSnapshot`) e NÃO para `listChecklistSet`:
// aquele devolve o conjunto EFETIVO, que descarta o snapshot por linha e materializa a ordem legada como uma
// linha genérica — apagando exatamente a distinção que o guard do BLOQ 3 usa para separar "linha que o
// congelamento nunca viu" de "ordem anterior ao conjunto". Ligar o porto àquela leitura mandaria a campo
// formulário não congelado E trancaria a auto-recuperação do reassign nas ordens antigas.
export function buildWorkOrderChecklistSetPort(workOrderService: WorkOrderService): WorkOrderChecklistSetPort {
  return {
    load: (tenantId, workOrderId) => workOrderService.listChecklistLinks(tenantId, workOrderId),
    freeze: (input) => workOrderService.freezeChecklistLinkSnapshots(input),
    recordDeferred: (input) => workOrderService.recordChecklistDeferredAtDispatch(input),
    recordMissingAtDispatch: (input) => workOrderService.recordChecklistMissingAtDispatch(input),
  };
}

// CHECKLIST P1 PR-04c — O PORTO DO CONJUNTO ESTÁ LIGADO NAS DUAS RAÍZES (esta e a de Prisma), e a assinatura
// do construtor não deixa mais compor sem ele.
//
// `workOrderChecklistSet` continua sendo parâmetro daqui só como PONTO DE SUBSTITUIÇÃO de teste (um dublê que
// conta chamadas); omitir cai no porto de verdade, sobre a MESMA instância de `WorkOrderService` que o serviço
// usa — senão a leitura da junção viria de um repositório e a escrita iria para outro.
// O 404 da OS no despacho, num lugar só: a inexistente e a fora do alcance respondem igual.
function dispatchWorkOrderNotFoundError(): FieldDispatchError {
  return new FieldDispatchError(404, "WORK_ORDER_NOT_FOUND", "not_found", "Work order was not found.");
}

// B-WO-LEITURA — o 404 do despacho, num lugar só: o `get` (id inexistente) e a porta de leitura (`getForRead`, despacho
// que não é do papel de campo) lançam ESTE erro, e o alheio não tem como divergir do inexistente.
function dispatchNotFoundError(): FieldDispatchError {
  return new FieldDispatchError(404, "FIELD_DISPATCH_NOT_FOUND", "not_found", "Dispatch was not found.");
}

export function createMemoryFieldDispatchService(
  coreService: ICoreSaasService,
  workOrderChecklistSet?: WorkOrderChecklistSetPort,
  reachUsers = resolveUsersReach,
): FieldDispatchService {
  // Composição: injeta o resolver de snapshot E o provisioner de execução (arestas field-dispatch→checklists só
  // aqui, não na classe). O MESMO ChecklistService (repositório em memória singleton) serve os dois, para que a
  // execução provisionada seja visível às rotas de checklist (comparison, GET run-por-OS).
  const checklistService = createMemoryChecklistService();
  const workOrderService = createMemoryWorkOrderService();
  const resolveChecklistSnapshot: ChecklistSnapshotResolver = (tenantId, checklistId) =>
    checklistService.snapshotPublishedTemplate(tenantId, checklistId);
  const provisionChecklistRun = buildChecklistRunProvisioner(checklistService);
  const notifyChecklistRunFailure = buildChecklistRunFailureNotifier(createMemoryNotificationService());
  // B-MAPA-OPERADOR-ALOCA — o autorizador de escopo do `operator` em memória usa o store canônico em memória e a
  // dimensão `teamId` da própria OS (plano linha 95): em memória não há resolução de pátio/ramo (isso é camada do
  // Prisma, exercida nos testes `-db`); `yardId`/`branchId` ficam `null`, então a opção A só passa quando o escopo
  // é ORGANIZATION — exatamente o "ORGANIZATION explícito" que os testes de rota sem intenção de recorte semeiam.
  const allocationScopeAuthorizer = buildFieldDispatchAllocationScopeAuthorizer({
    reader: getMemoryUserAccessScopeStoreForTests(),
    resolveResource: async (tenantId, workOrderId) => {
      const workOrder = await getMemoryWorkOrderRepositoryForTests().findById(tenantId, workOrderId);
      return { yardId: null, branchId: null, teamId: workOrder?.teamId ?? null };
    },
  });
  return new FieldDispatchService(
    memoryRepository,
    workOrderService,
    coreService,
    resolveChecklistSnapshot,
    provisionChecklistRun,
    notifyChecklistRunFailure,
    workOrderChecklistSet ?? buildWorkOrderChecklistSetPort(workOrderService),
    // A LEITURA sai do MESMO `checklistService` que o provisionador — se viessem de serviços diferentes, a
    // pergunta "esta vistoria foi ao campo?" seria feita a um repositório e respondida por outro.
    buildChecklistRunLookup(checklistService),
    allocationScopeAuthorizer,
    reachUsers,
  );
}

export function getMemoryFieldDispatchRepositoryForTests(): InMemoryFieldDispatchRepository {
  return memoryRepository;
}

export async function createDefaultFieldDispatchService(coreService: ICoreSaasService): Promise<FieldDispatchService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFieldDispatchService(coreService);
  }

  defaultServicePromise ??= createPrismaFieldDispatchService(coreService);

  return defaultServicePromise;
}

export function resetFieldDispatchRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFieldDispatchService(coreService: ICoreSaasService): Promise<FieldDispatchService> {
  const { createPrismaFieldDispatchRepository } = await import("./field-dispatch-prisma.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  const repository = await createPrismaFieldDispatchRepository();
  const workOrderService = await createDefaultWorkOrderService();
  const checklistService = await createDefaultChecklistService();
  const resolveChecklistSnapshot: ChecklistSnapshotResolver = (tenantId, checklistId) =>
    checklistService.snapshotPublishedTemplate(tenantId, checklistId);
  const provisionChecklistRun = buildChecklistRunProvisioner(checklistService);
  const notifyChecklistRunFailure = buildChecklistRunFailureNotifier(await createDefaultNotificationService());
  // B-MAPA-OPERADOR-ALOCA — a RAIZ DE PRODUÇÃO do autorizador de escopo (opção A): leitor de escopo RLS por RLS
  // (`RlsUserAccessScopeRepository`) e resolver Prisma que só seleciona ids e mantém `tenant_id: tenantId`
  // (M-05). O resolver resolve pátio/ramo tenant-first e cai no 404 uniforme via `assertAllocationScope`.
  const allocationScopeAuthorizer = buildFieldDispatchAllocationScopeAuthorizer({
    reader: new RlsUserAccessScopeRepository(prisma),
    resolveResource: buildPrismaFieldDispatchWorkOrderScopeResolver(prisma),
  });

  return new FieldDispatchService(
    repository,
    workOrderService,
    coreService,
    resolveChecklistSnapshot,
    provisionChecklistRun,
    notifyChecklistRunFailure,
    // A RAIZ DE PRODUÇÃO. Era ela que montava o despacho sem o conjunto: toda ordem era lida pela visão
    // sintética, a execução nascia com fase `generic` mesmo quando a linha dizia coleta, e o carimbo de fase
    // nunca sobrescreve — proveniência errada, permanente, em cima de prova.
    buildWorkOrderChecklistSetPort(workOrderService),
    buildChecklistRunLookup(checklistService),
    allocationScopeAuthorizer,
  );
}

function defaultStatusMessage(status: FieldDispatchStatus): string {
  const labels: Record<FieldDispatchStatus, string> = {
    draft: "Despacho operacional em rascunho.",
    assigned: "Despacho operacional atribuido.",
    accepted: "Despacho operacional aceito.",
    on_route: "Operador em rota.",
    arrived: "Operador chegou ao destino.",
    in_service: "Atendimento em execucao.",
    completed: "Despacho operacional concluido.",
    cancelled: "Despacho operacional cancelado.",
    reassigned: "Despacho operacional reatribuido.",
    failed: "Despacho operacional falhou.",
  };

  return labels[status];
}

// 503, e não 409: o 409 cairia na mensagem "já tem um despacho" da web (`useAllocateDispatch.ts`). Nada foi gravado.
function idempotencyRetryError(): FieldDispatchError {
  return new FieldDispatchError(
    503,
    "FIELD_DISPATCH_IDEMPOTENCY_RETRY",
    "idempotency_retry",
    "The dispatch request could not be confirmed; nothing was recorded. Try again.",
  );
}

function statusEventType(status: FieldDispatchStatus) {
  if (status === "cancelled") return "field_dispatch_cancelled" as const;
  return "field_dispatch_status_changed" as const;
}
