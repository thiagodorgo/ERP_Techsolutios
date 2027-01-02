import {
  InMemoryChecklistApplicabilityRepository,
  applicabilityBucketKey,
} from "./applicability/checklist-applicability.repository.js";
import {
  checklistApplicabilityBucketConflictError,
  checklistApplicabilityIncompleteError,
  checklistApplicabilityTemplateNotPublishedError,
  type ChecklistApplicabilityRule,
  type CreateChecklistApplicabilityRuleInput,
  type UpdateChecklistApplicabilityRuleInput,
} from "./applicability/checklist-applicability.types.js";
import { createHash, randomUUID } from "node:crypto";

import {
  appendCloudUsageInMemory,
  appendChecklistRunUsageInMemory,
  buildAttachmentDownloadUsageEvents,
  buildAttachmentUploadUsageEvents,
  buildChecklistRunUsageEvents,
} from "../cloud-usage/cloud-usage.capture.js";
import {
  COLLECTION_ODOMETER,
  isSupplementalInstrument,
  parseSupplementalInstrument,
  supplementalCollectionAnswers,
  type CollectionInstrumentUpdate,
} from "./collection-instruments.js";
import type { ChecklistAuditEvent } from "./checklist.audit.js";
import {
  assertChecklistRunCompletionTarget,
  assertChecklistRunFieldWritable,
  assertChecklistRunMutable,
  assertChecklistRunReopenable,
  assertChecklistRunStatusTransition,
  checklistRunAlreadyReopenedError,
  checklistRunTemplateArchivedError,
  CHECKLIST_RUN_ACTIVE_STATUSES,
} from "./checklist.run-lifecycle.js";
import type {
  ChecklistAcknowledgement,
  ChecklistAttachment,
  ChecklistMarker,
  ChecklistRun,
  ChecklistRunAnswer,
  ChecklistRunRole,
  ChecklistRunStatus,
  ChecklistStatus,
  ChecklistTemplate,
  ChecklistTemplateComponent,
} from "./checklist.types.js";
import { ChecklistAnswerConflictError, ChecklistError, isCollectionExceptionRun } from "./checklist.types.js";
import type {
  ChecklistComponentInput,
  CreateChecklistAcknowledgementInput,
  CreateChecklistAttachmentInput,
  CreateChecklistMarkerInput,
  CreateChecklistRunInput,
  CreateChecklistTemplateInput,
  UpdateChecklistTemplateInput,
  UpsertChecklistAnswerInput,
} from "./checklist.validator.js";
import { classifyTemplateChange } from "./checklist.template-change.js";

export type CreateTemplateData = CreateChecklistTemplateInput & {
  readonly tenantId: string;
  readonly actorUserId: string;
};

export type UpdateTemplateData = UpdateChecklistTemplateInput & {
  readonly tenantId: string;
  readonly checklistId: string;
  readonly actorUserId: string;
};

export type TemplateMutationResult = ChecklistTemplate & {
  readonly template: ChecklistTemplate;
  readonly previous: ChecklistTemplate;
  readonly activeRuns: number;
};

export class ChecklistTemplateStaleError extends Error {
  constructor() {
    super("Checklist template changed since it was read.");
    this.name = "ChecklistTemplateStaleError";
  }
}

export class ChecklistTemplateInUseError extends Error {
  constructor(readonly activeRuns: number) {
    super("Checklist template has active runs.");
    this.name = "ChecklistTemplateInUseError";
  }
}

/**
 * B-LEG-M02-03a — alça OPACA da transação que inseriu a run.
 *
 * Só o repositório que a produziu sabe interpretá-la (o Prisma entrega o próprio `TransactionClient` da
 * transação interativa aberta pelo `withTenantRls`; o double em memória entrega `null`). Quem a recebe não a
 * inspeciona: apenas a devolve intacta ao repositório que precisa escrever na MESMA transação. O tipo existe
 * para que a criação da vistoria de pátio e o vínculo AUTO ao processo de custódia committem juntos — com dois
 * commits, uma falha entre eles deixaria no banco uma prova jurídica do estado do veículo sem o dossiê que a
 * aponta, e o replay do `client_action_id` cairia em `created:false` sem nunca refazer o vínculo.
 */
export type ChecklistTransactionToken = {
  readonly checklistTransaction: unknown;
};

/** Trabalho executado DENTRO da transação que insere a run (ver `ChecklistTransactionToken`). */
export type AfterRunInserted = (
  run: ChecklistRun,
  created: boolean,
  transaction: ChecklistTransactionToken,
) => Promise<void>;

export type CreateRunData = CreateChecklistRunInput & {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly authorizeCreation?: (executionTemplateType: ChecklistTemplate["type"]) => void;
  // CHECKLIST P1 PR-04c (§9) — fase da linha de junção que originou esta run. INTERNA: o parser REST
  // (`parseCreateChecklistRunDto`) não a lê, então nenhum cliente consegue declarar a própria fase; só o
  // despacho a carimba, a partir do conjunto de vistorias da ordem.
  readonly role?: ChecklistRunRole;
  // B-LEG-M02-03a — efeito que commita JUNTO com a run (mesma transação, mesmo contexto RLS). A vistoria de
  // pátio o usa para gravar o vínculo AUTO ao processo na mesma unidade atômica (§2.3 do plano).
  readonly afterRunInserted?: AfterRunInserted;
  // d15colsrv (F2) — justificativa da vistoria de coleta/entrega gravada NO INSERT (uma por versão, atômica
  // com a run e com a auditoria). Autor/hora vêm do servidor, nunca do DTO.
  readonly collectionJustification?: string;
};

export function collectionActionConflictError(): ChecklistError {
  return new ChecklistError(409, "CHECKLIST_COLLECTION_ACTION_CONFLICT", "checklist_collection_action_conflict",
    "A chave desta ação de coleta já foi usada com outros dados ou não tem resultado confirmado.");
}

export function collectionReceiptKey(userId: string, actionId: string): string {
  return JSON.stringify(["checklist.collection", userId, actionId]);
}

export const COLLECTION_START_KEY_PREFIX = "web-collection:";

export function assertCollectionStartReplay(data: CreateRunData, run: ChecklistRun): void {
  if (!data.collectionStartActionId) return;
  if (
    run.startedBy === data.actorUserId &&
    run.templateId === data.checklistId &&
    run.relatedEntityType === data.relatedEntityType &&
    run.relatedEntityId === data.relatedEntityId &&
    run.collectionJustification === data.collectionJustification
  ) return;
  throw new ChecklistError(
    409,
    "COLLECTION_START_CONFLICT",
    "collection_start_conflict",
    "Já existe uma vistoria para este pedido com outros dados.",
  );
}

export type CollectionMobileAction = {
  readonly actionId: string;
  readonly fingerprint: string;
  readonly capturedAt: string;
  readonly preserveAnswerValue?: boolean;
};

export type CollectionReceiptIdentity = Pick<CollectionMobileAction, "actionId" | "fingerprint"> & { readonly userId: string };

export type UpdateRunData = {
  // Fora da coleta, o sync só confere se a chave já pertence a uma leitura de coleta.
  readonly collectionReceipt?: CollectionMobileAction & { readonly userId: string; readonly checkOnly?: boolean };
  readonly collectionInstruments?: CollectionInstrumentUpdate;
  readonly collectionReadingIds?: ReadonlySet<string>;
  readonly supplementalAnswers?: readonly UpsertChecklistAnswerInput[];
  readonly tenantId: string;
  readonly runId: string;
  readonly status?: ChecklistRunStatus;
  readonly answers: readonly UpsertChecklistAnswerInput[];
  readonly answerChannel?: "web" | "sync";
};

const COLLECTION_WEB_ANSWER = "collection_web_answer";
const COLLECTION_CAPTURED_AT = "collection_captured_at";

