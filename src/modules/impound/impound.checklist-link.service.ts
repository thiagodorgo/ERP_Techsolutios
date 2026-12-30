import { suggestEntryInspection } from "./impound.entry-suggestion.js";
import { isCollectionInspection, readCollectionInstruments } from "../checklists/collection-instruments.js";
import { ChecklistError } from "../checklists/checklist.types.js";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import {
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultChecklistService, type ChecklistService } from "../checklists/checklist.service.js";
import { CHECKLIST_RUN_STATUSES, type ChecklistRun, type ChecklistRunStatus, type ChecklistTemplate } from "../checklists/checklist.types.js";
import {
  compareYardEntryExit,
  type YardComparisonRun,
  type YardEntryExitDifference,
} from "../checklists/yard-checklist-comparison.js";
import {
  evaluateYardExitProof,
  proofInputFromRunDetails,
  readResponsibleSignature,
  type YardExitProofStatus,
} from "../checklists/yard-exit-proof.js";
import type { YardChecklistRole, YardVehicleInspectionType } from "../checklists/yard-checklist.types.js";
import type { ImpoundActorContext } from "./impound.types.js";
import { buildYardPhotoRequirements, type YardPhotoRequirement } from "./impound.intake.js";
import {
  InMemoryImpoundChecklistLinkRepository,
  toYardScopeFilter,
  yardProcessInScope,
  type ImpoundChecklistLinkRepository,
  type YardExitRecipientContext,
  type YardProcessSummary,
} from "./impound.checklist-link.repository.js";
import type { ChecklistRunSummary, ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";
import { ImpoundChecklistLinkError } from "./impound.checklist-link.types.js";
import {
  parseLimit,
  parseOffset,
  parseOptionalStatus,
  parseOptionalUuid,
  parseRequiredUuid,
  parseSearch,
} from "./impound.validators.js";

type RawRecord = Record<string, unknown>;

// ── B-LEG-M02-03a · contrato do servidor para a vistoria de pátio feita no app ─────────────────────────────

/**
 * Fase da vistoria de pátio. A SAÍDA (`custody_exit`) continua no contrato que o B-LEG-M02-01 entregou, para
 * o B-LEG-M02-04: o gate de liberação e a comparação entrada × saída não são antecipados aqui (§0 do plano).
 */
export type YardChecklistPhase = "entry" | "exit";

/** O que `GET /mobile/yard-checklists/:processId/available` resolve, antes da allowlist do controller. */
export type YardChecklistAvailability = {
  readonly processId: string;
  readonly phase: YardChecklistPhase;
  readonly role: YardChecklistRole;
  readonly vehicleInspectionType: YardVehicleInspectionType;
  readonly template: ChecklistTemplate;
  readonly photoRequirements: readonly YardPhotoRequirement[];
  readonly currentRun?: { readonly id: string; readonly status: string };
};

/**
 * Desfecho da criação pelo sync. `conflict` e `payload_mismatch` NÃO mutam nada: o app preserva a ação e os
 * blobs na fila (offline-first, CLAUDE.md §6) e o servidor não inventa uma segunda vistoria.
 */
export type YardSyncCreation =
  | { readonly kind: "created"; readonly run: ChecklistRun }
  | { readonly kind: "replayed"; readonly run: ChecklistRun }
  | { readonly kind: "payload_mismatch"; readonly run: ChecklistRun }
  | { readonly kind: "conflict"; readonly reason: string; readonly runId: string };

export type YardProcessListResult = {
  readonly items: readonly YardProcessSummary[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

/** O núcleo 04a da comparação entrada × saída (o contexto de escrita e os testes fabricados usam SÓ isto). */
export type YardChecklistComparisonBase = {
  readonly entryRunId: string | null;
  readonly exitRunId: string | null;
  readonly entryStatus: string | null;
  readonly exitStatus: string | null;
  readonly state: "comparable" | "missing_entry" | "missing_exit" | "incompatible_models";
  readonly differences: readonly Pick<
    YardEntryExitDifference,
    "componentKey" | "label" | "entryValue" | "exitValue"
  >[];
  readonly acknowledgementStatus: "not_required" | "pending" | "acknowledged";
};

/**
 * B-LEG-M02-04b-serv (E2.8): a resposta pública da comparação ganha EXATAMENTE cinco campos — a liberação
 * ativa, o retrato do retirante SEM documento e o veredito da prova. Nada de testemunhas, anexos ou tenant.
 */
export type YardChecklistComparisonResult = YardChecklistComparisonBase & {
  readonly releaseId: string | null;
  readonly recipientPartyId: string | null;
  readonly recipientName: string | null;
  readonly recipientVersion: number | null;
  readonly exitProofStatus: YardExitProofStatus;
  // B-LEG-M02-04 (04c) — leitura da observação e do detalhe da ciência da saída vigente. Allowlist §2.8:
  // `acknowledgedBy` é id opaco do ator (o nome é resolvido no controlador); message/observation são o
  // texto declarado na ciência; nunca assinatura, documento, tenant externo, arquivo ou metadado cru.
  readonly acknowledgement: {
    readonly acknowledgedAt: string | null;
    readonly acknowledgedBy: string | null;
    readonly message: string | null;
    readonly observation: string | null;
  } | null;
};

/** A liberação ativa como o vínculo a enxerga (E2.2/E2.7/E2.10). */
export type YardExitActiveRelease = {
  readonly id: string;
  readonly createdAt: Date;
  readonly recipientPartyId?: string | null;
  readonly recipientVersion: number;
};

export type YardExitWriteContext = {
  readonly comparison: YardChecklistComparisonBase;
  readonly recipientPartyId?: string;
  /** Status da assinatura `responsible` da saída vigente (E2.4: ciência tem de coerir com ela). */
  readonly recipientSignatureStatus?: "signed" | "refused";
  /** Liberação ativa a que a saída está ligada; ausente = sem liberação ativa (E2.4/E2.5). */
  readonly activeRelease?: YardExitActiveRelease;
};

/**
 * B-LEG-M02-04 (04c) — o detalhe da ciência da saída vigente para leitura (comparação no dossiê). Pega a
 * ciência mais recente do run `custody_exit`; sem ciência, null. Allowlist §2.8: id do ator (o nome é
 * resolvido no controlador), data e texto da declaração/observação — nunca assinatura, documento, arquivo,
 * tenant externo ou metadado cru.
 */
function latestYardExitAcknowledgement(
  details: Awaited<ReturnType<ChecklistService["getRun"]>> | undefined,
): YardChecklistComparisonResult["acknowledgement"] {
  const acknowledgements = details?.acknowledgements ?? [];
  if (acknowledgements.length === 0) return null;
  const latest = [...acknowledgements].sort((left, right) => right.acknowledgedAt.getTime() - left.acknowledgedAt.getTime())[0];
  if (!latest) return null;
  return {
    acknowledgedAt: latest.acknowledgedAt.toISOString(),
    acknowledgedBy: latest.acknowledgedBy ?? null,
    message: latest.message ?? null,
    observation: latest.observation ?? null,
  };
}

/**
 * Chave DURÁVEL de idempotência do replay: tenant (coluna do unique) + USUÁRIO + ação.
 *
 * O usuário entra na chave porque `ChecklistRun.client_run_key` é unique em `(tenant_id, client_run_key)`:
 * sem ele, dois guincheiros da mesma organização que gerassem o mesmo `client_action_id` colidiriam, e o
 * segundo receberia a vistoria do PRIMEIRO como `already_applied` — perda de prova dos dois lados. O
 * `userId` vem da claim e é um UUID sem `:`, então a divisão nos dois primeiros `:` é unívoca (M-05).
 */
export function yardSyncClientRunKey(userId: string, clientActionId: string): string {
  return `yard-sync:${userId}:${clientActionId}`;
}

// Leitor do perfil de conjuntos fotográficos obrigatórios para o DTO de disponibilidade (B-LEG-M10-04b).
// `null` = sem perfil/Json inválido → resolveRequiredPhotoSets cai no default federal completo.
export type YardRequiredPhotoSetsReader = (tenantId: string, processId: string) => Promise<readonly string[] | null>;

const DEFAULT_YARD_REQUIRED_PHOTO_SETS_READER: YardRequiredPhotoSetsReader = async () => null;

// B-LEG-M02-03c-0 — valores aceitos no filtro de situação da vistoria de entrada: `none` (sem run de pátio)
// e os 5 status de run da fonte única. Valor fora da lista, segmento vazio depois da vírgula ou valor
// não-textual dão 400 `invalid_entry_inspection_status` — nunca filtro silenciosamente ignorado.
const ENTRY_INSPECTION_FILTER_VALUES: readonly string[] = ["none", ...CHECKLIST_RUN_STATUSES];

export function parseEntryInspectionStatusFilter(value: unknown): readonly ("none" | ChecklistRunStatus)[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ImpoundChecklistLinkError(
      400,
      "IMPOUND_INVALID",
      "invalid_entry_inspection_status",
      "entry_inspection_status must be a comma-separated list of none, in_progress, completed, completed_with_divergence, pending_acknowledgement, cancelled.",
    );
  }
  const parts = value.split(",");
  const parsed: ("none" | ChecklistRunStatus)[] = [];
  for (const part of parts) {
    if (!ENTRY_INSPECTION_FILTER_VALUES.includes(part)) {
      throw new ImpoundChecklistLinkError(
        400,
        "IMPOUND_INVALID",
        "invalid_entry_inspection_status",
        "entry_inspection_status must be a comma-separated list of none, in_progress, completed, completed_with_divergence, pending_acknowledgement, cancelled.",
      );
    }
    parsed.push(part as "none" | ChecklistRunStatus);
  }
  return parsed;
}

const YARD_RELATED_ENTITY_TYPE = "impound_process";
const YARD_CLIENT_ACTION_ID_MAX_LENGTH = 128;
// Sem leitor de escopo injetado (double em memória, construção direta em teste) vale a organização inteira —
// mesmo default do `ImpoundService`. Com leitor, a ausência de grant é falha FECHADA.
const ORGANIZATION_WIDE_SCOPE: EffectiveUserAccessScope = {
  organizationWide: true,
  branchIds: new Set(),
  yardIds: new Set(),
  teamIds: new Set(),
  authorityIds: new Set(),
};

export class ImpoundChecklistLinkService {
  constructor(
    private readonly repository: ImpoundChecklistLinkRepository,
    private readonly resolveChecklistService: () => Promise<ChecklistService> = createDefaultChecklistService,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly readRequiredPhotoSets: YardRequiredPhotoSetsReader = DEFAULT_YARD_REQUIRED_PHOTO_SETS_READER,
  ) {}

  async createYardChecklistRun(
    actor: ImpoundActorContext,
    processId: string,
    body: RawRecord,
    { startExitOnly = false }: { readonly startExitOnly?: boolean } = {},
  ): Promise<ChecklistRun> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const role = yardRoleForPhase(typeof body.phase === "string" ? body.phase.trim() : "");

    await this.assertYardProcessIsReachable(actor, validProcessId);
    if (startExitOnly) {
      const release = this.activeReleaseFrom((await this.repository.getYardExitRecipientContext(actor.tenantId, validProcessId)) ?? {});
      if (!release?.recipientPartyId) {
        throw new ImpoundChecklistLinkError(
          409, "YARD_EXIT_RECIPIENT_REQUIRED", "yard_exit_recipient_required",
          "Informe quem retira o veículo na liberação antes de iniciar a vistoria de saída.",
        );
      }
    }
    if (startExitOnly && await this.findCurrentYardRun(actor, validProcessId, role)) {
      throw new ImpoundChecklistLinkError(
        409, "YARD_CHECKLIST_ALREADY_ACTIVE", "yard_checklist_already_active",
        "Já existe uma vistoria de saída para esta custódia.",
      );
    }
    const { checklistId } = await this.resolveYardTemplate(actor, validProcessId, role);
    const checklists = await this.resolveChecklistService();
    const current = await this.findCurrentYardRun(actor, validProcessId, role, checklistId);

    let run: ChecklistRun;
    if (current) {
      if (startExitOnly || current.status === "in_progress") {
        throw new ImpoundChecklistLinkError(
          409,
          "YARD_CHECKLIST_ALREADY_ACTIVE",
          "yard_checklist_already_active",
          "Já existe uma vistoria em andamento para esta custódia, tipo e etapa.",
        );
      }
      const reopened = await checklists.reopenRun(actor, current.id, {
        reason: "Reenvio da vistoria de pátio.",
      });
      run = reopened.run.run;
    } else {
      const link = (runId: string) => ({
        tenantId: actor.tenantId,
        processId: validProcessId,
        checklistRunId: runId,
        linkSource: "AUTO" as const,
        createdBy: actor.userId,
      });
      run = await checklists.createRun(actor, {
        checklistId,
        relatedEntityType: "impound_process",
        relatedEntityId: validProcessId,
        clientRunKey: `yard:${validProcessId}:${role}`,
        answers: [],
        role,
        ...(startExitOnly ? {
          afterRunInserted: async (created, _inserted, transaction) => {
            await this.repository.createLinkInTransaction(transaction, link(created.id));
          },
        } : {}),
      });
      if (!startExitOnly) await this.repository.createLink(link(run.id));
    }

    this.repository.rememberChecklistRun?.({
      id: run.id,
      tenantId: run.tenantId,
      templateId: run.templateId,
      templateVersion: run.templateVersion,
      role: run.role,
      status: run.status,
      relatedEntityType: run.relatedEntityType,
      relatedEntityId: run.relatedEntityId,
      reopenedFromRunId: run.reopenedFromRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    });
    return run;
  }

  // ── B-LEG-M02-03a · contrato do servidor para a vistoria de pátio feita no app ───────────────────────────

  /**
   * `GET /mobile/yard-processes` — lista ESTREITA das custódias do recorte do ator, paginada e filtrável.
   * A OS não é obrigatória: o caminhão de terceiro chega sem ordem de serviço e é justamente ele que o
   * guincheiro precisa achar aqui. O recorte vem do ator autenticado, nunca de parâmetro do cliente
   * (`tenant_id`/`branch` forjados no body não são autoridade — §2.1).
   */
  async listYardProcesses(actor: ImpoundActorContext, query: RawRecord = {}): Promise<YardProcessListResult> {
    const limit = parseLimit(query.limit);
    const offset = parseOffset(query.offset);
    const status = parseOptionalStatus(query.status ?? query.statuses);
    const entryInspectionStatuses = parseEntryInspectionStatusFilter(query.entry_inspection_status ?? query.entryInspectionStatus);
    const scope = await this.resolveScope(actor);
    const checklists = await this.resolveChecklistService();
    const page = await this.repository.listYardProcesses(actor.tenantId, {
      ...(status ? { statuses: [status] } : {}),
      ...(optionalQueryUuid(query.branch_id ?? query.branchId, "branchId") ?? {}),
      ...(optionalQueryUuid(query.uop_id ?? query.uopId, "uopId") ?? {}),
      ...(optionalQueryUuid(query.yard_id ?? query.yardId, "yardId") ?? {}),
      ...(parseSearch(query.search ?? query.q) === undefined ? {} : { search: parseSearch(query.search ?? query.q) }),
      ...(scope.organizationWide ? {} : { scope: toYardScopeFilter(scope) }),
      ...(entryInspectionStatuses ? { entryInspectionStatuses } : {}),
      // A mesma leitura fresca de `findCurrentYardRun`: o espelho em memória do repositório de vínculo só é
      // escrito na criação; concluir/reabrir mudam o status na fonte (checklists), e a lista tem de ler de lá
      // para devolver exatamente a situação que o `available` devolve. Run que não existe mais: sem situação.
      readRunStatus: async (runId: string) => {
        try {
          return (await checklists.getRun(actor, runId)).run.status;
        } catch (error) {
          if (typeof error === "object" && error !== null && (error as { statusCode?: unknown }).statusCode === 404) {
            return undefined;
          }
          throw error;
        }
      },
      limit,
      offset,
    });

    return { items: page.items, total: page.total, limit, offset };
  }

  /**
   * `GET /mobile/yard-checklists/:processId/available?phase=entry` — o modelo PUBLICADO que o tipo cadastrado
   * escolhe, mais o estado da vistoria daquela fase. O cliente não escolhe modelo, papel, tipo nem tenant:
   * tudo aqui é resolvido do processo e da regra de aplicabilidade da organização (§2.1). Sem modelo
   * publicado, erro explícito — nunca formulário vazio.
   */
  async getYardChecklistAvailability(
    actor: ImpoundActorContext,
    processId: string,
    phase: string,
  ): Promise<YardChecklistAvailability> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const requestedPhase = yardPhase(phase);
    const role = yardRoleForPhase(requestedPhase);

    await this.assertYardProcessIsReachable(actor, validProcessId);
    const { vehicleInspectionType, checklistId } = await this.resolveYardTemplate(actor, validProcessId, role);

    const checklists = await this.resolveChecklistService();
    const template = await checklists.getTemplate(actor, checklistId);
    // O repositório já filtra modelo publicado; revalidar aqui é o que impede uma regra de aplicabilidade
    // apontando para modelo arquivado/rascunho de virar formulário no app (A-01, "modelo ausente falha").
    if (template.status !== "published") {
      throw new ImpoundChecklistLinkError(
        422,
        "YARD_CHECKLIST_TEMPLATE_NOT_CONFIGURED",
        "yard_checklist_template_not_configured",
        "Não há modelo publicado configurado para este tipo de veículo e etapa.",
      );
    }

    const current = await this.findCurrentYardRun(actor, validProcessId, role, checklistId);

    const profileRequiredSets = await this.readRequiredPhotoSets(actor.tenantId, validProcessId);
    return {
      processId: validProcessId,
      phase: requestedPhase,
      role,
      vehicleInspectionType,
      template,
      photoRequirements: buildYardPhotoRequirements(profileRequiredSets, requestedPhase === "entry" ? vehicleInspectionType : undefined),
      ...(current ? { currentRun: { id: current.id, status: current.status } } : {}),
    };
  }

  /**
   * `POST /mobile/sync/checklist-actions` · `checklist.yard_run_create` — criação idempotente pelo replay.
   *
   * Três chaves, três papéis, e elas NÃO se substituem (§2.3):
   *   · `(tenant, usuário, client_action_id)` em `client_run_key` — idempotência do replay offline;
   *   · `(processo, fase)` — uma vistoria de entrada ativa por custódia (conflito, nunca segunda run);
   *   · reabertura — só por `checklist_runs:reopen` com motivo, na rota existente. O replay NUNCA reabre.
   *
   * Run + vínculo AUTO commitam numa transação só (`afterRunInserted`): falha depois de criar a run não
   * deixa vistoria órfã no banco.
   */
  async createYardChecklistRunFromSync(
    actor: ImpoundActorContext,
    input: { readonly processId: string; readonly phase: string; readonly clientActionId: string },
  ): Promise<YardSyncCreation> {
    const validProcessId = parseRequiredUuid(input.processId, "processId");
    const clientActionId = input.clientActionId.trim();

    if (!clientActionId) {
      throw new ImpoundChecklistLinkError(
        400,
        "BAD_REQUEST",
        "client_action_id_required",
        "client_action_id is required.",
      );
    }
    if (clientActionId.length > YARD_CLIENT_ACTION_ID_MAX_LENGTH) {
      throw new ImpoundChecklistLinkError(
        400,
        "BAD_REQUEST",
        "client_action_id_too_long",
        `client_action_id must have at most ${YARD_CLIENT_ACTION_ID_MAX_LENGTH} characters.`,
      );
    }

    const role = yardRoleForPhase(input.phase);
    await this.assertYardProcessIsReachable(actor, validProcessId);
    const { checklistId } = await this.resolveYardTemplate(actor, validProcessId, role);

    const checklists = await this.resolveChecklistService();
    const clientRunKey = yardSyncClientRunKey(actor.userId, clientActionId);

    // 1) Replay da MESMA ação: devolve o mesmo run id, sem versão nova e sem reabrir (A-03, T-03). O
    //    fingerprint canônico é o que ficou gravado na run — processo, fase e tipo de entidade —, nunca o
    //    que o cliente declara agora.
    const replayed = await checklists.findRunByClientKey(actor, clientRunKey);
    if (replayed) {
      const sameTarget =
        replayed.relatedEntityType === YARD_RELATED_ENTITY_TYPE &&
        replayed.relatedEntityId === validProcessId &&
        replayed.role === role;

      return sameTarget ? { kind: "replayed", run: replayed } : { kind: "payload_mismatch", run: replayed };
    }

    // 2) Outra ação já abriu a vistoria desta fase? Conflito, e o `server_id` diz ao app para qual run ele
    //    deve remapear a fila — não é sucesso falso nem reabertura (M-07).
    const current = await this.findCurrentYardRun(actor, validProcessId, role, checklistId);
    if (current) {
      // Replay CONCORRENTE da mesma ação (Emenda 03a-escopo-3 §2): o passo 1 leu antes do commit do
      // outro lado e o passo 2 já enxerga a run dele. Chave igual = mesmo (tenant, usuário, ação) no mesmo
      // alvo, recortado acima por processo, fase e modelo → é o mesmo replay, não outra vistoria.
      if (current.clientRunKey === clientRunKey) {
        return { kind: "replayed", run: current };
      }
      return { kind: "conflict", reason: yardConflictReasonForStatus(current.status), runId: current.id };
    }

    // A saída nasce só com a permissão dela, também pela fila do aparelho. A trava fica depois do replay e do
    // conflito: a ação já gravada continua devolvendo o mesmo recibo.
    if (role === "custody_exit" && !actor.permissions.includes("impound:yard_exit_checklist_execute")) {
      throw new ImpoundChecklistLinkError(
        403, "FORBIDDEN", "permission_required",
        "One of these permissions is required: impound:yard_exit_checklist_execute.",
      );
    }

    // 3) Criação atômica. Se dois replays da mesma chave chegam juntos, o unique `(tenant_id,
    //    client_run_key)` arbitra: o perdedor recebe `created:false` e o upsert do vínculo não duplica.
    let inserted = false;
    const run = await checklists.createRun(actor, {
      checklistId,
      relatedEntityType: YARD_RELATED_ENTITY_TYPE,
      relatedEntityId: validProcessId,
      clientRunKey,
      answers: [],
      role,
      afterRunInserted: async (createdRun, created, transaction) => {
        inserted = created;
        await this.repository.createLinkInTransaction(transaction, {
          tenantId: actor.tenantId,
          processId: validProcessId,
          checklistRunId: createdRun.id,
          linkSource: "AUTO",
          createdBy: actor.userId,
        });
      },
    });

    this.repository.rememberChecklistRun?.({
      id: run.id,
      tenantId: run.tenantId,
      templateId: run.templateId,
      templateVersion: run.templateVersion,
      role: run.role,
      status: run.status,
      relatedEntityType: run.relatedEntityType,
      relatedEntityId: run.relatedEntityId,
      reopenedFromRunId: run.reopenedFromRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    });

    return { kind: inserted ? "created" : "replayed", run };
  }

  /**
   * 404 uniforme: processo inexistente, de outra organização, ou de filial/UOP/pátio fora do recorte do ator
   * respondem IGUAL — a resposta não revela existência (§2.7, A-04).
   */
  private async assertYardProcessIsReachable(actor: ImpoundActorContext, processId: string): Promise<void> {
    if (!(await this.repository.processExists(actor.tenantId, processId))) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }

    const scope = await this.resolveScope(actor);
    if (scope.organizationWide) return;

    const location = await this.repository.getYardProcessLocation(actor.tenantId, processId);
    if (!location || !yardProcessInScope(location, toYardScopeFilter(scope))) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
  }

  private async resolveYardTemplate(
    actor: ImpoundActorContext,
    processId: string,
    role: YardChecklistRole,
  ): Promise<{ readonly vehicleInspectionType: YardVehicleInspectionType; readonly checklistId: string }> {
    const context = await this.repository.getYardChecklistProcessContext(actor.tenantId, processId);
    if (!context) {
      throw new ImpoundChecklistLinkError(
        422,
        "YARD_CHECKLIST_VEHICLE_TYPE_REQUIRED",
        "yard_checklist_vehicle_type_required",
        "O processo precisa de um tipo de veículo compatível antes da vistoria.",
      );
    }

    const checklistId = await this.repository.findYardChecklistTemplate(
      actor.tenantId,
      context.vehicleInspectionType,
      role,
      context.yardId,
    );
    if (!checklistId) {
      throw new ImpoundChecklistLinkError(
        422,
        "YARD_CHECKLIST_TEMPLATE_NOT_CONFIGURED",
        "yard_checklist_template_not_configured",
        "Não há modelo publicado configurado para este tipo de veículo e etapa.",
      );
    }

    return { vehicleInspectionType: context.vehicleInspectionType, checklistId };
  }

  /**
   * A versão que VALE hoje para (processo, fase): o vínculo aponta para a vistoria ORIGINAL e a cadeia de
   * reaberturas é resolvida pelo repositório (`currentRunId`). `undefined` quando ainda não existe nenhuma.
   */
  private async findCurrentYardRun(
    actor: ImpoundActorContext,
    processId: string,
    role: YardChecklistRole,
    checklistId?: string,
  ): Promise<ChecklistRun | undefined> {
    const linked = await this.repository.listChecklistRunsForProcess(actor.tenantId, processId);
    const root = linked.find((run) => run.role === role && (checklistId === undefined || run.templateId === checklistId));
    const currentId = root?.currentRunId ?? root?.id;
    if (!currentId) return undefined;

    const checklists = await this.resolveChecklistService();
    return (await checklists.getRun(actor, currentId)).run;
  }

  private async resolveScope(actor: ImpoundActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return ORGANIZATION_WIDE_SCOPE;
    return resolveEffectiveActorAccessScope(this.accessScopes, actor);
  }

  // Ω-VID PR-04 (§Parte D) — vínculo MANUAL. impound:update REUSADA (gate na rota) — a junta de arquitetura
  // decidiu não criar permissão nova aqui: ação reversível/aditiva (elo de navegação), diferente do merge de
  // identidade (irreversível na prática, vehicle_identity:merge dedicada).
  async linkChecklistRun(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessChecklistLink> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const checklistRunId = parseRequiredUuid(body.checklistRunId, "checklistRunId");

    await this.assertYardProcessIsReachable(actor, validProcessId);

    // A ChecklistRun referenciada precisa pertencer ao MESMO tenant (404 se não — nunca vaza existência
    // cross-tenant). A vistoria de saída vale só para o processo em que nasceu: ligada a outro, passaria por saída dele.
    const run = await this.repository.findChecklistRun(actor.tenantId, checklistRunId);
    if (!run || (run.role === "custody_exit" && run.relatedEntityId?.toLowerCase() !== validProcessId.toLowerCase())) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run was not found for this tenant.");
    }

    return this.repository.createLink({
      tenantId: actor.tenantId,
      processId: validProcessId,
      checklistRunId,
      linkSource: "MANUAL",
      createdBy: actor.userId,
    });
  }

  // Ω-VID PR-04 (§Parte D) — leitura sob guarda DUPLA impound:read + checklist_runs:read (gate na rota, achado
  // da junta: field_technician tem a 1ª sem a 2ª — reusar só impound:read vazaria dado hoje escondido dele).
  async listChecklistRuns(actor: ImpoundActorContext, processId: string): Promise<readonly ChecklistRunSummary[]> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    await this.assertYardProcessIsReachable(actor, validProcessId);
    const runs = await this.repository.listChecklistRunsForProcess(actor.tenantId, validProcessId);
    return Promise.all(runs.map(async (run) => {
      if (!isCollectionInspection(run)) return run;
      const comparison = await this.readVisibleCollection(actor, run.id);
      return comparison ? { ...run, collectionInstruments: comparison.instruments } : run;
    }));
  }

  private async readVisibleCollection(actor: ImpoundActorContext, runId: string) {
    const checklists = await this.resolveChecklistService();
    try {
      const comparison = await checklists.getComparison(actor, runId);
      const instruments = readCollectionInstruments(comparison.run, comparison.template?.components ?? [], comparison.answers);
      return instruments ? { run: comparison.run, instruments } : undefined;
    } catch (error) {
      if (error instanceof ChecklistError && error.statusCode === 404) return undefined;
      throw error;
    }
  }

  async getEntryInspectionSuggestion(actor: ImpoundActorContext, processId: string) {
    const validProcessId = parseRequiredUuid(processId, "processId");
    await this.assertYardProcessIsReachable(actor, validProcessId);
    const linked = await this.repository.listChecklistRunsForProcess(actor.tenantId, validProcessId);
    const yard = linked.find((run) => run.role === "custody_yard");
    const yardId = yard?.currentRunId ?? yard?.id;
    if (!yardId && !linked.some(isCollectionInspection)) return null;
    const checklists = await this.resolveChecklistService();
    const currentYard = yardId ? await checklists.getRun(actor, yardId) : undefined;
    const yardRun = isCompletedInspection(currentYard?.run.status) ? currentYard : undefined;
    const entry = await this.toComparisonRun(actor, yardRun);
    const fields = suggestEntryInspection(entry?.components ?? []);
    const collection = fields.hodometro === null ? linked.find(isCollectionInspection) : undefined;
    const reading = collection ? await this.readVisibleCollection(actor, collection.currentRunId ?? collection.id) : undefined;
    const collectionKm = isCompletedInspection(reading?.run.status) ? reading?.instruments.odometerKm : null;
    const origin = yardRun?.run ?? (collectionKm != null ? reading?.run : undefined);
    if (!origin) return null;

    return {
      fields: collectionKm == null ? fields : { ...fields, hodometro: String(collectionKm), hodometroOrigem: "coleta" as const },
      completedAt: origin.completedAt?.toISOString() ?? null,
      completedBy: origin.completedBy ?? null,
    };
  }

  async getYardChecklistComparison(
    actor: ImpoundActorContext,
    processId: string,
  ): Promise<YardChecklistComparisonResult> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    await this.assertYardProcessIsReachable(actor, validProcessId);

    const { base, exitDetails } = await this.loadYardExitComparison(actor, validProcessId);
    // B-LEG-M02-04b-serv (E2.8): a allowlist pública — o núcleo 04a + liberação ativa, retrato do retirante
    // SEM documento e o veredito da MESMA função pura que o portão do consume e o GET da liberação usam (A5).
    const exitContext: YardExitRecipientContext = (await this.repository.getYardExitRecipientContext(actor.tenantId, validProcessId)) ?? {};
    const activeRelease = this.activeReleaseFrom(exitContext);
    return {
      ...base,
      releaseId: activeRelease?.id ?? null,
      recipientPartyId: activeRelease?.recipientPartyId ?? null,
      recipientName: exitContext.recipientName ?? null,
      recipientVersion: activeRelease ? activeRelease.recipientVersion : null,
      exitProofStatus: this.exitProofStatusOf(exitDetails, activeRelease),
      acknowledgement: latestYardExitAcknowledgement(exitDetails),
    };
  }

  async getYardExitWriteContext(
    actor: ImpoundActorContext,
    processId: string,
    runId: string,
  ): Promise<YardExitWriteContext> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    await this.assertYardProcessIsReachable(actor, validProcessId);
    const { base, exitDetails } = await this.loadYardExitComparison(actor, validProcessId);
    if (base.exitRunId !== runId) {
      throw new ImpoundChecklistLinkError(
        409,
        "YARD_EXIT_NOT_CURRENT",
        "yard_exit_not_current",
        "Only the current yard exit inspection can receive divergence or acknowledgement data.",
      );
    }
    const exitContext: YardExitRecipientContext = (await this.repository.getYardExitRecipientContext(actor.tenantId, validProcessId)) ?? {};
    const activeRelease = this.activeReleaseFrom(exitContext);
    const signature = exitDetails ? readResponsibleSignature(exitDetails) : undefined;
    return {
      comparison: base,
      ...(exitContext.recipientPartyId ? { recipientPartyId: exitContext.recipientPartyId } : {}),
      ...(signature ? { recipientSignatureStatus: signature.status } : {}),
      ...(activeRelease ? { activeRelease } : {}),
    };
  }

  /** O núcleo 04a da comparação + os detalhes da saída vigente (entrada da prova, E2.7). */
  private async loadYardExitComparison(
    actor: ImpoundActorContext,
    validProcessId: string,
  ): Promise<{
    readonly base: YardChecklistComparisonBase;
    readonly exitDetails: Awaited<ReturnType<ChecklistService["getRun"]>> | undefined;
  }> {
    const linked = await this.repository.listChecklistRunsForProcess(actor.tenantId, validProcessId);
    const checklists = await this.resolveChecklistService();
    const loadCurrent = async (role: YardChecklistRole) => {
      const root = linked.find((run) => run.role === role);
      const currentId = root?.currentRunId ?? root?.id;
      return currentId ? checklists.getRun(actor, currentId) : undefined;
    };
    const [entryDetails, exitDetails] = await Promise.all([
      loadCurrent("custody_yard"),
      loadCurrent("custody_exit"),
    ]);
    const [entry, exit] = await Promise.all([
      this.toComparisonRun(actor, entryDetails),
      this.toComparisonRun(actor, exitDetails),
    ]);
    const comparison = entryDetails && exitDetails && (!entry || !exit)
      ? { state: "incompatible_models" as const, differences: [] }
      : compareYardEntryExit({ ...(entry ? { entry } : {}), ...(exit ? { exit } : {}) });
    const hasDivergence = comparison.state === "comparable" && comparison.differences.length > 0;
    const acknowledged = (exitDetails?.acknowledgements.length ?? 0) > 0;

    return {
      base: {
        entryRunId: entryDetails?.run.id ?? null,
        exitRunId: exitDetails?.run.id ?? null,
        entryStatus: entryDetails?.run.status ?? null,
        exitStatus: exitDetails?.run.status ?? null,
        state: comparison.state,
        differences: comparison.differences.map(({ componentKey, label, entryValue, exitValue }) => ({
          componentKey,
          label,
          entryValue,
          exitValue,
        })),
        acknowledgementStatus:
          !hasDivergence ? "not_required" : acknowledged ? "acknowledged" : "pending",
      },
      exitDetails,
    };
  }

  private activeReleaseFrom(exitContext: YardExitRecipientContext): YardExitActiveRelease | undefined {
    if (!exitContext.releaseId || !exitContext.releaseCreatedAt) return undefined;
    return {
      id: exitContext.releaseId,
      createdAt: exitContext.releaseCreatedAt,
      recipientPartyId: exitContext.recipientPartyId ?? null,
      recipientVersion: exitContext.recipientVersion ?? 0,
    };
  }

  /**
   * O veredito da prova para a comparação (E2.7): sem saída → `missing_exit`; saída sem liberação ativa →
   * `not_bound_to_release`; com as duas, a MESMA função pura das outras portas decide (A5/A-14).
   */
  private exitProofStatusOf(
    exitDetails: Awaited<ReturnType<ChecklistService["getRun"]>> | undefined,
    activeRelease: YardExitActiveRelease | undefined,
  ): YardExitProofStatus {
    if (!exitDetails) return "missing_exit";
    if (!activeRelease) return "not_bound_to_release";
    return evaluateYardExitProof(proofInputFromRunDetails(exitDetails, activeRelease)).status;
  }

  private async toComparisonRun(
    actor: ImpoundActorContext,
    details: Awaited<ReturnType<ChecklistService["getRun"]>> | undefined,
  ): Promise<YardComparisonRun | undefined> {
    if (!details) return undefined;
    const checklists = await this.resolveChecklistService();
    const comparisonSource = await checklists.getComparison(actor, details.run.id);
    if (!comparisonSource.template) return undefined;
    const answers = new Map(details.answers.map((answer) => [answer.componentId, answer.value]));

    return {
      runId: details.run.id,
      templateId: details.run.templateId,
      templateVersion: details.run.templateVersion,
      components: comparisonSource.template.components.map((component) => ({
        componentKey: component.componentKey,
        label: component.label,
        type: component.type,
        value: answers.has(component.id) ? answers.get(component.id) : null,
      })),
    };
  }
}