export function prepareChecklistAnswerUpdates(data: UpdateRunData, run: ChecklistRun, answers: readonly ChecklistRunAnswer[]) {
  const byComponent = new Map(answers.map((answer) => [answer.componentId, answer]));
  const seen = new Set<string>();
  const collection = isCollectionExceptionRun(run);
  return data.answers.map((answer) => {
    if (seen.has(answer.componentId)) {
      throw new ChecklistError(400, "CHECKLIST_DUPLICATE_ANSWER", "checklist_duplicate_answer", "Envie apenas uma resposta por componente.");
    }
    seen.add(answer.componentId);
    const current = byComponent.get(answer.componentId);
    const before = current ? { value: current.value, version: current.updatedAt.toISOString() } : null;
    const webProtected = collection && current?.metadata[COLLECTION_WEB_ANSWER] === true;
    const versionChanged = answer.expectedVersion !== undefined && answer.expectedVersion !== (before?.version ?? null);
    // Clientes de campo legados não enviam a versão. A fila continua aceitando campos independentes,
    // mas uma resposta que passou pela web precisa de conferência antes de ser substituída.
    const unversionedSyncOverWeb = answer.expectedVersion === undefined && data.answerChannel === "sync" && webProtected;
    const retainValue = data.collectionReceipt?.preserveAnswerValue === true && current !== undefined;
    const capture = !retainValue && answer.expectedVersion === undefined && data.collectionReadingIds?.has(answer.componentId)
      ? data.collectionReceipt?.capturedAt : undefined;
    const previousCapture = current?.metadata[COLLECTION_CAPTURED_AT];
    const currentCaptureTime = typeof previousCapture === "string" ? Date.parse(previousCapture) : NaN;
    // Legacy rows have only a server write time. On equal timestamps, preserve the legacy value for review.
    const predatesReading = capture !== undefined && current !== undefined && answer.expectedVersion === undefined &&
      (Number.isFinite(currentCaptureTime)
        ? Date.parse(capture) < currentCaptureTime
        : Date.parse(capture) <= current.updatedAt.getTime());
    if (versionChanged || unversionedSyncOverWeb || predatesReading) {
      throw new ChecklistAnswerConflictError(answer.componentId, before);
    }
    const metadata = { ...answer.metadata };
    delete metadata[COLLECTION_WEB_ANSWER];
    delete metadata[COLLECTION_CAPTURED_AT];
    if (retainValue && typeof previousCapture === "string") metadata[COLLECTION_CAPTURED_AT] = previousCapture;
    if (capture) metadata[COLLECTION_CAPTURED_AT] = capture;
    if (webProtected || (collection && data.answerChannel === "web")) metadata[COLLECTION_WEB_ANSWER] = true;
    return { ...answer, value: retainValue ? current.value : answer.value, metadata, current };
  });
}

export function prepareChecklistRunUpdate(data: UpdateRunData, run: ChecklistRun, stored: readonly ChecklistRunAnswer[]) {
  const supplemental = data.supplementalAnswers ?? [];
  const prepared = prepareChecklistAnswerUpdates(
    { ...data, answers: [...data.answers, ...supplemental] },
    run,
    supplemental.length ? [...stored, ...supplementalCollectionAnswers(run)] : stored,
  );
  const answers = prepared.slice(0, data.answers.length);
  let instruments = data.collectionInstruments;
  for (const answer of prepared.slice(data.answers.length)) {
    if (!isSupplementalInstrument(answer.componentId)) continue;
    const capturedAt = answer.metadata[COLLECTION_CAPTURED_AT];
    const state = {
      version: nextChecklistAnswerVersion(answer.current, new Date()).toISOString(),
      ...(typeof capturedAt === "string" ? { capturedAt } : {}),
    };
    instruments = {
      ...instruments,
      ...parseSupplementalInstrument(answer.componentId, answer.value, data.collectionReceipt?.actionId),
      ...(answer.componentId === COLLECTION_ODOMETER ? { collectionOdometerState: state } : { collectionFuelState: state }),
    };
  }
  return { answers, instruments };
}

export function nextChecklistAnswerVersion(current: ChecklistRunAnswer | undefined, now: Date): Date {
  return current ? new Date(Math.max(now.getTime(), current.updatedAt.getTime() + 1)) : now;
}

// CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — reabertura de vistoria concluída. A run terminal NÃO é tocada:
// nasce uma NOVA run vinculada (`reopenedFromRunId`) com as respostas e as marcações de avaria copiadas, para
// o gestor/técnico corrigir sem redigitar. Anexos NÃO são copiados de propósito: duas linhas apontando para a
// MESMA chave de armazenamento tornariam a exclusão de uma capaz de cegar a outra (o binário original segue
// preservado e legível na versão anterior).
//
// B-LEG-M02-10a — `clientActionId` é a chave de idempotência DURÁVEL do ATO de reabrir (tabela
// `checklist_reopen_actions`, A-04 do plano). É opcional de propósito: a rota já existe e quem ainda não
// manda a chave continua funcionando SEM replay — o unique `(tenant_id, reopened_from_run_id)` segue
// barrando a dupla reabertura. Quando vem, o recibo é gravado na MESMA transação da sucessora: repetir a
// chave com o mesmo pedido devolve a versão já gravada (`replayed: true`), e a mesma chave com pedido
// diferente é recusada SEM mutação (`checklistReopenActionConflictError`).
export type ReopenRunData = {
  readonly tenantId: string;
  readonly runId: string;
  readonly actorUserId: string;
  readonly reason: string;
  readonly clientActionId?: string;
};

export type ReopenRunResult = {
  readonly run: ChecklistRun;
  readonly previous: ChecklistRun;
  readonly copiedAnswers: number;
  readonly copiedMarkers: number;
  // B-LEG-M02-10a — true quando o recibo de `clientActionId` já existia com o MESMO fingerprint: a sucessora
  // devolvida é a que aquele ato já tinha gravado, e o serviço não emite auditoria nem evento de novo.
  readonly replayed: boolean;
};

/**
 * B-LEG-M02-10a — fingerprint CANÔNICO do pedido de reabertura: sha-256 (hex) dos campos que definem o ato.
 *
 * É ele que separa REPLAY de CONFLITO sob a mesma `(tenant_id, actor_id, client_action_id)`. "Canônico" quer
 * dizer ordem de chaves fixa — a do literal abaixo, nunca a do body que o cliente mandou — e só o que o ato
 * declara: o motivo e a versão reaberta. O `sourceRunId` entra porque a MESMA chave do cliente apontada para
 * outra vistoria é OUTRO ato, não replay. Tenant e ator NÃO entram porque já são a chave do recibo (e
 * `tenant_id` nunca vem de campo declarado por cliente — §2.8).
 */
export function checklistReopenFingerprint(input: {
  readonly reason: string;
  readonly sourceRunId: string;
}): string {
  const canonical = JSON.stringify({ reason: input.reason, sourceRunId: input.sourceRunId });

  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * B-LEG-M02-10a — a MESMA chave de idempotência chegou com um pedido DIFERENTE do que já foi gravado.
 *
 * Não é o `checklistRunAlreadyReopenedError`: ali o ato é OUTRO (ninguém declarou chave, ou declarou outra) e
 * a versão seguinte já existe. Aqui o cliente repetiu um `client_action_id` que já produziu uma sucessora,
 * mas trocou o motivo ou a vistoria. Reenviar isso em silêncio criaria uma segunda versão para uma intenção
 * só — ou devolveria ao gestor uma versão que não é a que ele pediu. Recusa SEM mutação: o recibo é
 * só-inserção e a transação não grava nada.
 */
export function checklistReopenActionConflictError(): ChecklistError {
  return new ChecklistError(
    409,
    "CHECKLIST_RUN_REOPEN_ACTION_CONFLICT",
    "checklist_run_reopen_action_conflict",
    "Esta solicitação de reabertura já foi registrada com outro conteúdo. Confira a versão vigente da vistoria antes de enviar de novo.",
  );
}

/** Recibo do ato de reabrir, como o repositório em memória o guarda (paridade de caminho com o Postgres). */
export type ChecklistReopenActionRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly sourceRunId: string;
  readonly successorRunId: string;
  readonly fingerprint: string;
  readonly createdAt: Date;
};

/**
 * Chave do recibo no repositório em memória: organização + ator + chave do cliente, que é exatamente o unique
 * `checklist_reopen_actions_actor_action_key` do Postgres. Separador NUL porque `client_action_id` é texto
 * livre do cliente — com um separador imprimível, `"a|b" + "c"` e `"a" + "b|c"` colidiriam na mesma chave.
 */
export function checklistReopenActionKey(tenantId: string, actorId: string, clientActionId: string): string {
  return `${tenantId}\u0000${actorId}\u0000${clientActionId}`;
}

export type RepositoryRunDetails = {
  readonly replayed?: boolean;
  readonly run: ChecklistRun;
  readonly answers: readonly ChecklistRunAnswer[];
  readonly attachments: readonly ChecklistAttachment[];
  readonly markers: readonly ChecklistMarker[];
  readonly acknowledgements: readonly ChecklistAcknowledgement[];
};

// B-O6R-06 / EMENDA E1·2 (achado E2 do `critico-adversarial`) — A INTENÇÃO DE FATURAR VIAJA POR ASSINATURA.
//
// `repository.completeRun` tem TRÊS chamadores no serviço, e só UM deles fatura hoje:
//   · `service.completeRun`      → publica `checklist_run.completed`  → FATURA         → `true`
//   · `service.registerDivergence` → publica `divergence_reported`    → NÃO fatura     → `false`
//   · `service.acknowledgeRun`     → publica `acknowledgement_created`→ NÃO fatura     → `false`
//
// Capturar a unidade DENTRO do repositório, sem este parâmetro, faria a trilha do mobile
// (divergência → ciência) passar de 0 para 1 unidade cobrada — mudança de PREÇO que é decisão de
// produto, não deste bloco (`P-O6R-B06-DIVERGENCIA-MOBILE-NAO-FATURADA`).
//
// O parâmetro é OBRIGATÓRIO e SEM DEFAULT de propósito: é o compilador (`npm run check`) que recusa um
// QUARTO chamador que não declare a intenção. Um default silenciaria a decisão exatamente onde ela
// custa dinheiro. O aceite C6 prova a recusa por execução do `tsc`.
//
// ATENÇÃO (ressalva da rodada 2 do crítico): o conjunto "caminhos que levam uma run a estado concluído"
// é fechado por DUAS travas, em arquivos diferentes — esta assinatura E
// `assertChecklistRunStatusTransition` (`checklist.run-lifecycle.ts`), que barra com 409 o `updateRun`
// (REST e sync mobile) de saltar para `completed`/`completed_with_divergence`/`pending_acknowledgement`.
// Relaxar a segunda faz uma run chegar a concluída SEM métrica. O aceite C7 pina essa segunda trava.
export type CompleteRunBilling = {
  /** `true` só no caminho que HOJE publica `checklist_run.completed`. Ver tabela acima. */
  readonly meterCompletion: boolean;
};

// D-CHK-DISPATCH-CREATE (achado MÉDIA do crítico) — `createRun` sinaliza se REALMENTE inseriu (`created:true`)
// ou devolveu idempotentemente a run pré-existente (`created:false`, colisão de `client_run_key`/replay). O
// serviço PULA a auditoria `runCreated` + o `publishDomainEvent('checklist_run.created')` quando `created` é
// false — senão dois despachos concorrentes da mesma OS (ou 2× POST com o mesmo `client_run_key`) emitiriam o
// evento 2×, SUPER-CONTANDO a métrica FATURADA `checklist_runs_count` (dedup por `event.id`, único a cada
// emissão) e duplicando a auditoria "run created".
export type CreateRunResult = {
  readonly run: ChecklistRun;
  readonly created: boolean;
};

// d15colsrv (F2)
export type RecordCollectionJustificationData = {
  readonly tenantId: string;
  readonly runId: string;
  readonly actorUserId: string;
  readonly reason: string;
};

export type RecordCollectionJustificationResult = {
  readonly run: ChecklistRun;
  readonly recorded: boolean;
};

export type CurrentYardExitRunInput = {
  readonly tenantId: string;
  readonly processId: string;
};