function isCompletedInspection(status: string | undefined): boolean {
  return status === "completed" || status === "completed_with_divergence";
}

// Criado no primeiro uso: o repositório e este serviço se importam em ciclo, e a classe pode ainda não existir na carga.
let memoryRepositoryInstance: InMemoryImpoundChecklistLinkRepository | undefined;
function memoryRepository(): InMemoryImpoundChecklistLinkRepository {
  return (memoryRepositoryInstance ??= new InMemoryImpoundChecklistLinkRepository());
}
let defaultServicePromise: Promise<ImpoundChecklistLinkService> | undefined;

export function createMemoryImpoundChecklistLinkService(): ImpoundChecklistLinkService {
  return new ImpoundChecklistLinkService(memoryRepository());
}

export function getMemoryImpoundChecklistLinkRepositoryForTests(): InMemoryImpoundChecklistLinkRepository {
  return memoryRepository();
}

export async function createDefaultImpoundChecklistLinkService(): Promise<ImpoundChecklistLinkService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundChecklistLinkService();
  }
  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaImpoundChecklistLinkService(prisma));
  return defaultServicePromise;
}

export function resetImpoundChecklistLinkRuntimeForTests(): void {
  memoryRepository().reset();
  defaultServicePromise = undefined;
}

// B-SEG-RECORTE-PATIO (F06) — composição única do serviço em Prisma, exportada para a F12 reusar com o mesmo cliente.
export async function buildPrismaImpoundChecklistLinkService(client: import("@prisma/client").PrismaClient): Promise<ImpoundChecklistLinkService> {
  const [{ RlsPrismaImpoundChecklistLinkRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./impound.checklist-link-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);

  // B-LEG-M02-03a — o MESMO leitor de escopo que o `ImpoundService` usa: a lista de pátio e a criação da
  // vistoria respeitam a filial/UOP/pátio/órgão concedidos ao ator, e a ausência de grant falha fechada.
  const readRequiredPhotoSets: YardRequiredPhotoSetsReader = async (tenantId, processId) => {
    return withTenantRls(client, tenantId, async (tx) => {
      const process = await tx.impoundProcess.findFirst({
        where: { tenant_id: tenantId, id: processId },
        select: { profile_id: true },
      });
      if (!process) return null;
      const profile = await tx.jurisdictionProfile.findFirst({
        where: { tenant_id: tenantId, id: process.profile_id },
        select: { required_photo_sets: true },
      });
      if (!Array.isArray(profile?.required_photo_sets)) return null;
      return profile.required_photo_sets.map((entry) => String(entry));
    });
  };

  return new ImpoundChecklistLinkService(
    new RlsPrismaImpoundChecklistLinkRepository(client),
    createDefaultChecklistService,
    new RlsUserAccessScopeRepository(client),
    readRequiredPhotoSets,
  );
}

/**
 * Fase pedida pelo app. Só `entry`/`exit` passam; qualquer outra coisa é 422 explícito, nunca default
 * silencioso — adivinhar a fase criaria uma vistoria de entrada onde o guincheiro pediu outra coisa.
 */
export function yardPhase(value: unknown): YardChecklistPhase {
  const phase = typeof value === "string" ? value.trim() : "";
  if (phase === "entry" || phase === "exit") return phase;

  throw new ImpoundChecklistLinkError(
    422,
    "YARD_CHECKLIST_PHASE_INVALID",
    "yard_checklist_phase_invalid",
    "Informe a etapa da vistoria como entrada ou saída.",
  );
}

function yardRoleForPhase(phase: string): YardChecklistRole {
  return yardPhase(phase) === "exit" ? "custody_exit" : "custody_yard";
}

/**
 * Motivo do conflito quando já existe vistoria daquela fase. As três razões já têm orientação no contrato do
 * sync (`TERMINAL_CONFLICT_NEXT_ACTIONS` de `mobile-checklist-sync.ts`): concluída NÃO se reabre pelo replay
 * (reabertura exige `checklist_runs:reopen` da gestão, com motivo), cancelada não é prova de nada, e a ativa
 * manda o app ADOTAR a run que já existe em vez de criar uma segunda.
 */
function yardConflictReasonForStatus(status: string): string {
  if (status === "in_progress") return "yard_checklist_already_active";
  if (status === "cancelled") return "checklist_run_cancelled";
  return "checklist_run_locked";
}

type YardProcessFilterKey = "branchId" | "uopId" | "yardId";

/** Filtro opcional de UUID da query: inválido é 400 explícito, nunca filtro ignorado em silêncio. */
function optionalQueryUuid(
  value: unknown,
  field: YardProcessFilterKey,
): { readonly [key in YardProcessFilterKey]?: string } | undefined {
  const parsed = parseOptionalUuid(value, field);
  return parsed === undefined ? undefined : { [field]: parsed };
}