export interface ChecklistRepository {
  listTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]>;
  listPublishedTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]>;
  createTemplate(data: CreateTemplateData): Promise<ChecklistTemplate>;
  getTemplate(tenantId: string, checklistId: string): Promise<ChecklistTemplate | null>;
  getTemplateDetail(tenantId: string, checklistId: string): Promise<{ readonly template: ChecklistTemplate; readonly activeRuns: number } | null>;
  getTemplateForRun(tenantId: string, checklistId: string, execution?: YardChecklistExecution): Promise<ChecklistTemplate | null>;
  updateTemplate(data: UpdateTemplateData): Promise<TemplateMutationResult | null>;
  archiveTemplate(tenantId: string, checklistId: string, actorUserId: string, expectedUpdatedAt?: Date): Promise<TemplateMutationResult | null>;
  /** Publica e grava a aplicabilidade declarada numa só unidade: sem componente ou sem regra viva, nada muda. */
  publishTemplate(
    tenantId: string,
    checklistId: string,
    actorUserId: string,
    expectedUpdatedAt?: Date,
    applicability?: readonly DeclaredApplicabilityRule[],
  ): Promise<TemplateMutationResult | null>;
  listApplicabilityRules(tenantId: string): Promise<readonly ChecklistApplicabilityRule[]>;
  createApplicabilityRule(input: CreateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule>;
  /** Devolve `undefined` se a regra não existe; recusa tirar a última regra viva de um modelo publicado. */
  updateApplicabilityRule(input: UpdateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule | undefined>;
  listTemplatesByType(tenantId: string): Promise<readonly ChecklistTemplate[]>;
  createRun(data: CreateRunData, template: ChecklistTemplate): Promise<CreateRunResult>;
  listRuns(tenantId: string): Promise<readonly ChecklistRun[]>;
  getRun(tenantId: string, runId: string): Promise<RepositoryRunDetails | null>;
  findCollectionAuthorName?(tenantId: string, userId: string): Promise<string | undefined>;
  /** Versão terminal vigente da vistoria de saída ligada ao processo, sempre recortada pelo tenant. */
  getCurrentYardExitRun(input: CurrentYardExitRunInput): Promise<RepositoryRunDetails | null>;
  // P0a — lookup durável por chave de idempotência do mobile (local_run_id). tenant-scoped.
  getRunByClientKey(tenantId: string, clientRunKey: string): Promise<ChecklistRun | null>;
  // CHECKLIST P1 PR-04c (§8) — carimba a FASE numa run que já existe, SÓ quando ela ainda não tem fase.
  // É o que a ADOÇÃO da run de chave legada faz: a vistoria em voo ganha proveniência de fase sem nascer de
  // novo (nascer de novo custaria uma unidade FATURADA e uma segunda run vazia na mesma ordem).
  //
  // Nunca sobrescreve uma fase já carimbada: a fase é a proveniência de NASCIMENTO da vistoria, e uma run
  // concluída é prova imutável — reescrevê-la mudaria retroativamente o que já foi assinado. Devolve `true`
  // quando carimbou de fato (a run existia no tenant e estava sem fase).
  stampRunRole(tenantId: string, runId: string, role: ChecklistRunRole): Promise<boolean>;
  // d15colsrv (F2) — grava a justificativa da vistoria de coleta/entrega (primeira gravação única e imutável).
  // Devolve null quando a run não existe no tenant (isolamento) ou não é da fase de exceção; `recorded:false`
  // quando o reenvio idêntico do MESMO autor devolve o registro já existente; lança 409 `collection_justification_conflict`
  // quando o primeiro registro é de texto/autor diferente (o primeiro vence).
  recordCollectionJustification(data: RecordCollectionJustificationData): Promise<RecordCollectionJustificationResult | null>;
  // D-CHK-DISPATCH-CREATE — lista as runs de uma entidade relacionada (ex.: work_order) para o guincheiro baixar
  // o server_run_id da OS despachada. tenant-scoped (cross-tenant → lista vazia, nunca vaza existência).
  listRunsByRelatedEntity(
    tenantId: string,
    relatedEntityType: string,
    relatedEntityId: string,
  ): Promise<readonly ChecklistRun[]>;
  /** As vistorias de VÁRIAS OS numa leitura só (a página da lista): apenas modelo, fase e situação. */
  listRunPhasesForWorkOrders(tenantId: string, workOrderIds: readonly string[]): Promise<readonly WorkOrderRunPhase[]>;
  hasCollectionReceipt(tenantId: string, userId: string, actionId: string): Promise<boolean>;
  /** O resultado já gravado desta MESMA ação de coleta (mesmo ator, vistoria e conteúdo); `null` = ainda não aplicada. */
  findCollectionReplay(tenantId: string, runId: string, receipt: CollectionReceiptIdentity): Promise<RepositoryRunDetails | null>;
  updateRun(data: UpdateRunData): Promise<RepositoryRunDetails | null>;
  completeRun(
    tenantId: string,
    runId: string,
    actorUserId: string,
    status: ChecklistRunStatus,
    billing: CompleteRunBilling,
  ): Promise<RepositoryRunDetails | null>;
  // CHECKLIST P1 PR-03 — cria a NOVA versão da vistoria a partir de uma run concluída (append-only). Devolve
  // null quando a run não existe no tenant (isolamento: nunca vaza existência); lança 409 quando a run não é
  // reabrível ou já foi reaberta.
  reopenRun(data: ReopenRunData): Promise<ReopenRunResult | null>;
  // B-LEG-M02-15c (T-15c-R3) — a run é uma VISTORIA HISTÓRICA importada do sistema antigo (o mapa
  // `legacy_inspection_maps` da organização aponta para ela)? OPCIONAL: o double em memória e os leitores
  // que não conhecem o mapa não o implementam, e o serviço chama com `?.` — a ausência preserva o
  // comportamento corrente de reabertura. Só os repositórios Prisma (que enxergam o mapa) implementam.
  isLegacyHistoricalRun?(tenantId: string, runId: string): Promise<boolean>;
  // CHECKLIST P1 PR-03 (P-CHK-INATIVAR-COM-RUN-ATIVA) — existe vistoria VIVA (in_progress/pending_acknowledgement)
  // deste modelo? É o que permite o `render` continuar servindo o formulário de um modelo INATIVADO para quem
  // já está no meio da vistoria, sem reabrir o modelo para NOVAS ordens.
  hasActiveRunsForTemplate(tenantId: string, templateId: string): Promise<boolean>;
  countActiveRunsForTemplate(tenantId: string, templateId: string): Promise<number>;
  createAttachment(tenantId: string, runId: string, actorUserId: string, data: CreateChecklistAttachmentInput, purpose?: "acknowledgement_signature"): Promise<ChecklistAttachment | null>;
  recordAttachmentDownload(tenantId: string, attachment: ChecklistAttachment, grantId: string): Promise<void>;
  createMarker(tenantId: string, runId: string, actorUserId: string, data: CreateChecklistMarkerInput): Promise<ChecklistMarker | null>;
  createAcknowledgement(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAcknowledgementInput,
  ): Promise<ChecklistAcknowledgement | null>;
  createAuditEvent(event: ChecklistAuditEvent): Promise<void>;
  reset?(): void;
}

// B-LEG-M02-03a — o double em memória não tem transação: a alça viaja vazia e quem a recebe (o repositório de
// vínculos em memória) a ignora. A garantia de atomicidade é do PostgreSQL e é medida lá (T-06).
const MEMORY_CHECKLIST_TRANSACTION: ChecklistTransactionToken = { checklistTransaction: null };

export type YardChecklistExecution = Pick<ChecklistRun, "id" | "templateVersion">;

export const YARD_CHECKLIST_ROLES = ["custody_yard", "custody_exit"] as const;

export function isYardChecklistRun(run: Pick<ChecklistRun, "role">): boolean {
  return run.role === "custody_yard" || run.role === "custody_exit";
}

export type WorkOrderRunPhase = {
  readonly workOrderId: string;
  readonly templateId: string;
  readonly role: string | null;
  readonly status: string;
};

export class InMemoryChecklistRepository implements ChecklistRepository {
  readonly applicability = new InMemoryChecklistApplicabilityRepository();
  private readonly templates = new Map<string, ChecklistTemplate>();
  private readonly collectionReceipts = new Map<string, { fingerprint: string; details: RepositoryRunDetails }>();
  private readonly runs = new Map<string, ChecklistRun>();
  private readonly templateSnapshots = new Map<string, ChecklistTemplate>();
  private readonly answers = new Map<string, ChecklistRunAnswer>();
  private readonly attachments = new Map<string, ChecklistAttachment>();
  private readonly markers = new Map<string, ChecklistMarker>();
  private readonly acknowledgements = new Map<string, ChecklistAcknowledgement>();
  // B-LEG-M02-10a — recibos do ato de reabrir, chaveados por organização+ator+client_action_id. Paridade de
  // CAMINHO com a tabela `checklist_reopen_actions`; a prova DURÁVEL do replay (pós-restart, sob concorrência)
  // é a suíte -db, não este Map.
  private readonly reopenActions = new Map<string, ChecklistReopenActionRecord>();
  private readonly auditEvents: ChecklistAuditEvent[] = [];

  async listTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return [...this.templates.values()]
      .filter((template) => template.tenantId === tenantId && template.status !== "archived")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listPublishedTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return [...this.templates.values()]
      .filter((template) => template.tenantId === tenantId && template.status === "published")
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createTemplate(data: CreateTemplateData): Promise<ChecklistTemplate> {
    if ([...this.templates.values()].some((template) => template.tenantId === data.tenantId && template.name === data.name && !template.deletedAt && template.status !== "inactive" && template.status !== "archived")) {
      throw new ChecklistError(409, "CHECKLIST_TEMPLATE_NAME_EXISTS", "template_name_exists", "Já existe um modelo ativo com este nome.");
    }
    const now = new Date();
    const templateId = randomUUID();
    const components = data.components.map((component, index) =>
      createComponent(data.tenantId, templateId, component, index, now),
    );
    const template: ChecklistTemplate = {
      id: templateId,
      tenantId: data.tenantId,
      name: data.name,
      description: data.description,
      type: data.type,
      status: "draft",
      version: 1,
      schema: buildSchema(data.schema, components),
      createdBy: data.actorUserId,
      updatedBy: data.actorUserId,
      createdAt: now,
      updatedAt: now,
      components,
    };

    this.templates.set(template.id, template);

    return template;
  }

  async getTemplate(tenantId: string, checklistId: string): Promise<ChecklistTemplate | null> {
    const template = this.templates.get(checklistId);

    if (!template || template.tenantId !== tenantId || template.status === "archived") {
      return null;
    }

    return template;
  }

  async getTemplateForRun(tenantId: string, checklistId: string, execution?: YardChecklistExecution): Promise<ChecklistTemplate | null> {
    const template = this.templates.get(checklistId);
    if (template?.tenantId !== tenantId) return null;
    if (!execution) return template;
    return this.templateSnapshots.get(execution.id) ?? (template.version === execution.templateVersion ? template : null);
  }

  private preserveYardTemplates(template: ChecklistTemplate): void {
    for (const run of this.runs.values()) {
      if (run.tenantId === template.tenantId && run.templateId === template.id && run.templateVersion === template.version &&
          isYardChecklistRun(run) && !this.templateSnapshots.has(run.id)) {
        this.templateSnapshots.set(run.id, structuredClone(template));
      }
    }
  }

  async getTemplateDetail(tenantId: string, checklistId: string) {
    const template = await this.getTemplate(tenantId, checklistId);
    return template ? { template, activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId) } : null;
  }

  async updateTemplate(data: UpdateTemplateData): Promise<TemplateMutationResult | null> {
    const template = await this.getTemplate(data.tenantId, data.checklistId);

    if (!template) {
      return null;
    }

    assertStatusUsesDedicatedEndpoint(data.status);

    if (template.updatedAt.getTime() !== data.expectedUpdatedAt.getTime()) {
      throw new ChecklistTemplateStaleError();
    }

    const activeRuns = await this.countActiveRunsForTemplate(data.tenantId, data.checklistId);
    const changeKind = classifyTemplateChange(template, data);
    if ((changeKind === "field" || data.status === "draft") && activeRuns > 0) {
      throw new ChecklistTemplateInUseError(activeRuns);
    }

    const now = nextTimestamp(template.updatedAt);
    // CHECKLIST P1 PR-02c (ALTA da junta) — PRESERVA a identidade do componente, espelhando o
    // repositório Prisma: quem mantém o `componentKey` mantém o `id`. Antes, cada save gerava id
    // novo para TODOS, e no caminho real isso fazia a resposta de um técnico offline (que aponta
    // para o id antigo, com FK Restrict) ser recusada para sempre.
    const components = data.components
      ? data.components.map((component, index) => {
          const rebuilt = createComponent(data.tenantId, template.id, component, index, now);
          const previous = template.components.find(
            (current) => current.componentKey === rebuilt.componentKey,
          );
          return previous ? { ...rebuilt, id: previous.id, createdAt: previous.createdAt } : rebuilt;
        })
      : [...template.components];
    const status = data.status ?? template.status;
    const updated: ChecklistTemplate = {
      ...template,
      name: data.name ?? template.name,
      description: data.description === null ? undefined : data.description ?? template.description,
      // CHECKLIST P1 PR-02c (P-CHK-PATCH-SEM-TYPE) — o tipo agora e gravado; ausente = mantem.
      type: data.type ?? template.type,
      status,
      version: template.status === "published" && changeKind === "field" ? template.version + 1 : template.version,
      schema: buildSchema(data.schema ?? template.schema, components),
      updatedBy: data.actorUserId,
      updatedAt: now,
      components,
      ...(status === "published" && !template.publishedAt ? { publishedAt: now } : {}),
    };

    this.preserveYardTemplates(template);
    this.templates.set(updated.id, updated);

    return { ...updated, template: updated, previous: template, activeRuns };
  }

  async archiveTemplate(tenantId: string, checklistId: string, actorUserId: string, expectedUpdatedAt?: Date): Promise<TemplateMutationResult | null> {
    const template = await this.getTemplate(tenantId, checklistId);

    if (!template) {
      return null;
    }

    assertExpectedUpdatedAt(template, expectedUpdatedAt);

    const now = nextTimestamp(template.updatedAt);
    const updated: ChecklistTemplate = {
      ...template,
      status: "archived",
      updatedBy: actorUserId,
      updatedAt: now,
      deletedAt: now,
    };

    this.preserveYardTemplates(template);
    this.templates.set(updated.id, updated);

    return { ...updated, template: updated, previous: template, activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId) };
  }

  async publishTemplate(
    tenantId: string,
    checklistId: string,
    actorUserId: string,
    expectedUpdatedAt?: Date,
    applicability: readonly DeclaredApplicabilityRule[] = [],
  ): Promise<TemplateMutationResult | null> {
    const template = await this.getTemplate(tenantId, checklistId);

    if (!template) {
      return null;
    }

    assertExpectedUpdatedAt(template, expectedUpdatedAt);

    if (template.components.length === 0) {
      throw new ChecklistError(422, "CHECKLIST_INVALID", "components_required", "Published checklist requires at least one component.");
    }

    // Tudo é conferido antes da primeira escrita: a unidade em memória não tem rollback.
    const active = await this.applicability.listActive(tenantId);
    const missing = missingApplicabilityRules(active, tenantId, checklistId, applicability);

    for (const rule of missing) {
      await this.applicability.create({ ...rule, tenantId, templateId: checklistId, createdBy: actorUserId });
    }

    const now = nextTimestamp(template.updatedAt);
    const updated: ChecklistTemplate = {
      ...template,
      status: "published",
      version: template.status === "published" ? template.version : template.version + 1,
      updatedBy: actorUserId,
      publishedAt: now,
      updatedAt: now,
      schema: buildSchema(template.schema, template.components),
    };

    this.preserveYardTemplates(template);
    this.templates.set(updated.id, updated);

    return { ...updated, template: updated, previous: template, activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId) };
  }

  listApplicabilityRules(tenantId: string): Promise<readonly ChecklistApplicabilityRule[]> {
    return this.applicability.list({ tenantId });
  }

  async createApplicabilityRule(input: CreateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule> {
    const template = await this.getTemplate(input.tenantId, input.templateId);
    if (!template || template.deletedAt) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }
    if (template.status !== "published") throw checklistApplicabilityTemplateNotPublishedError();
    return this.applicability.create(input);
  }

  async updateApplicabilityRule(
    input: UpdateChecklistApplicabilityRuleInput,
  ): Promise<ChecklistApplicabilityRule | undefined> {
    const current = await this.applicability.findById(input.tenantId, input.ruleId);
    if (!current || current.deletedAt) return undefined;
    const template = await this.getTemplate(input.tenantId, current.templateId);
    const published = template?.status === "published" && !template.deletedAt;
    if (input.isActive === true && !published) throw checklistApplicabilityTemplateNotPublishedError();
    if (input.isActive === false && published) {
      const others = (await this.applicability.listActive(input.tenantId)).filter(
        (rule) => rule.templateId === current.templateId && rule.id !== current.id,
      );
      if (others.length === 0) throw checklistApplicabilityIncompleteError();
    }
    return this.applicability.update(input);
  }

  async listTemplatesByType(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return this.listPublishedTemplates(tenantId);
  }

  async createRun(data: CreateRunData, template: ChecklistTemplate): Promise<CreateRunResult> {
    const currentTemplate = await this.getTemplate(data.tenantId, template.id);
    if (!currentTemplate || currentTemplate.status !== "published") {
      throw new ChecklistError(409, "CHECKLIST_NOT_PUBLISHED", "checklist_not_published", "Checklist must be published before execution.");
    }
    data.authorizeCreation?.(currentTemplate.type);
    // P0a — idempotência durável: se já existe uma run com esta client_run_key no tenant, devolve a existente
    // (não cria duplicata). Espelha o unique [tenant_id, client_run_key] do Postgres. `created:false` faz o
    // serviço PULAR audit + publishDomainEvent (não super-conta o faturamento).
    if (data.clientRunKey) {
      const existing = [...this.runs.values()].find(
        (run) => run.tenantId === data.tenantId && run.clientRunKey === data.clientRunKey,
      );

      if (existing) {
        assertCollectionStartReplay(data, existing);
        await data.afterRunInserted?.(existing, false, MEMORY_CHECKLIST_TRANSACTION);
        return { run: existing, created: false };
      }
    }

    const now = new Date();
    const run: ChecklistRun = {
      id: randomUUID(),
      tenantId: data.tenantId,
      templateId: template.id,
      templateVersion: currentTemplate.version,
      relatedEntityType: data.relatedEntityType,
      relatedEntityId: data.relatedEntityId,
      clientRunKey: data.clientRunKey,
      // CHECKLIST P1 PR-04c (§9) — a fase com que a vistoria nasce; ausente quando a run não vem do despacho.
      role: data.role,
      // d15colsrv (F1/F2) — tipo do modelo congelado e justificativa gravada no INSERT (paridade com o Postgres).
      executionTemplateType: currentTemplate.type,
      collectionJustification: data.collectionJustification,
      collectionJustifiedBy: data.collectionJustification ? data.actorUserId : undefined,
      collectionJustifiedAt: data.collectionJustification ? now : undefined,
      status: "in_progress",
      startedBy: data.actorUserId,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    // B-LEG-M02-03a — o efeito atômico roda ANTES de a run ficar visível no double: se ele falhar, nada foi
    // gravado aqui — a mesma garantia que o rollback da transação dá no PostgreSQL.
    if (data.afterRunInserted) await data.afterRunInserted(run, true, MEMORY_CHECKLIST_TRANSACTION);

    this.runs.set(run.id, run);
    this.upsertAnswers(data.tenantId, run.id, data.answers, now);

    // B-O6R-06 — DUBLE da captura transacional, pelo MESMO builder do caminho Prisma. `await` de
    // proposito: a suite em memoria tem de enxergar a unidade JA gravada quando `createRun` retorna,
    // como o Postgres a enxerga depois do commit. Nao e evidencia de atomicidade (isso e a suite -db).
    await appendChecklistRunUsageInMemory(buildChecklistRunUsageEvents("created", run));

    return { run, created: true };
  }

  async getRunByClientKey(tenantId: string, clientRunKey: string): Promise<ChecklistRun | null> {
    return (
      [...this.runs.values()].find(
        (run) => run.tenantId === tenantId && run.clientRunKey === clientRunKey,
      ) ?? null
    );
  }

  async stampRunRole(tenantId: string, runId: string, role: ChecklistRunRole): Promise<boolean> {
    const run = this.runs.get(runId);

    // `run.role != null` também barra o re-carimbo: espelha o `WHERE role IS NULL` do Postgres (a fase é
    // proveniência de nascimento, nunca reescrita).
    if (!run || run.tenantId !== tenantId || run.role != null) {
      return false;
    }

    this.runs.set(runId, { ...run, role, updatedAt: new Date() });
    return true;
  }

  // d15colsrv (F2) — duble do Postgres: a primeira gravação vence; reenvio idêntico do mesmo autor devolve o
  // registro existente; texto/autor diferente recusa (409). A imutabilidade/atomicidade de verdade é a suíte -db.
  async recordCollectionJustification(data: RecordCollectionJustificationData): Promise<RecordCollectionJustificationResult | null> {
    const run = this.runs.get(data.runId);

    if (!run || run.tenantId !== data.tenantId) {
      return null;
    }

    if (run.collectionJustifiedAt !== undefined) {
      if (run.collectionJustifiedBy === data.actorUserId && run.collectionJustification === data.reason) {
        return { run, recorded: false };
      }
      throw new ChecklistError(
        409,
        "COLLECTION_JUSTIFICATION_CONFLICT",
        "collection_justification_conflict",
        "This inspection already has a collection justification recorded.",
      );
    }

    assertChecklistRunFieldWritable(run);
    const updated: ChecklistRun = {
      ...run,
      collectionJustification: data.reason,
      collectionJustifiedBy: data.actorUserId,
      collectionJustifiedAt: new Date(),
      updatedAt: new Date(),
    };
    this.runs.set(run.id, updated);
    return { run: updated, recorded: true };
  }

  async listRunsByRelatedEntity(
    tenantId: string,
    relatedEntityType: string,
    relatedEntityId: string,
  ): Promise<readonly ChecklistRun[]> {
    return [...this.runs.values()]
      .filter(
        (run) =>
          run.tenantId === tenantId &&
          run.relatedEntityType === relatedEntityType &&
          run.relatedEntityId === relatedEntityId,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listRunPhasesForWorkOrders(
    tenantId: string,
    workOrderIds: readonly string[],
  ): Promise<readonly WorkOrderRunPhase[]> {
    const wanted = new Set(workOrderIds);
    return [...this.runs.values()].flatMap((run) =>
      run.tenantId === tenantId && run.relatedEntityType === "work_order" && run.relatedEntityId && wanted.has(run.relatedEntityId)
        ? [{ workOrderId: run.relatedEntityId, templateId: run.templateId, role: run.role ?? null, status: run.status }]
        : [],
    );
  }

  async listRuns(tenantId: string): Promise<readonly ChecklistRun[]> {
    return [...this.runs.values()]
      .filter((run) => run.tenantId === tenantId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async getRun(tenantId: string, runId: string): Promise<RepositoryRunDetails | null> {
    const run = this.runs.get(runId);

    if (!run || run.tenantId !== tenantId) {
      return null;
    }

    return this.buildRunDetails(run);
  }

  async getCurrentYardExitRun(input: CurrentYardExitRunInput): Promise<RepositoryRunDetails | null> {
    const roots = [...this.runs.values()]
      .filter(
        (run) =>
          run.tenantId === input.tenantId &&
          run.relatedEntityType === "impound_process" &&
          run.relatedEntityId === input.processId &&
          run.role === "custody_exit" &&
          run.reopenedFromRunId === undefined,
      )
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    let current = roots[0];
    while (current) {
      const successor = [...this.runs.values()].find(
        (run) => run.tenantId === input.tenantId && run.reopenedFromRunId === current?.id,
      );
      if (!successor) break;
      current = successor;
    }
    return current ? this.buildRunDetails(current) : null;
  }

  async hasCollectionReceipt(tenantId: string, userId: string, actionId: string): Promise<boolean> {
    return this.collectionReceipts.has(JSON.stringify([tenantId, collectionReceiptKey(userId, actionId)]));
  }

  async findCollectionReplay(tenantId: string, runId: string, receipt: CollectionReceiptIdentity): Promise<RepositoryRunDetails | null> {
    const previous = this.collectionReceipts.get(JSON.stringify([tenantId, collectionReceiptKey(receipt.userId, receipt.actionId)]));
    if (!previous || previous.details.run.id !== runId || previous.fingerprint !== receipt.fingerprint) return null;
    return { ...structuredClone(previous.details), replayed: true };
  }

  async updateRun(data: UpdateRunData): Promise<RepositoryRunDetails | null> {
    const receipt = data.collectionReceipt;
    const key = receipt && JSON.stringify([data.tenantId, collectionReceiptKey(receipt.userId, receipt.actionId)]);
    const previous = key && this.collectionReceipts.get(key);
    if (previous && receipt) {
      if (receipt.checkOnly || previous.details.run.id !== data.runId || previous.fingerprint !== receipt.fingerprint) {
        throw collectionActionConflictError();
      }
      return { ...structuredClone(previous.details), replayed: true };
    }
    const existing = this.runs.get(data.runId);

    if (!existing || existing.tenantId !== data.tenantId) {
      return null;
    }

    // CHECKLIST P1 PR-03 — trava de imutabilidade também NO REPOSITÓRIO (defesa em profundidade): quem chamar
    // daqui direto, sem passar pelo serviço, esbarra na mesma recusa 409.
    assertChecklistRunFieldWritable(existing);
    assertChecklistRunStatusTransition(data.status);
    const { answers, instruments } = prepareChecklistRunUpdate(data, existing, this.buildRunDetails(existing).answers);

    const now = new Date();
    const updated: ChecklistRun = {
      ...existing,
      status: data.status ?? existing.status,
      ...instruments,
      updatedAt: now,
    };

    this.runs.set(updated.id, updated);
    this.upsertAnswers(data.tenantId, updated.id, answers, now);

    const details = this.buildRunDetails(updated);
    if (key && receipt && !receipt.checkOnly) {
      this.collectionReceipts.set(key, { fingerprint: receipt.fingerprint, details: structuredClone(details) });
    }
    return details;
  }

  async completeRun(
    tenantId: string,
    runId: string,
    actorUserId: string,
    status: ChecklistRunStatus,
    billing: CompleteRunBilling,
  ): Promise<RepositoryRunDetails | null> {
    const existing = this.runs.get(runId);

    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }

    // Concluir duas vezes (ou concluir o que já está concluído/cancelado) é mutação de run terminal.
    assertChecklistRunMutable(existing);
    assertChecklistRunCompletionTarget(existing.status, status);

    const now = new Date();
    const updated: ChecklistRun = {
      ...existing,
      status,
      completedBy: status === "pending_acknowledgement" ? existing.completedBy : actorUserId,
      completedAt: status === "pending_acknowledgement" ? existing.completedAt : now,
      updatedAt: now,
    };

    this.runs.set(updated.id, updated);

    // B-O6R-06 / E1.2 — so o chamador que HOJE fatura declara `meterCompletion: true`. A trilha de
    // divergencia/ciencia do mobile continua valendo 0 unidades, como sempre valeu.
    if (billing.meterCompletion) {
      await appendChecklistRunUsageInMemory(buildChecklistRunUsageEvents("completed", updated));
    }

    return this.buildRunDetails(updated);
  }

  // CHECKLIST P1 PR-03 — reabertura append-only: a run concluída fica intacta e uma NOVA run nasce vinculada a
  // ela, herdando modelo/versão, vínculo com a OS/custódia, respostas e marcações. `clientRunKey` NÃO é
  // herdado (é a chave de idempotência do app para AQUELA criação; herdá-la colidiria no unique).
  async reopenRun(data: ReopenRunData): Promise<ReopenRunResult | null> {
    const previous = this.runs.get(data.runId);

    if (!previous || previous.tenantId !== data.tenantId) {
      return null;
    }

    // B-LEG-M02-10a — replay/conflito do recibo ANTES de qualquer assert de estado: se o ato já foi gravado,
    // a resposta depende do recibo, não de a versão anterior ainda estar reabrível. (O Postgres faz a mesma
    // leitura, só que sob a trava FOR UPDATE; aqui é o caminho em memória das rotas não-db.)
    const reopenFingerprint = data.clientActionId
      ? checklistReopenFingerprint({ reason: data.reason, sourceRunId: previous.id })
      : undefined;

    if (data.clientActionId && reopenFingerprint) {
      const receipt = this.reopenActions.get(
        checklistReopenActionKey(data.tenantId, data.actorUserId, data.clientActionId),
      );

      if (receipt) {
        // Mesma chave, pedido diferente: recusa SEM mutação (A-04). O recibo é só-inserção.
        if (receipt.fingerprint !== reopenFingerprint) {
          throw checklistReopenActionConflictError();
        }

        const replayed = this.runs.get(receipt.successorRunId);

        if (replayed) {
          return {
            run: replayed,
            previous,
            copiedAnswers: [...this.answers.values()].filter(
              (answer) => answer.tenantId === data.tenantId && answer.runId === replayed.id,
            ).length,
            copiedMarkers: [...this.markers.values()].filter(
              (marker) => marker.tenantId === data.tenantId && marker.runId === replayed.id,
            ).length,
            replayed: true,
          };
        }
      }
    }

    assertChecklistRunReopenable(previous);

    // Junta PR-03 (MÉDIA): paridade com o repositório Prisma — modelo arquivado não aceita novo
    // preenchimento nem por reabertura (a versão nasceria em limbo: o app de campo só lista publicados).
    const template = this.templates.get(previous.templateId);

    if (!template || template.tenantId !== data.tenantId || template.status === "archived") {
      throw checklistRunTemplateArchivedError();
    }

    const alreadyReopened = [...this.runs.values()].some(
      (run) => run.tenantId === data.tenantId && run.reopenedFromRunId === previous.id,
    );

    if (alreadyReopened) {
      throw checklistRunAlreadyReopenedError();
    }

    const now = new Date();
    const run: ChecklistRun = {
      id: randomUUID(),
      tenantId: data.tenantId,
      templateId: previous.templateId,
      templateVersion: template.version,
      relatedEntityType: previous.relatedEntityType,
      relatedEntityId: previous.relatedEntityId,
      reopenedFromRunId: previous.id,
      reopenReason: data.reason,
      // B-SAN3-14 (R-A3) — a versão reaberta é a MESMA vistoria (coleta ou entrega): herda a fase da anterior.
      // Sem isso, a entrega reaberta voltava sem fase e o app a leria como coleta.
      role: previous.role,
      executionTemplateType: previous.executionTemplateType,
      collectionOdometerKm: previous.collectionOdometerKm,
      collectionFuelLevel: previous.collectionFuelLevel,
      status: "in_progress",
      startedBy: data.actorUserId,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    this.runs.set(run.id, run);

    const copiedAnswers = [...this.answers.values()].filter(
      (answer) => answer.tenantId === data.tenantId && answer.runId === previous.id,
    );

    for (const answer of copiedAnswers) {
      const record: ChecklistRunAnswer = {
        ...answer,
        id: randomUUID(),
        runId: run.id,
        createdAt: now,
        updatedAt: now,
      };
      this.answers.set(record.id, record);
    }

    const copiedMarkers = [...this.markers.values()].filter(
      (marker) => marker.tenantId === data.tenantId && marker.runId === previous.id,
    );

    for (const marker of copiedMarkers) {
      const record: ChecklistMarker = {
        ...marker,
        id: randomUUID(),
        runId: run.id,
        createdBy: data.actorUserId,
        createdAt: now,
      };
      this.markers.set(record.id, record);
    }

    // B-LEG-M02-10a — o recibo commita JUNTO com a sucessora (A-04): sem ele, um timeout seguido de reenvio
    // não tem como devolver a versão já gravada e cai no 409 de dupla reabertura, que é OUTRA recusa.
    if (data.clientActionId && reopenFingerprint) {
      this.reopenActions.set(checklistReopenActionKey(data.tenantId, data.actorUserId, data.clientActionId), {
        id: randomUUID(),
        tenantId: data.tenantId,
        actorId: data.actorUserId,
        clientActionId: data.clientActionId,
        sourceRunId: previous.id,
        successorRunId: run.id,
        fingerprint: reopenFingerprint,
        createdAt: now,
      });
    }

    return {
      run,
      previous,
      copiedAnswers: copiedAnswers.length,
      copiedMarkers: copiedMarkers.length,
      replayed: false,
    };
  }

  async hasActiveRunsForTemplate(tenantId: string, templateId: string): Promise<boolean> {
    return (await this.countActiveRunsForTemplate(tenantId, templateId)) > 0;
  }

  async countActiveRunsForTemplate(tenantId: string, templateId: string): Promise<number> {
    return [...this.runs.values()].filter(
      (run) =>
        run.tenantId === tenantId &&
        run.templateId === templateId &&
        (CHECKLIST_RUN_ACTIVE_STATUSES as readonly string[]).includes(run.status),
    ).length;
  }

  async createAttachment(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAttachmentInput,
    purpose?: "acknowledgement_signature",
  ): Promise<ChecklistAttachment | null> {
    const run = this.runs.get(runId);

    if (!run || run.tenantId !== tenantId || !this.componentBelongsToRun(tenantId, run, data.componentId)) {
      return null;
    }

    if (purpose === "acknowledgement_signature") {
      if (run.status !== "pending_acknowledgement") {
        throw new ChecklistError(409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required", "Checklist run is not pending acknowledgement.");
      }
    } else {
      assertChecklistRunFieldWritable(run);
    }

    if (purpose === "acknowledgement_signature") {
      const duplicate = [...this.attachments.values()].find((attachment) => attachment.tenantId === tenantId &&
        attachment.runId === runId && attachment.createdBy === actorUserId && attachment.metadata.purpose === purpose &&
        attachment.metadata.clientActionId === data.metadata.clientActionId);
      if (duplicate) {
        if (duplicate.metadata.checksumSha256 !== data.metadata.checksumSha256) {
          throw new ChecklistError(409, "CHECKLIST_SIGNATURE_CONFLICT", "signature_payload_mismatch", "Esta assinatura já foi registrada com outro conteúdo.");
        }
        return duplicate;
      }
    }

    const attachment: ChecklistAttachment = {
      id: randomUUID(),
      tenantId,
      runId,
      componentId: data.componentId,
      fileUrl: data.fileUrl,
      fileName: data.fileName,
      mimeType: data.mimeType,
      sizeBytes: data.sizeBytes,
      metadata: data.metadata,
      createdBy: actorUserId,
      createdAt: new Date(),
    };

    this.attachments.set(attachment.id, attachment);

    await appendCloudUsageInMemory(buildAttachmentUploadUsageEvents(attachment));

    return attachment;
  }

  async recordAttachmentDownload(tenantId: string, attachment: ChecklistAttachment, grantId: string): Promise<void> {
    if (attachment.tenantId !== tenantId) return;
    await appendCloudUsageInMemory(
      buildAttachmentDownloadUsageEvents({
        id: attachment.id,
        tenantId,
        runId: attachment.runId,
        sizeBytes: attachment.sizeBytes,
        createdAt: new Date(),
        grantId,
      }),
    );
  }

  async createMarker(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistMarkerInput,
  ): Promise<ChecklistMarker | null> {
    const run = this.runs.get(runId);

    if (!run || run.tenantId !== tenantId || !this.componentBelongsToRun(tenantId, run, data.componentId)) {
      return null;
    }

    assertChecklistRunFieldWritable(run);

    const marker: ChecklistMarker = {
      id: randomUUID(),
      tenantId,
      runId,
      componentId: data.componentId,
      x: data.x,
      y: data.y,
      markerType: data.markerType,
      description: data.description,
      metadata: data.metadata,
      createdBy: actorUserId,
      createdAt: new Date(),
    };

    this.markers.set(marker.id, marker);

    return marker;
  }

  async createAcknowledgement(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAcknowledgementInput,
  ): Promise<ChecklistAcknowledgement | null> {
    const run = this.runs.get(runId);

    if (!run || run.tenantId !== tenantId) {
      return null;
    }

    // A ciência só existe sobre uma run em `pending_acknowledgement` (não-terminal); numa run já fechada ela
    // seria escrita nova sobre prova assinada.
    assertChecklistRunMutable(run);

    const acknowledgement: ChecklistAcknowledgement = {
      id: randomUUID(),
      tenantId,
      runId,
      acknowledgedBy: actorUserId,
      message: data.message,
      observation: data.observation,
      acknowledgedAt: new Date(),
      metadata: data.metadata,
    };

    this.acknowledgements.set(acknowledgement.id, acknowledgement);

    return acknowledgement;
  }

  async createAuditEvent(event: ChecklistAuditEvent): Promise<void> {
    this.auditEvents.push(event);
  }

  reset(): void {
    this.applicability.reset();
    this.templates.clear();
    this.runs.clear();
    this.templateSnapshots.clear();
    this.answers.clear();
    this.attachments.clear();
    this.markers.clear();
    this.acknowledgements.clear();
    this.reopenActions.clear();
    this.auditEvents.length = 0;
  }

  private upsertAnswers(
    tenantId: string,
    runId: string,
    answers: readonly UpsertChecklistAnswerInput[],
    now: Date,
  ): void {
    const run = this.runs.get(runId);

    if (!run) {
      return;
    }

    for (const answer of answers) {
      if (!this.componentBelongsToRun(tenantId, run, answer.componentId)) {
        continue;
      }

      const existing = [...this.answers.values()].find(
        (item) =>
          item.tenantId === tenantId &&
          item.runId === runId &&
          item.componentId === answer.componentId,
      );
      const record: ChecklistRunAnswer = {
        id: existing?.id ?? randomUUID(),
        tenantId,
        runId,
        componentId: answer.componentId,
        value: answer.value,
        metadata: answer.metadata,
        createdAt: existing?.createdAt ?? now,
        updatedAt: nextChecklistAnswerVersion(existing, now),
      };

      this.answers.set(record.id, record);
    }
  }

  private componentBelongsToRun(tenantId: string, run: ChecklistRun, componentId: string): boolean {
    const template = this.templates.get(run.templateId);

    return (
      template?.tenantId === tenantId &&
      template.components.some((component) => component.id === componentId)
    );
  }

  private buildRunDetails(run: ChecklistRun): RepositoryRunDetails {
    return {
      run,
      answers: [...this.answers.values()].filter(
        (answer) => answer.tenantId === run.tenantId && answer.runId === run.id,
      ),
      attachments: [...this.attachments.values()].filter(
        (attachment) => attachment.tenantId === run.tenantId && attachment.runId === run.id,
      ),
      markers: [...this.markers.values()].filter(
        (marker) => marker.tenantId === run.tenantId && marker.runId === run.id,
      ),
      acknowledgements: [...this.acknowledgements.values()].filter(
        (acknowledgement) =>
          acknowledgement.tenantId === run.tenantId && acknowledgement.runId === run.id,
      ),
    };
  }
}

function assertExpectedUpdatedAt(template: ChecklistTemplate, expectedUpdatedAt?: Date): void {
  if (expectedUpdatedAt && template.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    throw new ChecklistTemplateStaleError();
  }
}

function assertStatusUsesDedicatedEndpoint(status?: ChecklistStatus): void {
  if (status === "published") {
    throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_PUBLISH", "status_requires_publish_endpoint", "Publique o modelo pela ação Publicar.");
  }
  if (status === "archived") {
    throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_DELETE", "status_requires_delete_endpoint", "Arquive o modelo pela ação Excluir.");
  }
}

function nextTimestamp(previous: Date): Date {
  return new Date(Math.max(Date.now(), previous.getTime() + 1));
}

function createComponent(
  tenantId: string,
  templateId: string,
  input: ChecklistComponentInput,
  index: number,
  now: Date,
): ChecklistTemplateComponent {
  return {
    id: randomUUID(),
    tenantId,
    templateId,
    componentKey: input.componentKey ?? `${input.type}_${index + 1}`,
    type: input.type,
    label: input.label,
    required: input.required,
    orderIndex: input.orderIndex ?? index,
    config: input.config,
    validationRules: input.validationRules,
    visibilityRules: input.visibilityRules,
    createdAt: now,
    updatedAt: now,
  };
}

function buildSchema(
  schema: Record<string, unknown>,
  components: readonly ChecklistTemplateComponent[],
): Record<string, unknown> {
  return {
    ...schema,
    components: components
      .slice()
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((component) => ({
        id: component.id,
        componentKey: component.componentKey,
        type: component.type,
        label: component.label,
        required: component.required,
        orderIndex: component.orderIndex,
        config: component.config,
        validationRules: component.validationRules,
        visibilityRules: component.visibilityRules,
      })),
  };
}

export type DeclaredApplicabilityRule = Pick<
  CreateChecklistApplicabilityRuleInput,
  "role" | "vehicleInspectionType" | "yardId" | "serviceType" | "serviceCatalogId" | "customerId"
>;

/**
 * As regras declaradas que ainda precisam nascer. A que o próprio modelo já tem é dispensada (republicar não
 * conflita consigo mesmo); a de outro modelo é conflito. Sem nenhuma regra viva ao fim, a publicação é recusada.
 */
export function missingApplicabilityRules(
  active: readonly ChecklistApplicabilityRule[],
  tenantId: string,
  templateId: string,
  declared: readonly DeclaredApplicabilityRule[],
): readonly DeclaredApplicabilityRule[] {
  const owners = new Map(active.map((rule) => [applicabilityBucketKey(rule), rule.templateId]));
  const missing: DeclaredApplicabilityRule[] = [];
  for (const rule of declared) {
    const key = applicabilityBucketKey({ ...rule, tenantId });
    const owner = owners.get(key);
    if (owner === templateId) continue;
    if (owner !== undefined) throw checklistApplicabilityBucketConflictError();
    owners.set(key, templateId);
    missing.push(rule);
  }
  if (missing.length === 0 && !active.some((rule) => rule.templateId === templateId)) {
    throw checklistApplicabilityIncompleteError();
  }
  return missing;
}
