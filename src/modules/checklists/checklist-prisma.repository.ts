import type { Prisma as PrismaTypes, PrismaClient } from "@prisma/client";
import { createLogger } from "../../infra/logging/logger.js";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { PrismaChecklistApplicabilityRepository } from "./applicability/checklist-applicability-prisma.repository.js";
import {
  checklistApplicabilityIncompleteError,
  checklistApplicabilityTemplateNotPublishedError,
  type ChecklistApplicabilityRule,
  type CreateChecklistApplicabilityRuleInput,
  type UpdateChecklistApplicabilityRuleInput,
} from "./applicability/checklist-applicability.types.js";
import { missingApplicabilityRules, nextChecklistAnswerVersion, prepareChecklistRunUpdate, type DeclaredApplicabilityRule, type WorkOrderRunPhase } from "./checklist.repository.js";
import {
  appendCloudUsageInTx,
  appendChecklistRunUsageInTx,
  buildAttachmentDownloadUsageEvents,
  buildAttachmentUploadUsageEvents,
  buildChecklistRunUsageEvents,
} from "../cloud-usage/cloud-usage.capture.js";
import { EnterpriseAuditLogService } from "../core-saas/audit/audit-log.service.js";
import type { AuditLogWriter } from "../core-saas/audit/audit-log.service.js";
import type { ChecklistAuditEvent } from "./checklist.audit.js";
import { CHECKLIST_AUDIT_ACTIONS } from "./checklist.audit.js";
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
import { ChecklistError } from "./checklist.types.js";
import type {
  ChecklistAcknowledgement,
  ChecklistAttachment,
  ChecklistComponentType,
  ChecklistMarker,
  ChecklistRun,
  ChecklistRunAnswer,
  ChecklistRunRole,
  ChecklistRunStatus,
  ChecklistStatus,
  ChecklistTemplate,
  ChecklistTemplateComponent,
  ChecklistType,
  JsonRecord,
} from "./checklist.types.js";
import type {
  ChecklistRepository,
  CurrentYardExitRunInput,
  TemplateMutationResult,
  CompleteRunBilling,
  CreateRunData,
  CreateRunResult,
  RecordCollectionJustificationData,
  RecordCollectionJustificationResult,
  CreateTemplateData,
  ReopenRunData,
  ReopenRunResult,
  RepositoryRunDetails,
  UpdateRunData,
  UpdateTemplateData,
} from "./checklist.repository.js";
import {
  assertCollectionStartReplay,
  collectionActionConflictError,
  collectionReceiptKey,
  type CollectionReceiptIdentity,
  checklistReopenActionConflictError,
  checklistReopenFingerprint,
  ChecklistTemplateInUseError,
  ChecklistTemplateStaleError,
  YARD_CHECKLIST_ROLES,
  type YardChecklistExecution,
} from "./checklist.repository.js";
import { classifyTemplateChange } from "./checklist.template-change.js";
import type {
  CreateChecklistAcknowledgementInput,
  CreateChecklistAttachmentInput,
  CreateChecklistMarkerInput,
} from "./checklist.validator.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";

// Logger do projeto (mesmo padrão de charging/impound). `console.error` ignorava LOG_LEVEL — no CI, que roda
// com LOG_LEVEL=silent, o erro cru do Prisma ia para o stdout do job assim mesmo.
const logger = createLogger();

type StoredCollectionReceipt = {
  readonly fingerprint: string;
  readonly run: Pick<ChecklistRun, "id" | "collectionOdometerKm" | "collectionFuelLevel"> & {
    readonly collectionOdometerActionId: string | null;
    readonly collectionFuelActionId: string | null;
    readonly collectionOdometerState: ChecklistRun["collectionOdometerState"] | null;
    readonly collectionFuelState: ChecklistRun["collectionFuelState"] | null;
    readonly updatedAt: string;
  };
  readonly answers: readonly (Omit<ChecklistRunAnswer, "createdAt" | "updatedAt"> & {
    readonly createdAt: string;
    readonly updatedAt: string;
  })[];
};

/** O estado que a ação de coleta gravou, lido do recibo; `null` quando o recibo é de outra vistoria ou de outro conteúdo. */
function replayCollectionReceipt(resultRef: string | null | undefined, fingerprint: string, existing: RepositoryRunDetails): RepositoryRunDetails | null {
  if (!resultRef) return null;
  const snapshot = JSON.parse(resultRef) as StoredCollectionReceipt;
  if (snapshot.run?.id !== existing.run.id || snapshot.fingerprint !== fingerprint) return null;
  return {
    ...existing,
    run: {
      ...existing.run,
      ...snapshot.run,
      collectionOdometerActionId: snapshot.run.collectionOdometerActionId ?? undefined,
      collectionFuelActionId: snapshot.run.collectionFuelActionId ?? undefined,
      collectionOdometerState: snapshot.run.collectionOdometerState ?? undefined,
      collectionFuelState: snapshot.run.collectionFuelState ?? undefined,
      updatedAt: new Date(snapshot.run.updatedAt),
    },
    answers: snapshot.answers.map((answer) => ({
      ...answer,
      createdAt: new Date(answer.createdAt),
      updatedAt: new Date(answer.updatedAt),
    })),
    replayed: true,
  };
}

type PrismaModelDelegate = {
  count(args?: unknown): Promise<number>;
  findMany(args?: unknown): Promise<unknown[]>;
  findFirst(args: unknown): Promise<unknown | null>;
  create(args: unknown): Promise<unknown>;
  update(args: unknown): Promise<unknown>;
  updateMany(args: unknown): Promise<{ count: number }>;
  deleteMany(args: unknown): Promise<unknown>;
  createMany(args: unknown): Promise<unknown>;
  upsert?(args: unknown): Promise<unknown>;
};

type PrismaChecklistClient = {
  checklistTemplate: PrismaModelDelegate;
  checklistTemplateComponent: PrismaModelDelegate;
  checklistRun: PrismaModelDelegate;
  checklistRunAnswer: PrismaModelDelegate;
  checklistAttachment: PrismaModelDelegate;
  checklistMarker: PrismaModelDelegate;
  checklistAcknowledgement: PrismaModelDelegate;
  auditLog: PrismaModelDelegate;
  // B-LEG-M02-15c (T-15c-R3) — o mapa do importador de vistorias antigas (`legacy_inspection_maps`), lido
  // por `isLegacyHistoricalRun`: é a prova de que a run nasceu do sistema antigo e não pode ser reaberta.
  legacyInspectionMap: PrismaModelDelegate;
  // P0a — INSERT ... ON CONFLICT DO NOTHING RETURNING para a criação idempotente-durável de run (createRun com
  // client_run_key). O tagged-template do Prisma; tipado frouxo (o repo já recebe o `tx` por cast opaco).
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  // B-O6R-06 (Omega6R-DIN-005) — INSERT ... ON CONFLICT (tenant_id, idempotency_key) DO NOTHING da
  // unidade FATURAVEL, na MESMA transacao da run (`cloud-usage.capture.ts`). Mesma tipagem frouxa do
  // `$queryRaw` acima: o repositorio ja recebe o `tx` por cast opaco.
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
};

export class PrismaChecklistRepository implements ChecklistRepository {
  constructor(private readonly client: PrismaChecklistClient) {}

  async listTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    const records = await this.client.checklistTemplate.findMany({
      where: {
        tenant_id: tenantId,
        status: {
          not: "archived",
        },
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
      orderBy: {
        created_at: "desc",
      },
    });

    return records.map(mapTemplateRecord);
  }

  async listPublishedTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    const records = await this.client.checklistTemplate.findMany({
      where: {
        tenant_id: tenantId,
        status: "published",
        deleted_at: null,
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
      orderBy: {
        name: "asc",
      },
    });

    return records.map(mapTemplateRecord);
  }

  async createTemplate(data: CreateTemplateData): Promise<ChecklistTemplate> {
    // O lock dura até o fim da transação RLS e serializa a leitura e inserção deste nome.
    await acquireNamedLockExclusive(this.client, `checklist_template_name:${JSON.stringify([data.tenantId, data.name])}`);
    const existing = await this.client.checklistTemplate.findFirst({
      where: { tenant_id: data.tenantId, name: data.name, deleted_at: null, status: { notIn: ["inactive", "archived"] } },
      select: { id: true },
    });
    if (existing) {
      throw new ChecklistError(409, "CHECKLIST_TEMPLATE_NAME_EXISTS", "template_name_exists", "Já existe um modelo ativo com este nome.");
    }
    const record = await this.client.checklistTemplate.create({
      data: {
        tenant_id: data.tenantId,
        name: data.name,
        description: data.description ?? null,
        type: data.type,
        status: "draft",
        version: 1,
        schema: data.schema,
        created_by: data.actorUserId,
        updated_by: data.actorUserId,
        components: {
          // P-CHK-TEMPLATE-PRISMA-V7 — NÃO passar `tenant_id` aqui: é relation-scalar COMPARTILHADO entre a relação
          // `template` (FK composta [tenant_id, template_id], setada pelo nested-create do pai) e a relação `tenant`.
          // O Prisma v7 rejeita o argumento explícito ("Unknown argument tenant_id") e o infere do template pai.
          create: data.components.map((component, index) => ({
            component_key: component.componentKey ?? `${component.type}_${index + 1}`,
            type: component.type,
            label: component.label,
            required: component.required,
            order_index: component.orderIndex ?? index,
            config: component.config,
            validation_rules: component.validationRules,
            visibility_rules: component.visibilityRules,
          })),
        },
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
    });

    return mapTemplateRecord(record);
  }

  async getTemplate(tenantId: string, checklistId: string): Promise<ChecklistTemplate | null> {
    const record = await this.client.checklistTemplate.findFirst({
      where: {
        id: checklistId,
        tenant_id: tenantId,
        status: {
          not: "archived",
        },
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
    });

    return record ? mapTemplateRecord(record) : null;
  }

  async getTemplateForRun(tenantId: string, checklistId: string, execution?: YardChecklistExecution): Promise<ChecklistTemplate | null> {
    if (execution) {
      const run = await this.client.checklistRun.findFirst({
        where: { tenant_id: tenantId, id: execution.id, template_id: checklistId, template_version: execution.templateVersion },
        select: { template_snapshot: true, template: { include: { components: { orderBy: { order_index: "asc" } } } } },
      }) as { template_snapshot: PrismaTypes.JsonValue | null; template: { version: number } } | null;
      if (!run) return null;
      if (run.template_snapshot !== null) return restoreYardTemplate(run.template_snapshot);
      // A leitura relacionada pode ter sido emitida em outro SELECT. Se a edição
      // terminou nesse intervalo, o retrato gravado por ela prevalece.
      const latest = await this.client.checklistRun.findFirst({
        where: { tenant_id: tenantId, id: execution.id },
        select: { template_snapshot: true },
      }) as { template_snapshot: PrismaTypes.JsonValue | null } | null;
      if (latest?.template_snapshot != null) return restoreYardTemplate(latest.template_snapshot);
      return run.template.version === execution.templateVersion ? mapTemplateRecord(run.template) : null;
    }
    const record = await this.client.checklistTemplate.findFirst({
      where: { tenant_id: tenantId, id: checklistId },
      include: { components: { orderBy: { order_index: "asc" } } },
    });
    return record ? mapTemplateRecord(record) : null;
  }

  private async preserveYardTemplates(template: ChecklistTemplate): Promise<void> {
    // O retrato já estava em uso. Guardá-lo agora não muda o relógio da execução concluída.
    await this.client.$executeRaw`
      UPDATE checklist_runs
      SET template_snapshot = ${JSON.stringify(template)}::jsonb
      WHERE tenant_id = ${template.tenantId}::uuid
        AND template_id = ${template.id}::uuid
        AND template_version = ${template.version}
        AND role IN (${YARD_CHECKLIST_ROLES[0]}, ${YARD_CHECKLIST_ROLES[1]})
        AND template_snapshot IS NULL
    `;
  }

  async getTemplateDetail(tenantId: string, checklistId: string) {
    const template = await this.getTemplate(tenantId, checklistId);
    return template ? { template, activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId) } : null;
  }

  async updateTemplate(data: UpdateTemplateData): Promise<TemplateMutationResult | null> {
    const locked = await this.lockTemplateForMutation(data.tenantId, data.checklistId, data.expectedUpdatedAt);
    if (!locked) return null;
    if (!locked.token_ok) throw new ChecklistTemplateStaleError();

    const existing = await this.getTemplate(data.tenantId, data.checklistId);

    if (!existing) {
      return null;
    }

    if (data.status === "published") {
      throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_PUBLISH", "status_requires_publish_endpoint", "Publique o modelo pela ação Publicar.");
    }
    if (data.status === "archived") {
      throw new ChecklistError(409, "CHECKLIST_STATUS_REQUIRES_DELETE", "status_requires_delete_endpoint", "Arquive o modelo pela ação Excluir.");
    }

    const activeRuns = await this.countActiveRunsForTemplate(data.tenantId, data.checklistId);
    const changeKind = classifyTemplateChange(existing, data);
    if ((changeKind === "field" || data.status === "draft") && activeRuns > 0) {
      throw new ChecklistTemplateInUseError(activeRuns);
    }

    if (changeKind !== "none" || data.status !== undefined) await this.preserveYardTemplates(existing);

    // CHECKLIST P1 PR-02c (ALTA da junta) — PRESERVA a identidade dos componentes.
    //
    // O caminho anterior era `deleteMany` + `create` de TODOS os componentes: cada Salvar
    // rotacionava os UUIDs, mesmo quando nada de estrutura mudava. Provado contra o Postgres:
    // salvar só o NOME do modelo já trocava `id` dos dois componentes (componentKey sobrevivia).
    //
    // Por que isso perdia trabalho de campo: `checklist_run_answers.component_id` referencia o
    // componente com `onDelete: Restrict`. Um técnico offline que respondeu com o id ANTIGO tem a
    // resposta recusada para sempre quando sincroniza (o componente não existe mais); e um modelo
    // que já tem resposta nem consegue ser salvo — o `deleteMany` estoura P2003 cru.
    //
    // Agora a reconciliação é por `component_key` (a chave ESTÁVEL, que já sobrevivia):
    //   · chave que continua → UPDATE no lugar (o `id` permanece, respostas seguem válidas);
    //   · chave nova → CREATE;
    //   · chave removida → DELETE (e aqui o Restrict é CORRETO: apagar um componente respondido
    //     deve falhar; o serviço traduz para 409 em vez de vazar o erro cru do Postgres).
    if (data.components) {
      const desired = data.components.map((component, index) => ({
        componentKey: component.componentKey ?? `${component.type}_${index + 1}`,
        type: component.type,
        label: component.label,
        required: component.required,
        orderIndex: component.orderIndex ?? index,
        config: component.config,
        validationRules: component.validationRules,
        visibilityRules: component.visibilityRules,
      }));

      const desiredKeys = new Set(desired.map((component) => component.componentKey));
      const currentKeys = new Set(existing.components.map((component) => component.componentKey));

      const removedKeys = [...currentKeys].filter((key) => !desiredKeys.has(key));
      if (removedKeys.length > 0) {
        await this.client.checklistTemplateComponent.deleteMany({
          where: {
            tenant_id: data.tenantId,
            template_id: data.checklistId,
            component_key: { in: removedKeys },
          },
        });
      }

      for (const component of desired) {
        if (currentKeys.has(component.componentKey)) {
          await this.client.checklistTemplateComponent.updateMany({
            where: {
              tenant_id: data.tenantId,
              template_id: data.checklistId,
              component_key: component.componentKey,
            },
            data: {
              type: component.type,
              label: component.label,
              required: component.required,
              order_index: component.orderIndex,
              config: component.config,
              validation_rules: component.validationRules,
              visibility_rules: component.visibilityRules,
            },
          });
        }
      }
    }

    const componentsToCreate = data.components
      ? data.components
          .map((component, index) => ({
            component_key: component.componentKey ?? `${component.type}_${index + 1}`,
            type: component.type,
            label: component.label,
            required: component.required,
            order_index: component.orderIndex ?? index,
            config: component.config,
            validation_rules: component.validationRules,
            visibility_rules: component.visibilityRules,
          }))
          .filter((component) => !existing.components.some((current) => current.componentKey === component.component_key))
      : [];

    const record = await this.client.checklistTemplate.update({
      where: {
        tenant_id_id: {
          tenant_id: data.tenantId,
          id: data.checklistId,
        },
      },
      data: {
        ...(data.name ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        // CHECKLIST P1 PR-02c (P-CHK-PATCH-SEM-TYPE) — a coluna `type` ja existia em
        // `checklist_templates` (nao ha migration aqui); faltava so grava-la no update.
        ...(data.type ? { type: data.type } : {}),
        ...(data.status ? { status: data.status } : {}),
        ...(data.schema ? { schema: data.schema } : {}),
        ...(existing.status === "published" && changeKind === "field" ? { version: existing.version + 1 } : {}),
        updated_by: data.actorUserId,
        ...(componentsToCreate.length > 0
          ? {
              components: {
                // P-CHK-TEMPLATE-PRISMA-V7 — `tenant_id` é inferido do template pai (relation-scalar
                // compartilhado template/tenant); passá-lo explícito quebra no runtime do Prisma v7.
                create: componentsToCreate,
              },
            }
          : {}),
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
    });

    const template = mapTemplateRecord(record);
    return { ...template, template, previous: existing, activeRuns };
  }

  async archiveTemplate(tenantId: string, checklistId: string, actorUserId: string, expectedUpdatedAt?: Date): Promise<TemplateMutationResult | null> {
    const locked = await this.lockTemplateForMutation(tenantId, checklistId, expectedUpdatedAt);
    if (!locked) return null;
    if (!locked.token_ok) throw new ChecklistTemplateStaleError();
    const existing = await this.getTemplate(tenantId, checklistId);

    if (!existing) {
      return null;
    }

    await this.preserveYardTemplates(existing);
    const record = await this.client.checklistTemplate.update({
      where: {
        tenant_id_id: {
          tenant_id: tenantId,
          id: checklistId,
        },
      },
      data: {
        status: "archived",
        deleted_at: new Date(),
        updated_by: actorUserId,
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
    });

    const template = mapTemplateRecord(record);
    return {
      ...template,
      template,
      previous: existing,
      activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId),
    };
  }

  async publishTemplate(
    tenantId: string,
    checklistId: string,
    actorUserId: string,
    expectedUpdatedAt?: Date,
    applicability: readonly DeclaredApplicabilityRule[] = [],
  ): Promise<TemplateMutationResult | null> {
    const locked = await this.lockTemplateForMutation(tenantId, checklistId, expectedUpdatedAt);
    if (!locked) return null;
    if (!locked.token_ok) throw new ChecklistTemplateStaleError();
    const existing = await this.getTemplate(tenantId, checklistId);

    if (!existing) {
      return null;
    }

    if (existing.components.length === 0) {
      throw new ChecklistError(422, "CHECKLIST_INVALID", "components_required", "Published checklist requires at least one component.");
    }

    // Mesma transação do modelo: regra recusada ou publicação falha desfazem as duas.
    const rules = this.applicabilityRules();
    const missing = missingApplicabilityRules(await rules.listActive(tenantId), tenantId, checklistId, applicability);
    for (const rule of missing) {
      await rules.create({ ...rule, tenantId, templateId: checklistId, createdBy: actorUserId });
    }

    await this.preserveYardTemplates(existing);
    const record = await this.client.checklistTemplate.update({
      where: {
        tenant_id_id: {
          tenant_id: tenantId,
          id: checklistId,
        },
      },
      data: {
        status: "published",
        version: existing.status === "published" ? existing.version : existing.version + 1,
        schema: {
          ...existing.schema,
          components: existing.components.map((component) => ({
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
        },
        published_at: new Date(),
        updated_by: actorUserId,
      },
      include: {
        components: {
          orderBy: {
            order_index: "asc",
          },
        },
      },
    });

    const template = mapTemplateRecord(record);
    return {
      ...template,
      template,
      previous: existing,
      activeRuns: await this.countActiveRunsForTemplate(tenantId, checklistId),
    };
  }

  private applicabilityRules(): PrismaChecklistApplicabilityRepository {
    return new PrismaChecklistApplicabilityRepository(this.client as unknown as PrismaTypes.TransactionClient);
  }

  listApplicabilityRules(tenantId: string): Promise<readonly ChecklistApplicabilityRule[]> {
    return this.applicabilityRules().list({ tenantId });
  }

  async createApplicabilityRule(input: CreateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule> {
    // A trava do modelo serializa a criação com a edição de status e com a desativação da última regra.
    if (!(await this.lockTemplateForMutation(input.tenantId, input.templateId))) {
      throw new ChecklistError(404, "CHECKLIST_NOT_FOUND", "checklist_not_found", "Checklist not found.");
    }
    const template = await this.getTemplate(input.tenantId, input.templateId);
    if (template?.status !== "published") throw checklistApplicabilityTemplateNotPublishedError();
    return this.applicabilityRules().create(input);
  }

  async updateApplicabilityRule(
    input: UpdateChecklistApplicabilityRuleInput,
  ): Promise<ChecklistApplicabilityRule | undefined> {
    const rules = this.applicabilityRules();
    const current = await rules.findById(input.tenantId, input.ruleId);
    if (!current || current.deletedAt) return undefined;
    await this.lockTemplateForMutation(input.tenantId, current.templateId);
    const published = (await this.getTemplate(input.tenantId, current.templateId))?.status === "published";
    if (input.isActive === true && !published) throw checklistApplicabilityTemplateNotPublishedError();
    if (input.isActive === false && published) {
      const others = (await rules.listActive(input.tenantId)).filter(
        (rule) => rule.templateId === current.templateId && rule.id !== current.id,
      );
      if (others.length === 0) throw checklistApplicabilityIncompleteError();
    }
    return rules.update(input);
  }

  async listTemplatesByType(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return this.listPublishedTemplates(tenantId);
  }

  // B-LEG-M02-03a — o efeito atômico (`afterRunInserted`) corre AQUI, dentro da transação interativa que o
  // `RlsPrismaChecklistRepository.withTenant` abriu: `this.client` já é o `tx`, então a alça que viaja no token
  // é exatamente ela. Se o efeito falhar, o `$transaction` desfaz a run, a medição de uso e o que o efeito
  // tiver escrito — nada persiste (A-03 do plano; T-06 mede pela rota com falha injetada).
  async createRun(data: CreateRunData, template: ChecklistTemplate): Promise<CreateRunResult> {
    const result = await this.insertRunRecord(data, template);
    if (!result.created) assertCollectionStartReplay(data, result.run);
    // d15colsrv (F2) — a auditoria da justificativa entra NA MESMA transação do INSERT (atomicidade). Só no
    // ramo que REALMENTE inseriu (created:true): o replay idempotente do create não re-audita.
    if (result.created && data.collectionJustification) {
      await this.recordCollectionJustificationAudit(data, result.run);
    }
    await data.afterRunInserted?.(result.run, result.created, { checklistTransaction: this.client });
    return result;
  }

  private async insertRunRecord(data: CreateRunData, template: ChecklistTemplate): Promise<CreateRunResult> {
    const lockedTemplate = await this.lockTemplateForRun(data.tenantId, template.id);
    if (!lockedTemplate || lockedTemplate.status !== "published") {
      throw new ChecklistError(409, "CHECKLIST_NOT_PUBLISHED", "checklist_not_published", "Checklist must be published before execution.");
    }
    data.authorizeCreation?.(lockedTemplate.type);
    const currentTemplate = { ...template, version: lockedTemplate.version, type: lockedTemplate.type };
    // P0a — idempotência durável do replay de `checklist.run_create`. Com client_run_key, pré-checa (atalho
    // feliz) e insere via ON CONFLICT DO NOTHING (não pelo `create`, que abortaria a tx no P2002) — ver
    // `createRunWithClientKey`. Sem chave (web/despacho manual), o `create` normal roda: NULLs distintos no
    // unique [tenant_id, client_run_key] → nunca colidem entre si, sempre `created:true`.
    if (data.clientRunKey) {
      const existing = await this.getRunByClientKey(data.tenantId, data.clientRunKey);

      if (existing) {
        return { run: existing, created: false };
      }

      return this.createRunWithClientKey(data, currentTemplate, data.clientRunKey);
    }

    const record = await this.client.checklistRun.create({
      data: {
        tenant_id: data.tenantId,
        template_id: currentTemplate.id,
        template_version: currentTemplate.version,
        execution_template_type: currentTemplate.type,
        // d15colsrv (F2) — justificativa entra NO INSERT (uma por versão), com autor/hora do servidor.
        collection_justification: data.collectionJustification ?? null,
        collection_justified_by: data.collectionJustification ? data.actorUserId : null,
        collection_justified_at: data.collectionJustification ? new Date() : null,
        related_entity_type: data.relatedEntityType ?? null,
        related_entity_id: data.relatedEntityId ?? null,
        client_run_key: null,
        status: "in_progress",
        started_by: data.actorUserId,
        answers: {
          // P-CHK-TEMPLATE-PRISMA-V7 (bug IRMÃO, achado da junta dba) — MESMO defeito do createTemplate: `tenant_id`
          // é relation-scalar COMPARTILHADO (`run` [tenant_id, run_id] + `component` [tenant_id, component_id] +
          // `tenant`), inferido do run pai. Passá-lo explícito quebra em `POST /checklists/:id/runs` com answers
          // (caminho REST/web) → 500 no runtime do Prisma v7. Mascarado pela suíte em memória.
          create: data.answers.map((answer) => ({
            component_id: answer.componentId,
            value: answer.value,
            metadata: answer.metadata,
          })),
        },
      },
    });

    const run = mapRunRecord(record);

    // B-O6R-06 (Omega6R-DIN-005) — a unidade FATURAVEL nasce AQUI, dentro da MESMA transacao interativa
    // que `withTenantRls` abriu para todo o `createRun`. Ou a run e as duas linhas de
    // `cloud_usage_events` commitam juntas, ou nenhuma existe (F1). Nao ha mais a janela "run confirmada,
    // medicao perdida" que o achado descreve.
    await appendChecklistRunUsageInTx(this.client, buildChecklistRunUsageEvents("created", run));

    return { run, created: true };
  }

  // P0a (conserto MÉDIA da junta) — insere a run com client_run_key SEM nunca abortar a transação sob corrida.
  // `withTenantRls` envolve TODO o createRun numa ÚNICA transação interativa; se usássemos `create`, o perdedor
  // da corrida sofreria unique violation (23505/P2002), a transação entraria em ABORTED, e a re-busca no
  // `catch` falharia com 25P02 ("current transaction is aborted") → createRun LANÇARIA em vez de devolver
  // `created:false` (Prisma não cria savepoint por query em tx interativa). A cura na RAIZ é
  // `INSERT ... ON CONFLICT (tenant_id, client_run_key) DO NOTHING RETURNING`: o DO NOTHING NÃO erra, então a
  // transação continua VÁLIDA — 0 linhas ⇒ conflito ⇒ um SELECT normal (`getRunByClientKey`, tx ainda viva)
  // devolve a run do vencedor com `created:false`; 1 linha ⇒ inserimos com `created:true`. Nunca há 23505/25P02.
  private async createRunWithClientKey(
    data: CreateRunData,
    template: ChecklistTemplate,
    clientRunKey: string,
  ): Promise<CreateRunResult> {
    // Colunas com default no banco (id, status, started_at, created_at, updated_at) são omitidas — o Postgres
    // preenche. NOT NULL sem default (tenant_id, template_id, template_version, started_by) e as opcionais
    // (related_entity_*, client_run_key, role) vão explícitas. `status` fixa 'in_progress' (paridade com o
    // `create`). `role` (CHECKLIST P1 PR-04c) só chega por este caminho: quem cria run à mão pela web/mobile
    // não declara fase, e o parser REST nem lê o campo.
    const inserted = await this.client.$queryRaw<unknown[]>`
      INSERT INTO checklist_runs (
        tenant_id,
        template_id,
        template_version,
        execution_template_type,
        collection_justification,
        collection_justified_by,
        collection_justified_at,
        related_entity_type,
        related_entity_id,
        client_run_key,
        role,
        status,
        started_by
      )
      VALUES (
        ${data.tenantId}::uuid,
        ${template.id}::uuid,
        ${template.version}::int,
        ${template.type},
        ${data.collectionJustification ?? null},
        ${data.collectionJustification ? data.actorUserId : null}::uuid,
        ${data.collectionJustification ? new Date() : null},
        ${data.relatedEntityType ?? null},
        ${data.relatedEntityId ?? null},
        ${clientRunKey},
        ${data.role ?? null},
        'in_progress',
        ${data.actorUserId}::uuid
      )
      ON CONFLICT (tenant_id, client_run_key) DO NOTHING
      RETURNING
        id,
        tenant_id,
        template_id,
        template_version,
        execution_template_type,
        collection_justification,
        collection_justified_by,
        collection_justified_at,
        related_entity_type,
        related_entity_id,
        client_run_key,
        role,
        status,
        started_by,
        completed_by,
        started_at,
        completed_at,
        created_at,
        updated_at
    `;

    if (inserted.length === 0) {
      // Conflito: o vencedor da corrida já inseriu esta client_run_key (MESMO tenant → RLS a enxerga). O
      // DO NOTHING não abortou a tx, então este SELECT roda normalmente e devolve a run existente.
      const existing = await this.getRunByClientKey(data.tenantId, clientRunKey);

      if (existing) {
        return { run: existing, created: false };
      }

      // Estado teoricamente inalcançável (conflito no unique sem linha visível no mesmo tenant). Falha alto e
      // claro em vez de mascarar — nunca deveria ocorrer.
      throw new Error("checklist run insert conflicted but no existing run was found for the client_run_key");
    }

    const run = mapRunRecord(inserted[0]);

    // A run acabou de ser inserida (`created:true`) — persiste as respostas na MESMA transação (atomicidade
    // idêntica ao nested-create). Runs de despacho vêm sem respostas (answers vazio) → nada a inserir.
    if (data.answers.length > 0) {
      await this.client.checklistRunAnswer.createMany({
        data: data.answers.map((answer) => ({
          tenant_id: data.tenantId,
          run_id: run.id,
          component_id: answer.componentId,
          value: answer.value,
          metadata: answer.metadata,
        })),
      });
    }

    // B-O6R-06 — SO no ramo que REALMENTE inseriu. No ramo de conflito (`created:false`) a metrica ja
    // commitou com a run do vencedor, entao o replay nao tem o que reparar — e o `ON CONFLICT DO
    // NOTHING` da propria captura torna a repeticao inocua de qualquer forma (A15).
    await appendChecklistRunUsageInTx(this.client, buildChecklistRunUsageEvents("created", run));

    return { run, created: true };
  }

  async getRunByClientKey(tenantId: string, clientRunKey: string): Promise<ChecklistRun | null> {
    const record = await this.client.checklistRun.findFirst({
      where: {
        tenant_id: tenantId,
        client_run_key: clientRunKey,
      },
    });

    return record ? mapRunRecord(record) : null;
  }

  // CHECKLIST P1 PR-04c (§8) — carimbo de fase da ADOÇÃO, em UMA sentença atômica.
  //
  // O `WHERE role IS NULL` é a trava, e ela mora no BANCO de propósito: não há leitura-decisão-escrita, então
  // dois despachos concorrentes da mesma ordem não conseguem, entre eles, sobrescrever uma fase já gravada. É
  // também o motivo de não haver dependência de o `role` voltar nas leituras tipadas do Prisma — a decisão de
  // carimbar é do Postgres, não deste processo.
  //
  // `tenant_id` na cláusula (além da RLS): isolamento explícito, no padrão dos demais métodos deste arquivo.
  async stampRunRole(tenantId: string, runId: string, role: ChecklistRunRole): Promise<boolean> {
    const updated = await this.client.$queryRaw<unknown[]>`
      UPDATE checklist_runs
         SET role = ${role},
             updated_at = now()
       WHERE tenant_id = ${tenantId}::uuid
         AND id = ${runId}::uuid
         AND role IS NULL
      RETURNING id
    `;

    return updated.length > 0;
  }

  // d15colsrv (F2) — primeira gravação da justificativa de coleta/entrega, única e imutável. Corre dentro da
  // mesma transação RLS das irmãs (`withTenant`): o `FOR UPDATE` serializa duas primeiras gravações
  // concorrentes (a que perde lê o trio já preenchido e cai no ramo de conflito, nunca sobrescreve). O
  // UPDATE condicional (`AND collection_justified_at IS NULL`) é a segunda linha de defesa — a imutabilidade
  // de verdade é o trigger da migração (T-05/T-07).
  async recordCollectionJustification(data: RecordCollectionJustificationData): Promise<RecordCollectionJustificationResult | null> {
    const locked = await this.client.$queryRaw<
      Array<{ status: ChecklistRunStatus; collection_justification: string | null; collection_justified_by: string | null; collection_justified_at: Date | null }>
    >`
      SELECT status, collection_justification, collection_justified_by, collection_justified_at
        FROM checklist_runs
       WHERE tenant_id = ${data.tenantId}::uuid
         AND id = ${data.runId}::uuid
       FOR UPDATE
    `;

    if (locked.length === 0) {
      return null;
    }

    const current = locked[0]!;

    if (current.collection_justified_at !== null) {
      const details = await this.getRun(data.tenantId, data.runId);
      if (
        current.collection_justified_by === data.actorUserId &&
        current.collection_justification === data.reason
      ) {
        return { run: details!.run, recorded: false };
      }
      throw new ChecklistError(
        409,
        "COLLECTION_JUSTIFICATION_CONFLICT",
        "collection_justification_conflict",
        "This inspection already has a collection justification recorded by someone else.",
      );
    }

    assertChecklistRunFieldWritable(current);
    const updated = await this.client.$queryRaw<unknown[]>`
      UPDATE checklist_runs
         SET collection_justification = ${data.reason},
             collection_justified_by = ${data.actorUserId}::uuid,
             collection_justified_at = now(),
             updated_at = now()
       WHERE tenant_id = ${data.tenantId}::uuid
         AND id = ${data.runId}::uuid
         AND collection_justified_at IS NULL
      RETURNING id
    `;

    if (updated.length === 0) {
      // Academia teoricamente inalcançável sob FOR UPDATE: re-lê e decide replay/conflito sem sobrescrever.
      const details = await this.getRun(data.tenantId, data.runId);
      if (
        details?.run.collectionJustifiedBy === data.actorUserId &&
        details.run.collectionJustification === data.reason
      ) {
        return { run: details.run, recorded: false };
      }
      throw new ChecklistError(
        409,
        "COLLECTION_JUSTIFICATION_CONFLICT",
        "collection_justification_conflict",
        "This inspection already has a collection justification recorded by someone else.",
      );
    }

    const details = await this.getRun(data.tenantId, data.runId);
    if (!details) {
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }

    await this.recordCollectionJustificationAudit(data, details.run);

    return { run: details.run, recorded: true };
  }

  // d15colsrv (F2) — auditoria do ato, com metadata em allowlist (nunca o texto da justificativa, que só vive
  // no registro de negócio e nas projeções autorizadas). Escrita NA MESMA transação da justificativa.
  private async recordCollectionJustificationAudit(
    data: Pick<RecordCollectionJustificationData, "tenantId" | "actorUserId">,
    run: ChecklistRun,
  ): Promise<void> {
    try {
      await this.createAuditEvent({
        tenantId: data.tenantId,
        actorUserId: data.actorUserId,
        action: CHECKLIST_AUDIT_ACTIONS.runCollectionJustificationRecorded,
        entity: "checklist_run",
        entityId: run.id,
        metadata: { templateVersion: run.templateVersion },
      });
    } catch (error) {
      logger.error({ runId: run.id, code: databaseErrorCodes(error).join("/") || "unknown" }, "checklist.collection-justification: falha ao gravar auditoria");
      throw new ChecklistError(500, "CHECKLIST_COLLECTION_JUSTIFICATION_FAILED", "checklist_collection_justification_failed", "Não foi possível registrar a justificativa da vistoria.");
    }
  }

  async listRuns(tenantId: string): Promise<readonly ChecklistRun[]> {
    const records = await this.client.checklistRun.findMany({
      where: {
        tenant_id: tenantId,
      },
      orderBy: {
        created_at: "desc",
      },
    });

    return records.map(mapRunRecord);
  }

  async listRunsByRelatedEntity(
    tenantId: string,
    relatedEntityType: string,
    relatedEntityId: string,
  ): Promise<readonly ChecklistRun[]> {
    const records = await this.client.checklistRun.findMany({
      where: {
        tenant_id: tenantId,
        related_entity_type: relatedEntityType,
        related_entity_id: relatedEntityId,
      },
      orderBy: {
        created_at: "desc",
      },
    });

    return records.map(mapRunRecord);
  }

  async listRunPhasesForWorkOrders(
    tenantId: string,
    workOrderIds: readonly string[],
  ): Promise<readonly WorkOrderRunPhase[]> {
    const records = (await this.client.checklistRun.findMany({
      where: {
        tenant_id: tenantId,
        related_entity_type: "work_order",
        related_entity_id: { in: [...workOrderIds] },
      },
      select: { related_entity_id: true, template_id: true, role: true, status: true },
    })) as readonly { related_entity_id: string | null; template_id: string; role: string | null; status: string }[];

    return records.flatMap((record) =>
      record.related_entity_id === null
        ? []
        : [{ workOrderId: record.related_entity_id, templateId: record.template_id, role: record.role, status: record.status }],
    );
  }

  async getRun(tenantId: string, runId: string): Promise<RepositoryRunDetails | null> {
    const record = await this.client.checklistRun.findFirst({
      where: {
        id: runId,
        tenant_id: tenantId,
      },
      include: {
        answers: true,
        attachments: true,
        markers: true,
        acknowledgements: true,
      },
    });

    return record ? mapRunDetailsRecord(record) : null;
  }

  // B-LEG-M02-15c (T-15c-R3) — leitura tenant-first ao lado das irmãs (`getRun`, `getRunByClientKey`): o
  // mapa do importador M02 é a prova de que a run é uma vistoria HISTÓRICA (nasceu do sistema antigo).
  // `run_id` é anulável no mapa (linha só de acervo não tem run); aqui só interessa o mapa que aponta para
  // ESTA run, nesta organização. `select: { id: true }` — existence check, nenhuma coluna do acervo sai.
  async isLegacyHistoricalRun(tenantId: string, runId: string): Promise<boolean> {
    const found = await this.client.legacyInspectionMap.findFirst({
      where: {
        tenant_id: tenantId,
        run_id: runId,
      },
      select: { id: true },
    });

    return found !== null;
  }

  async getCurrentYardExitRun(input: CurrentYardExitRunInput): Promise<RepositoryRunDetails | null> {
    const selector = { role: "custody_exit" as const };
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      WITH RECURSIVE exit_versions AS (
        SELECT cr.id, cr.reopened_from_run_id, cr.created_at, 0 AS depth
        FROM impound_process_checklist_links AS pcl
        JOIN checklist_runs AS cr
          ON cr.tenant_id = pcl.tenant_id AND cr.id = pcl.checklist_run_id
        WHERE pcl.tenant_id = ${input.tenantId}::uuid
          AND pcl.process_id = ${input.processId}::uuid
          AND cr.tenant_id = ${input.tenantId}::uuid
          AND cr.role = ${selector.role}
        UNION ALL
        SELECT successor.id, successor.reopened_from_run_id, successor.created_at, current.depth + 1
        FROM checklist_runs AS successor
        JOIN exit_versions AS current ON successor.reopened_from_run_id = current.id
        WHERE successor.tenant_id = ${input.tenantId}::uuid
      )
      SELECT current.id
      FROM exit_versions AS current
      WHERE NOT EXISTS (
        SELECT 1 FROM checklist_runs AS successor
        WHERE successor.tenant_id = ${input.tenantId}::uuid
          AND successor.reopened_from_run_id = current.id
      )
      ORDER BY current.depth DESC, current.created_at DESC
      LIMIT 1
    `;
    return rows[0] ? this.getRun(input.tenantId, rows[0].id) : null;
  }

  private findCollectionReceipt(tenantId: string, userId: string, actionId: string) {
    const { mobileActionReceipt } = this.client as unknown as PrismaTypes.TransactionClient;
    return mobileActionReceipt.findFirst({
      where: {
        tenant_id: tenantId,
        client_action_id: collectionReceiptKey(userId, actionId),
        actor_user_id: userId,
        action_type: "checklist.collection",
      },
      select: { result_ref: true },
    });
  }

  async hasCollectionReceipt(tenantId: string, userId: string, actionId: string): Promise<boolean> {
    return (await this.findCollectionReceipt(tenantId, userId, actionId)) !== null;
  }

  async findCollectionReplay(tenantId: string, runId: string, receipt: CollectionReceiptIdentity): Promise<RepositoryRunDetails | null> {
    const saved = await this.findCollectionReceipt(tenantId, receipt.userId, receipt.actionId);
    if (!saved?.result_ref) return null;
    const existing = await this.getRun(tenantId, runId);
    return existing && replayCollectionReceipt(saved.result_ref, receipt.fingerprint, existing);
  }

  async updateRun(data: UpdateRunData): Promise<RepositoryRunDetails | null> {
    // A linha da vistoria também protege a primeira resposta, quando ainda não há linha do componente.
    // A versão de cada componente é conferida após adquirir a trava, antes de qualquer escrita do PATCH.
    await this.client.$queryRaw`
      SELECT id FROM checklist_runs
      WHERE tenant_id = ${data.tenantId}::uuid AND id = ${data.runId}::uuid
      FOR UPDATE
    `;
    const existing = await this.getRun(data.tenantId, data.runId);

    if (!existing) {
      return null;
    }

    // withTenantRls commits the claim, readings and result together. A concurrent
    // duplicate waits for the winner before reading its confirmed instruments.
    const receipt = data.collectionReceipt;
    const receipts = (this.client as unknown as PrismaTypes.TransactionClient).mobileActionReceipt;
    const key = receipt && {
      tenant_id: data.tenantId,
      client_action_id: collectionReceiptKey(receipt.userId, receipt.actionId),
    };
    if (receipt && key) {
      const claimed = receipt.checkOnly ? 0 : (await receipts.createMany({
        data: [{ ...key, actor_user_id: receipt.userId, action_type: "checklist.collection" }],
        skipDuplicates: true,
      })).count;
      if (!claimed) {
        const saved = await this.findCollectionReceipt(data.tenantId, receipt.userId, receipt.actionId);
        if (receipt.checkOnly) {
          if (saved) throw collectionActionConflictError();
        } else {
          const replay = replayCollectionReceipt(saved?.result_ref, receipt.fingerprint, existing);
          if (!replay) throw collectionActionConflictError();
          return replay;
        }
      }
    }

    assertChecklistRunFieldWritable(existing.run);
    assertChecklistRunStatusTransition(data.status);
    const { answers, instruments } = prepareChecklistRunUpdate(data, existing.run, existing.answers);
    for (const { current, ...answer } of answers) {
      if (current) {
        await this.client.checklistRunAnswer.update({
          where: {
            id: current.id,
          },
          data: {
            value: answer.value,
            metadata: answer.metadata,
            updated_at: nextChecklistAnswerVersion(current, new Date()),
          },
        });
      } else {
        await this.client.checklistRunAnswer.create({
          data: {
            tenant_id: data.tenantId,
            run_id: data.runId,
            component_id: answer.componentId,
            value: answer.value,
            metadata: answer.metadata,
          },
        });
      }
    }

    if (instruments) {
      const result = await this.client.checklistRun.updateMany({
        where: { tenant_id: data.tenantId, id: data.runId, status: "in_progress" },
        data: {
          collection_odometer_km: instruments.collectionOdometerKm,
          collection_fuel_level: instruments.collectionFuelLevel,
          collection_odometer_action_id: instruments.collectionOdometerActionId,
          collection_fuel_action_id: instruments.collectionFuelActionId,
          collection_odometer_state: instruments.collectionOdometerState,
          collection_fuel_state: instruments.collectionFuelState,
        },
      });
      if (!result.count) {
        const current = await this.getRun(data.tenantId, data.runId);
        if (current) assertChecklistRunFieldWritable(current.run);
        if (key) throw collectionActionConflictError();
        return null;
      }
    }

    if (data.status) {
      await this.client.checklistRun.update({
        where: {
          tenant_id_id: {
            tenant_id: data.tenantId,
            id: data.runId,
          },
        },
        data: {
          status: data.status,
        },
      });
    }

    const details = await this.getRun(data.tenantId, data.runId);
    if (key && receipt && !receipt.checkOnly) {
      if (!details) throw collectionActionConflictError();
      const { id, collectionOdometerKm, collectionFuelLevel, collectionOdometerActionId,
        collectionFuelActionId, collectionOdometerState, collectionFuelState, updatedAt } = details.run;
      const snapshot: StoredCollectionReceipt = {
        fingerprint: receipt.fingerprint,
        run: { id, collectionOdometerKm: collectionOdometerKm ?? null, collectionFuelLevel: collectionFuelLevel ?? null,
          collectionOdometerActionId: collectionOdometerActionId ?? null, collectionFuelActionId: collectionFuelActionId ?? null,
          collectionOdometerState: collectionOdometerState ?? null, collectionFuelState: collectionFuelState ?? null,
          updatedAt: updatedAt.toISOString() },
        answers: details.answers.map((answer) => ({
          ...answer,
          createdAt: answer.createdAt.toISOString(),
          updatedAt: answer.updatedAt.toISOString(),
        })),
      };
      await receipts.update({
        where: { tenant_id_client_action_id: key },
        data: {
          processed_at: new Date(),
          result_ref: JSON.stringify(snapshot),
        },
      });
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
    const existing = await this.getRun(tenantId, runId);

    if (!existing) {
      return null;
    }

    assertChecklistRunMutable(existing.run);
    // Junta PR-03 (2ª rodada): de `pending_acknowledgement` só existe UM salto — a ciência levando a
    // `completed_with_divergence`. Concluir de novo por fora é reescrever prova assinada.
    assertChecklistRunCompletionTarget(existing.run.status, status);

    await this.client.checklistRun.update({
      where: {
        tenant_id_id: {
          tenant_id: tenantId,
          id: runId,
        },
      },
      data: {
        status,
        completed_by: status === "pending_acknowledgement" ? null : actorUserId,
        completed_at: status === "pending_acknowledgement" ? null : new Date(),
      },
    });

    const updated = await this.getRun(tenantId, runId);

    // B-O6R-06 (Omega6R-DIN-005) + EMENDA E1.2: a unidade de CONCLUSAO na MESMA transacao do UPDATE de
    // status — e SO quando o chamador declara que este caminho fatura. Dos tres chamadores de
    // `repository.completeRun`, apenas `service.completeRun` publica `checklist_run.completed` hoje;
    // `registerDivergence` e `acknowledgeRun` valem 0 e continuam valendo 0 (A10, F6, C4).
    if (billing.meterCompletion && updated) {
      await appendChecklistRunUsageInTx(this.client, buildChecklistRunUsageEvents("completed", updated.run));
    }

    return updated;
  }

  // CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — reabertura APPEND-ONLY. A run concluída não recebe UPDATE
  // nenhum: nasce uma NOVA run vinculada por `reopened_from_run_id`, herdando modelo/versão, vínculo com a
  // OS/custódia, respostas e marcações. Roda dentro da MESMA transação RLS do wrapper (atomicidade: ou a nova
  // versão nasce completa, ou nada). `client_run_key` fica NULL (chave de idempotência de UMA criação do app).
  //
  // CORREÇÃO DE COMENTÁRIO (junta PR-03, 2ª rodada — medido no banco): o índice anti-dupla-reabertura
  // `checklist_runs_tenant_id_reopened_from_run_id_key` NÃO é parcial (`indpred` é NULL) — os comentários que
  // diziam "índice parcial único" estavam errados. Ele é um UNIQUE comum sobre (tenant_id,
  // reopened_from_run_id), e o invariante só funciona porque no Postgres NULLs são DISTINTOS num índice único:
  // as vistorias ORIGINAIS (reopened_from_run_id NULL, a esmagadora maioria) não colidem entre si. Quem ler
  // "parcial" pode tentar "consertar" com NULLS NOT DISTINCT — e aí TODAS as vistorias originais da mesma
  // organização passam a colidir em NULL, matando a criação de vistoria. Não adicione NULLS NOT DISTINCT aqui.
  //
  // Junta PR-03 (2ª rodada, ALTA §2.8) — a proteção cobre o MÉTODO INTEIRO, não só o `create`.
  // Antes, o `FOR UPDATE`, o `getRun`, a busca do modelo e os dois `createMany` corriam nus: um P2028 (timeout
  // dos 5s da transação interativa sob contenção da trava) ou um 40001 no meio da cópia subia cru até o
  // `sendRouteError`, que devolve qualquer `Error` como HTTP 400 com `error.message` LITERAL — caminho absoluto
  // do servidor, nomes de coluna internas e trecho da query no corpo, ainda por cima classificados como erro do
  // cliente. As recusas de NEGÓCIO continuam passando intactas (ver `sanitizeReopenFailure`).
  async reopenRun(data: ReopenRunData): Promise<ReopenRunResult | null> {
    try {
      return await this.reopenRunWithinTransaction(data);
    } catch (error) {
      throw sanitizeReopenFailure(error, data.runId);
    }
  }

  private async reopenRunWithinTransaction(data: ReopenRunData): Promise<ReopenRunResult | null> {
    // A edição guarda o retrato nas execuções com o modelo travado. A reabertura
    // usa a mesma ordem de travas, modelo antes da execução.
    const source = await this.client.checklistRun.findFirst({
      where: { tenant_id: data.tenantId, id: data.runId },
      select: { template_id: true },
    }) as { template_id: string } | null;
    if (!source) return null;
    const template = await this.lockTemplateForRun(data.tenantId, source.template_id);

    // Junta PR-03 (MÉDIA — check-then-act): a leitura e a criação da nova versão eram dois passos sem
    // trava. Entre "li que está concluída" e "criei a versão", outra transação podia CANCELAR a vistoria —
    // e a versão nascia pendurada numa prova cancelada (o índice único só barra reabertura DUPLA,
    // não a corrida com o cancelamento). `FOR UPDATE` segura a linha até o fim desta transação RLS.
    const locked = await this.client.$queryRaw<Array<{ status: string }>>`
      SELECT status
        FROM checklist_runs
       WHERE tenant_id = ${data.tenantId}::uuid
         AND id = ${data.runId}::uuid
       FOR UPDATE
    `;

    if (locked.length === 0) {
      return null;
    }

    const previous = await this.getRun(data.tenantId, data.runId);

    if (!previous) {
      return null;
    }

    // B-LEG-M02-10a — REPLAY/CONFLITO do recibo, lido DEPOIS da trava `FOR UPDATE` e ANTES de qualquer assert
    // de estado. Depois da trava porque é ela que serializa as reaberturas da MESMA vistoria: dois atos
    // concorrentes com a mesma chave não chegam a colidir no unique do recibo — o segundo espera na trava, vê
    // o recibo que o primeiro commitou e devolve a versão já gravada. Antes dos asserts porque o replay não
    // pode depender de a versão anterior ainda estar reabrível nem de o modelo ainda estar publicado: o ato
    // JÁ aconteceu, e A-04 exige que o mesmo `client_action_id` devolva o mesmo resultado depois de um
    // timeout ou de um restart do servidor.
    const reopenFingerprint = data.clientActionId
      ? checklistReopenFingerprint({ reason: data.reason, sourceRunId: previous.run.id })
      : undefined;

    if (data.clientActionId && reopenFingerprint) {
      const recorded = await this.findReopenReceipt(data.tenantId, data.actorUserId, data.clientActionId);

      if (recorded) {
        const replay = await this.replayFromReceipt(data.tenantId, reopenFingerprint, recorded);

        if (replay) {
          return replay;
        }
      }
    }

    // A situação que vale é a lida SOB TRAVA (a de `getRun` foi lida na mesma transação, mas o assert
    // precisa apontar para a linha que está efetivamente segurada).
    assertChecklistRunReopenable({ status: locked[0]!.status as ChecklistRunStatus });

    // Junta PR-03 (MÉDIA): modelo arquivado não recebe novo preenchimento — nem por reabertura.

    if (!template || template.status === "archived") {
      throw checklistRunTemplateArchivedError();
    }

    // A colisão no unique (tenant_id, reopened_from_run_id) — duas reaberturas concorrentes da MESMA vistoria —
    // vira recusa de negócio no `sanitizeReopenFailure`, que é quem classifica TODA falha deste método. Nada
    // mais é consultado depois de um erro aqui (a transação já está abortada).
    const record = await this.client.checklistRun.create({
      data: {
        tenant_id: data.tenantId,
        template_id: previous.run.templateId,
        template_version: template.version,
        related_entity_type: previous.run.relatedEntityType ?? null,
        related_entity_id: previous.run.relatedEntityId ?? null,
        client_run_key: null,
        reopened_from_run_id: previous.run.id,
        reopen_reason: data.reason,
        // B-SAN3-14 (R-A3) — a versão reaberta herda a fase da anterior (paridade com o repositório em memória).
        role: previous.run.role ?? null,
        // d15colsrv (F1) — a sucessora herda o TIPO congelado da anterior (mesma classificação, sem reclassificar
        // uma execução antiga pela versão contemporânea do modelo). A justificativa NÃO é copiada: a correção
        // referencia a da anterior pela cadeia (`reopened_from_run_id`) e não pede um segundo (Emenda 1 Q4).
        execution_template_type: previous.run.executionTemplateType ?? null,
        collection_odometer_km: previous.run.collectionOdometerKm ?? null,
        collection_fuel_level: previous.run.collectionFuelLevel ?? null,
        status: "in_progress",
        started_by: data.actorUserId,
      },
    });

    const run = mapRunRecord(record);

    if (previous.answers.length > 0) {
      await this.client.checklistRunAnswer.createMany({
        data: previous.answers.map((answer) => ({
          tenant_id: data.tenantId,
          run_id: run.id,
          component_id: answer.componentId,
          value: answer.value,
          metadata: answer.metadata,
        })),
      });
    }

    if (previous.markers.length > 0) {
      await this.client.checklistMarker.createMany({
        data: previous.markers.map((marker) => ({
          tenant_id: data.tenantId,
          run_id: run.id,
          component_id: marker.componentId,
          x: marker.x,
          y: marker.y,
          marker_type: marker.markerType,
          description: marker.description ?? null,
          metadata: marker.metadata,
          created_by: data.actorUserId,
        })),
      });
    }

    // B-LEG-M02-10a — o recibo do ato commita JUNTO com a sucessora (A-04). ON CONFLICT DO NOTHING RETURNING
    // pelo MESMO motivo do P0a em `createRunWithClientKey`: um `create` faria o perdedor de uma corrida pela
    // mesma chave sofrer 23505, a transação entraria em ABORTED e a re-leitura do vencedor morreria com
    // 25P02. O DO NOTHING não erra, então a transação continua válida.
    if (data.clientActionId && reopenFingerprint) {
      const inserted = await this.client.$queryRaw<Array<{ id: string }>>`
        INSERT INTO checklist_reopen_actions (
          tenant_id,
          actor_id,
          client_action_id,
          source_run_id,
          successor_run_id,
          fingerprint
        )
        VALUES (
          ${data.tenantId}::uuid,
          ${data.actorUserId}::uuid,
          ${data.clientActionId},
          ${previous.run.id}::uuid,
          ${run.id}::uuid,
          ${reopenFingerprint}
        )
        ON CONFLICT (tenant_id, actor_id, client_action_id) DO NOTHING
        RETURNING id
      `;

      // 0 linhas ⇒ a chave já pertence a OUTRO ato, e a nossa sucessora NÃO pode commitar (seria uma segunda
      // versão para uma intenção só). Este caminho portanto SEMPRE desfaz a transação: fingerprint diferente é
      // o caso real (mesma chave do cliente apontada para outra vistoria, ou com outro motivo) e vira 409 sem
      // mutação; fingerprint igual não é alcançável — a trava FOR UPDATE serializa duas reaberturas da mesma
      // vistoria e a leitura do recibo no topo já teria devolvido o replay — mas, se acontecer, recusar é o
      // lado seguro: nunca deixa sucessora órfã gravada.
      if (inserted.length === 0) {
        throw checklistReopenActionConflictError();
      }
    }

    return {
      run,
      previous: previous.run,
      copiedAnswers: previous.answers.length,
      copiedMarkers: previous.markers.length,
      replayed: false,
    };
  }

  /**
   * B-LEG-M02-10a — lê o recibo do ato de reabrir pela chave `(organização, ator, client_action_id)`, que é o
   * unique `checklist_reopen_actions_actor_action_key`. SQL cru de propósito: é a mesma forma do recibo de
   * lançamento de título (`financial-title-launch-prisma.repository.ts`) e evita o `create` do Prisma v7,
   * que quebra quando `tenant_id` é relation-scalar compartilhado (P-CHK-TEMPLATE-PRISMA-V7).
   */
  private async findReopenReceipt(
    tenantId: string,
    actorId: string,
    clientActionId: string,
  ): Promise<{ source_run_id: string; successor_run_id: string; fingerprint: string } | null> {
    const rows = await this.client.$queryRaw<
      Array<{ source_run_id: string; successor_run_id: string; fingerprint: string }>
    >`
      SELECT source_run_id, successor_run_id, fingerprint
        FROM checklist_reopen_actions
       WHERE tenant_id = ${tenantId}::uuid
         AND actor_id = ${actorId}::uuid
         AND client_action_id = ${clientActionId}
       LIMIT 1
    `;

    return rows[0] ?? null;
  }

  /**
   * B-LEG-M02-10a — monta a resposta de REPLAY a partir de um recibo já gravado.
   *
   * Fingerprint igual ⇒ devolve a sucessora daquele ato com `replayed: true`, e o serviço então NÃO emite
   * auditoria nem evento de novo (o ato foi registrado uma única vez; repetir a cobrança de auditoria
   * mostraria duas reaberturas onde houve uma). Fingerprint diferente ⇒ a mesma chave chegou com outro
   * pedido: 409 SEM mutação. `null` só se uma das duas pontas sumiu — a FK é RESTRICT, então isso não
   * acontece em estado íntegro; quem chama segue o caminho normal.
   */
  private async replayFromReceipt(
    tenantId: string,
    fingerprint: string,
    receipt: { source_run_id: string; successor_run_id: string; fingerprint: string },
  ): Promise<ReopenRunResult | null> {
    if (receipt.fingerprint !== fingerprint) {
      throw checklistReopenActionConflictError();
    }

    // Sequencial, não `Promise.all`: a transação interativa do Prisma não aceita consultas concorrentes no
    // mesmo `tx`.
    const source = await this.getRun(tenantId, receipt.source_run_id);
    const successor = await this.getRun(tenantId, receipt.successor_run_id);

    if (!source || !successor) {
      return null;
    }

    return {
      run: successor.run,
      previous: source.run,
      copiedAnswers: successor.answers.length,
      copiedMarkers: successor.markers.length,
      replayed: true,
    };
  }

  async hasActiveRunsForTemplate(tenantId: string, templateId: string): Promise<boolean> {
    return (await this.countActiveRunsForTemplate(tenantId, templateId)) > 0;
  }

  async countActiveRunsForTemplate(tenantId: string, templateId: string): Promise<number> {
    return this.client.checklistRun.count({
      where: {
        tenant_id: tenantId,
        template_id: templateId,
        status: {
          in: [...CHECKLIST_RUN_ACTIVE_STATUSES],
        },
      },
    });
  }

  private async lockTemplateForMutation(tenantId: string, checklistId: string, expectedUpdatedAt?: Date) {
    const rows = await this.client.$queryRaw<Array<{ id: string; token_ok: boolean }>>`
      SELECT id,
             (${expectedUpdatedAt ?? null}::timestamptz IS NULL OR
              date_trunc('milliseconds', updated_at) = ${expectedUpdatedAt ?? null}::timestamptz) AS token_ok
        FROM checklist_templates
       WHERE tenant_id = ${tenantId}::uuid
         AND id = ${checklistId}::uuid
         AND deleted_at IS NULL
       FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private async lockTemplateForRun(tenantId: string, checklistId: string) {
    // d15colsrv (F1) — o `type` entra na MESMA leitura bloqueada do `version`/`status`: o tipo comprovado que a
    // execução congela no ato da criação vem do modelo SOB A MESMA TRAVA, nunca de uma leitura posterior que o
    // editor do modelo podia ter mudado entre a validação e o INSERT.
    const rows = await this.client.$queryRaw<Array<{ id: string; version: number; status: ChecklistStatus; type: ChecklistType }>>`
      SELECT id, version, status, type
        FROM checklist_templates
       WHERE tenant_id = ${tenantId}::uuid
         AND id = ${checklistId}::uuid
         AND deleted_at IS NULL
       FOR KEY SHARE
    `;
    return rows[0] ?? null;
  }

  async createAttachment(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAttachmentInput,
    purpose?: "acknowledgement_signature",
  ): Promise<ChecklistAttachment | null> {
    const run = await this.getRun(tenantId, runId);

    if (!run) {
      return null;
    }

    if (purpose === "acknowledgement_signature") {
      if (run.run.status !== "pending_acknowledgement") {
        throw new ChecklistError(409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required", "Checklist run is not pending acknowledgement.");
      }
    } else {
      assertChecklistRunFieldWritable(run.run);
    }

    const record = (await this.client.checklistAttachment.create({
      data: {
        tenant_id: tenantId,
        run_id: runId,
        component_id: data.componentId,
        file_url: data.fileUrl,
        file_name: data.fileName ?? null,
        mime_type: data.mimeType ?? null,
        size_bytes: data.sizeBytes ?? null,
        metadata: data.metadata,
        created_by: actorUserId,
      },
    })) as {
      id: string;
      tenant_id: string;
      run_id: string;
      size_bytes: number | null;
      created_at: Date;
    };

    await appendCloudUsageInTx(
      this.client,
      buildAttachmentUploadUsageEvents({
        id: record.id,
        tenantId: record.tenant_id,
        runId: record.run_id,
        sizeBytes: record.size_bytes ?? undefined,
        createdAt: record.created_at,
      }),
    );

    return mapAttachmentRecord(record);
  }

  async recordAttachmentDownload(tenantId: string, attachment: ChecklistAttachment, grantId: string): Promise<void> {
    await appendCloudUsageInTx(
      this.client,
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
    const run = await this.getRun(tenantId, runId);

    if (!run) {
      return null;
    }

    assertChecklistRunFieldWritable(run.run);

    const record = await this.client.checklistMarker.create({
      data: {
        tenant_id: tenantId,
        run_id: runId,
        component_id: data.componentId,
        x: data.x,
        y: data.y,
        marker_type: data.markerType,
        description: data.description ?? null,
        metadata: data.metadata,
        created_by: actorUserId,
      },
    });

    return mapMarkerRecord(record);
  }

  async createAcknowledgement(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAcknowledgementInput,
  ): Promise<ChecklistAcknowledgement | null> {
    const run = await this.getRun(tenantId, runId);

    if (!run) {
      return null;
    }

    assertChecklistRunMutable(run.run);

    const record = await this.client.checklistAcknowledgement.create({
      data: {
        tenant_id: tenantId,
        run_id: runId,
        acknowledged_by: actorUserId,
        message: data.message,
        observation: data.observation ?? null,
        metadata: data.metadata,
      },
    });

    return mapAcknowledgementRecord(record);
  }

  async createAuditEvent(event: ChecklistAuditEvent): Promise<void> {
    const auditWriter: AuditLogWriter = {
      create: (data) =>
        this.client.auditLog.create({
          data,
        }) as ReturnType<AuditLogWriter["create"]>,
    };

    await new EnterpriseAuditLogService(auditWriter).record({
      tenantId: event.tenantId,
      actorId: event.actorUserId,
      actorType: event.actorUserId ? "user" : "system",
      action: event.action,
      resourceType: event.entity,
      resourceId: event.entityId,
      outcome: "success",
      severity: event.action.includes("divergence") ? "warning" : "info",
      metadata: event.metadata,
    });
  }
}

export class RlsPrismaChecklistRepository implements ChecklistRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  listTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return this.withTenant(tenantId, (repository) => repository.listTemplates(tenantId));
  }

  listPublishedTemplates(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return this.withTenant(tenantId, (repository) => repository.listPublishedTemplates(tenantId));
  }

  createTemplate(data: CreateTemplateData): Promise<ChecklistTemplate> {
    return this.withTenant(data.tenantId, (repository) => repository.createTemplate(data));
  }

  getTemplate(tenantId: string, checklistId: string): Promise<ChecklistTemplate | null> {
    return this.withTenant(tenantId, (repository) => repository.getTemplate(tenantId, checklistId));
  }

  getTemplateForRun(tenantId: string, checklistId: string, execution?: YardChecklistExecution): Promise<ChecklistTemplate | null> {
    return this.withTenant(tenantId, (repository) => repository.getTemplateForRun(tenantId, checklistId, execution));
  }

  getTemplateDetail(tenantId: string, checklistId: string) {
    return this.withTenant(tenantId, (repository) => repository.getTemplateDetail(tenantId, checklistId));
  }

  updateTemplate(data: UpdateTemplateData): Promise<TemplateMutationResult | null> {
    return this.withTenant(data.tenantId, (repository) => repository.updateTemplate(data));
  }

  archiveTemplate(tenantId: string, checklistId: string, actorUserId: string, expectedUpdatedAt?: Date): Promise<TemplateMutationResult | null> {
    return this.withTenant(tenantId, (repository) => repository.archiveTemplate(tenantId, checklistId, actorUserId, expectedUpdatedAt));
  }

  publishTemplate(
    tenantId: string,
    checklistId: string,
    actorUserId: string,
    expectedUpdatedAt?: Date,
    applicability?: readonly DeclaredApplicabilityRule[],
  ): Promise<TemplateMutationResult | null> {
    return this.withTenant(tenantId, (repository) =>
      repository.publishTemplate(tenantId, checklistId, actorUserId, expectedUpdatedAt, applicability),
    );
  }

  listApplicabilityRules(tenantId: string): Promise<readonly ChecklistApplicabilityRule[]> {
    return this.withTenant(tenantId, (repository) => repository.listApplicabilityRules(tenantId));
  }

  createApplicabilityRule(input: CreateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule> {
    return this.withTenant(input.tenantId, (repository) => repository.createApplicabilityRule(input));
  }

  updateApplicabilityRule(input: UpdateChecklistApplicabilityRuleInput): Promise<ChecklistApplicabilityRule | undefined> {
    return this.withTenant(input.tenantId, (repository) => repository.updateApplicabilityRule(input));
  }

  listTemplatesByType(tenantId: string): Promise<readonly ChecklistTemplate[]> {
    return this.withTenant(tenantId, (repository) => repository.listTemplatesByType(tenantId));
  }

  createRun(data: CreateRunData, template: ChecklistTemplate): Promise<CreateRunResult> {
    return this.withTenant(data.tenantId, (repository) => repository.createRun(data, template));
  }

  listRuns(tenantId: string): Promise<readonly ChecklistRun[]> {
    return this.withTenant(tenantId, (repository) => repository.listRuns(tenantId));
  }

  getRun(tenantId: string, runId: string): Promise<RepositoryRunDetails | null> {
    return this.withTenant(tenantId, (repository) => repository.getRun(tenantId, runId));
  }

  async findCollectionAuthorName(tenantId: string, userId: string): Promise<string | undefined> {
    const author = await withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.user.findFirst({ where: { tenant_id: tenantId, id: userId }, select: { name: true } }),
    );
    return author?.name ?? undefined;
  }

  getCurrentYardExitRun(input: CurrentYardExitRunInput): Promise<RepositoryRunDetails | null> {
    return this.withTenant(input.tenantId, (repository) => repository.getCurrentYardExitRun(input));
  }

  getRunByClientKey(tenantId: string, clientRunKey: string): Promise<ChecklistRun | null> {
    return this.withTenant(tenantId, (repository) => repository.getRunByClientKey(tenantId, clientRunKey));
  }

  stampRunRole(tenantId: string, runId: string, role: ChecklistRunRole): Promise<boolean> {
    return this.withTenant(tenantId, (repository) => repository.stampRunRole(tenantId, runId, role));
  }

  recordCollectionJustification(data: RecordCollectionJustificationData): Promise<RecordCollectionJustificationResult | null> {
    return this.withTenant(data.tenantId, (repository) => repository.recordCollectionJustification(data));
  }

  listRunsByRelatedEntity(
    tenantId: string,
    relatedEntityType: string,
    relatedEntityId: string,
  ): Promise<readonly ChecklistRun[]> {
    return this.withTenant(tenantId, (repository) =>
      repository.listRunsByRelatedEntity(tenantId, relatedEntityType, relatedEntityId),
    );
  }

  listRunPhasesForWorkOrders(tenantId: string, workOrderIds: readonly string[]): Promise<readonly WorkOrderRunPhase[]> {
    return this.withTenant(tenantId, (repository) => repository.listRunPhasesForWorkOrders(tenantId, workOrderIds));
  }

  hasCollectionReceipt(tenantId: string, userId: string, actionId: string): Promise<boolean> {
    return this.withTenant(tenantId, (repository) => repository.hasCollectionReceipt(tenantId, userId, actionId));
  }

  findCollectionReplay(tenantId: string, runId: string, receipt: CollectionReceiptIdentity): Promise<RepositoryRunDetails | null> {
    return this.withTenant(tenantId, (repository) => repository.findCollectionReplay(tenantId, runId, receipt));
  }

  updateRun(data: UpdateRunData): Promise<RepositoryRunDetails | null> {
    return this.withTenant(data.tenantId, (repository) => repository.updateRun(data));
  }

  completeRun(
    tenantId: string,
    runId: string,
    actorUserId: string,
    status: ChecklistRunStatus,
    billing: CompleteRunBilling,
  ): Promise<RepositoryRunDetails | null> {
    return this.withTenant(tenantId, (repository) => repository.completeRun(tenantId, runId, actorUserId, status, billing));
  }

  // Segunda rede, no MESMO nível do `$transaction`: o timeout da transação interativa e o rollback por
  // serialização estouram no wrapper, FORA do método já protegido. Sem isto, justamente a falha mais provável
  // (contenção na trava `FOR UPDATE`) escaparia crua para o `sendRouteError` — que a devolveria como HTTP 400
  // com a mensagem literal do Prisma. Recusa de negócio (ChecklistError) atravessa intacta; não há log duplo.
  async reopenRun(data: ReopenRunData): Promise<ReopenRunResult | null> {
    try {
      return await this.withTenant(data.tenantId, (repository) => repository.reopenRun(data));
    } catch (error) {
      throw sanitizeReopenFailure(error, data.runId);
    }
  }

  // B-LEG-M02-15c (T-15c-R3) — delega sob `withTenantRls` como as irmãs: a leitura do mapa do importador
  // corre no contexto RLS da organização (segunda rede sobre o `tenant_id` explícito do where).
  isLegacyHistoricalRun(tenantId: string, runId: string): Promise<boolean> {
    return this.withTenant(tenantId, (repository) => repository.isLegacyHistoricalRun(tenantId, runId));
  }

  hasActiveRunsForTemplate(tenantId: string, templateId: string): Promise<boolean> {
    return this.withTenant(tenantId, (repository) => repository.hasActiveRunsForTemplate(tenantId, templateId));
  }

  countActiveRunsForTemplate(tenantId: string, templateId: string): Promise<number> {
    return this.withTenant(tenantId, (repository) => repository.countActiveRunsForTemplate(tenantId, templateId));
  }

  createAttachment(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAttachmentInput,
    purpose?: "acknowledgement_signature",
  ): Promise<ChecklistAttachment | null> {
    return this.withTenant(tenantId, (repository) => repository.createAttachment(tenantId, runId, actorUserId, data, purpose));
  }

  recordAttachmentDownload(tenantId: string, attachment: ChecklistAttachment, grantId: string): Promise<void> {
    return this.withTenant(tenantId, (repository) => repository.recordAttachmentDownload(tenantId, attachment, grantId));
  }

  createMarker(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistMarkerInput,
  ): Promise<ChecklistMarker | null> {
    return this.withTenant(tenantId, (repository) => repository.createMarker(tenantId, runId, actorUserId, data));
  }

  createAcknowledgement(
    tenantId: string,
    runId: string,
    actorUserId: string,
    data: CreateChecklistAcknowledgementInput,
  ): Promise<ChecklistAcknowledgement | null> {
    return this.withTenant(tenantId, (repository) => repository.createAcknowledgement(tenantId, runId, actorUserId, data));
  }

  createAuditEvent(event: ChecklistAuditEvent): Promise<void> {
    return this.withTenant(event.tenantId, (repository) => repository.createAuditEvent(event));
  }

  private withTenant<T>(
    tenantId: string,
    work: (repository: PrismaChecklistRepository) => Promise<T>,
  ): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      work(new PrismaChecklistRepository(tx as unknown as PrismaChecklistClient)),
    );
  }
}

export async function createPrismaChecklistRepository(): Promise<ChecklistRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaChecklistRepository(prisma);
}

/**
 * Classificador ÚNICO das falhas da reabertura. Existe para que nenhuma linha do método fique nua: o
 * `sendRouteError` transforma qualquer `Error` solto em HTTP 400 com `error.message` literal, e a mensagem do
 * Prisma carrega caminho absoluto do servidor, nomes de coluna internas e trecho da query.
 *
 * A ordem importa:
 *   1. recusa de NEGÓCIO (`ChecklistError`) passa intacta — engolir "modelo arquivado" ou "já reaberta" num
 *      500 genérico esconderia do gestor o único motivo que ele consegue resolver sozinho;
 *   2. colisão no unique da reabertura vira a recusa de negócio correspondente;
 *   3. o resto é falha de infraestrutura, e aí a resposta separa TRANSITÓRIO de DETERMINÍSTICO: mandar repetir
 *      o que nunca vai passar é o mesmo erro de orientação impossível que a junta reprovou no sync.
 */
function sanitizeReopenFailure(error: unknown, runId: string): unknown {
  if (error instanceof ChecklistError) {
    return error;
  }

  if (isUniqueViolation(error)) {
    return checklistRunAlreadyReopenedError();
  }

  const transient = isTransientDatabaseFailure(error);

  // Campos estruturados: o objeto de erro CRU nunca entra no log (é ele que carrega caminho e query).
  logger.error(
    { runId, code: databaseErrorCodes(error).join("/") || "unknown", reason: errorReason(error), transient },
    "checklist.reopen-run: falha de banco sanitizada antes de responder ao cliente",
  );

  return transient
    ? new ChecklistError(
        503,
        "CHECKLIST_RUN_REOPEN_UNAVAILABLE",
        "checklist_run_reopen_unavailable",
        "A vistoria não pôde ser reaberta agora porque o sistema estava ocupado. Tente novamente em alguns instantes.",
      )
    : new ChecklistError(
        500,
        "CHECKLIST_RUN_REOPEN_FAILED",
        "checklist_run_reopen_failed",
        "Não foi possível reabrir a vistoria. Repetir a operação não resolve; acione o suporte informando esta vistoria.",
      );
}

/**
 * Falha que o TEMPO resolve: contenção (a trava `FOR UPDATE` é o ponto mais provável), serialização, deadlock,
 * timeout da transação interativa e queda de conexão. Só nestes casos a resposta convida a repetir.
 * Detecta pelo CÓDIGO, nunca pela mensagem — texto muda entre versões, código não.
 */
function isTransientDatabaseFailure(error: unknown): boolean {
  const transientCodes = new Set([
    "P1001", // não alcançou o banco
    "P1002", // timeout de conexão
    "P1008", // timeout da operação
    "P1017", // servidor fechou a conexão
    "P2024", // esgotou o pool esperando conexão
    "P2028", // transação interativa expirada/encerrada
    "P2034", // write conflict / deadlock (o wrapper Prisma do 40001/40P01)
    "40001", // serialization_failure
    "40P01", // deadlock_detected
    "55P03", // lock_not_available
    "57014", // query_canceled (statement_timeout)
    "53300", // too_many_connections
    "08000",
    "08003",
    "08006", // connection_exception
  ]);

  return databaseErrorCodes(error).some((code) => transientCodes.has(code));
}

/**
 * Códigos candidatos de um erro de banco. Dois níveis porque o Prisma embrulha a falha do driver: uma query
 * crua ($queryRaw, como o `FOR UPDATE` daqui) chega como P2010 com o SQLSTATE real em `meta.code`.
 */
function databaseErrorCodes(error: unknown): readonly string[] {
  if (typeof error !== "object" || error === null) return [];

  const codes: string[] = [];
  const code = (error as { code?: unknown }).code;

  if (typeof code === "string") codes.push(code);

  const meta = (error as { meta?: unknown }).meta;

  if (typeof meta === "object" && meta !== null) {
    const metaCode = (meta as { code?: unknown }).code;

    if (typeof metaCode === "string") codes.push(metaCode);
  }

  return codes;
}

/**
 * Motivo REDIGIDO para o log (mesmo helper de charging/impound): nome/`reason` do erro, nunca a mensagem —
 * é ela que carrega o caminho absoluto e o trecho da query.
 */
function errorReason(error: unknown): string {
  if (error && typeof error === "object" && "reason" in error) {
    return String((error as { reason?: unknown }).reason ?? "error");
  }
  if (error instanceof Error) return error.name;
  return "error";
}

/**
 * Violação de índice único do Postgres (23505 / Prisma P2002). Detecta pelo CÓDIGO, nunca pela mensagem —
 * texto muda entre versões, código não. Usado na reabertura para transformar a corrida entre duas reaberturas
 * da MESMA vistoria numa recusa de negócio (409) em vez de erro cru de banco.
 */
function isUniqueViolation(error: unknown): boolean {
  return databaseErrorCodes(error).some((code) => code === "P2002" || code === "23505");
}

function restoreYardTemplate(snapshot: PrismaTypes.JsonValue): ChecklistTemplate {
  const template = snapshot as unknown as ChecklistTemplate;
  return {
    ...template,
    createdAt: new Date(template.createdAt),
    updatedAt: new Date(template.updatedAt),
    ...(template.publishedAt ? { publishedAt: new Date(template.publishedAt) } : {}),
    ...(template.deletedAt ? { deletedAt: new Date(template.deletedAt) } : {}),
    components: template.components.map((component) => ({
      ...component,
      createdAt: new Date(component.createdAt),
      updatedAt: new Date(component.updatedAt),
    })),
  };
}

function mapTemplateRecord(record: unknown): ChecklistTemplate {
  const value = record as {
    id: string;
    tenant_id: string;
    name: string;
    description: string | null;
    type: ChecklistType;
    status: ChecklistStatus;
    version: number;
    schema: JsonRecord;
    created_by: string | null;
    updated_by: string | null;
    published_at: Date | null;
    created_at: Date;
    updated_at: Date;
    deleted_at: Date | null;
    components?: unknown[];
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    name: value.name,
    description: value.description ?? undefined,
    type: value.type,
    status: value.status,
    version: value.version,
    schema: value.schema,
    createdBy: value.created_by ?? undefined,
    updatedBy: value.updated_by ?? undefined,
    publishedAt: value.published_at ?? undefined,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    deletedAt: value.deleted_at ?? undefined,
    components: (value.components ?? []).map(mapComponentRecord),
  };
}

function mapComponentRecord(record: unknown): ChecklistTemplateComponent {
  const value = record as {
    id: string;
    tenant_id: string;
    template_id: string;
    component_key: string;
    type: ChecklistComponentType;
    label: string;
    required: boolean;
    order_index: number;
    config: JsonRecord;
    validation_rules: JsonRecord;
    visibility_rules: JsonRecord;
    created_at: Date;
    updated_at: Date;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    templateId: value.template_id,
    componentKey: value.component_key,
    type: value.type,
    label: value.label,
    required: value.required,
    orderIndex: value.order_index,
    config: value.config,
    validationRules: value.validation_rules,
    visibilityRules: value.visibility_rules,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

function mapRunRecord(record: unknown): ChecklistRun {
  const value = record as {
    id: string;
    tenant_id: string;
    template_id: string;
    template_version: number;
    related_entity_type: string | null;
    related_entity_id: string | null;
    client_run_key?: string | null;
    reopened_from_run_id?: string | null;
    reopen_reason?: string | null;
    // CHECKLIST P1 PR-04c — opcional na FORMA porque nem toda leitura seleciona a coluna (o RETURNING do
    // insert com chave a traz; um `findFirst` a traz se o modelo Prisma a declarar). Ausente ⇒ `undefined`,
    // que é o mesmo que "vistoria sem fase" — nunca uma fase inventada (D-007).
    role?: ChecklistRunRole | null;
    // d15colsrv (F1) — idem: opcionais na forma (nem toda leitura seleciona). Ausente ⇒ `undefined`.
    execution_template_type?: ChecklistType | null;
    collection_odometer_km?: number | null;
    collection_fuel_level?: ChecklistRun["collectionFuelLevel"];
    collection_odometer_state?: ChecklistRun["collectionOdometerState"] | null;
    collection_fuel_state?: ChecklistRun["collectionFuelState"] | null;
    collection_odometer_action_id?: string | null;
    collection_fuel_action_id?: string | null;
    collection_justification?: string | null;
    collection_justified_by?: string | null;
    collection_justified_at?: Date | null;
    status: ChecklistRunStatus;
    started_by: string | null;
    completed_by: string | null;
    started_at: Date;
    completed_at: Date | null;
    created_at: Date;
    updated_at: Date;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    templateId: value.template_id,
    templateVersion: value.template_version,
    relatedEntityType: value.related_entity_type ?? undefined,
    relatedEntityId: value.related_entity_id ?? undefined,
    clientRunKey: value.client_run_key ?? undefined,
    reopenedFromRunId: value.reopened_from_run_id ?? undefined,
    reopenReason: value.reopen_reason ?? undefined,
    role: value.role ?? undefined,
    executionTemplateType: value.execution_template_type ?? undefined,
    collectionOdometerKm: value.collection_odometer_km ?? undefined,
    collectionFuelLevel: value.collection_fuel_level ?? undefined,
    collectionOdometerActionId: value.collection_odometer_action_id ?? undefined,
    collectionFuelActionId: value.collection_fuel_action_id ?? undefined,
    collectionOdometerState: value.collection_odometer_state ?? undefined,
    collectionFuelState: value.collection_fuel_state ?? undefined,
    collectionJustification: value.collection_justification ?? undefined,
    collectionJustifiedBy: value.collection_justified_by ?? undefined,
    collectionJustifiedAt: value.collection_justified_at ?? undefined,
    status: value.status,
    startedBy: value.started_by ?? undefined,
    completedBy: value.completed_by ?? undefined,
    startedAt: value.started_at,
    completedAt: value.completed_at ?? undefined,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

function mapRunDetailsRecord(record: unknown): RepositoryRunDetails {
  const value = record as {
    answers?: unknown[];
    attachments?: unknown[];
    markers?: unknown[];
    acknowledgements?: unknown[];
  };

  return {
    run: mapRunRecord(record),
    answers: (value.answers ?? []).map(mapAnswerRecord),
    attachments: (value.attachments ?? []).map(mapAttachmentRecord),
    markers: (value.markers ?? []).map(mapMarkerRecord),
    acknowledgements: (value.acknowledgements ?? []).map(mapAcknowledgementRecord),
  };
}

function mapAnswerRecord(record: unknown): ChecklistRunAnswer {
  const value = record as {
    id: string;
    tenant_id: string;
    run_id: string;
    component_id: string;
    value: unknown;
    metadata: JsonRecord;
    created_at: Date;
    updated_at: Date;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    runId: value.run_id,
    componentId: value.component_id,
    value: value.value,
    metadata: value.metadata,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  };
}

function mapAttachmentRecord(record: unknown): ChecklistAttachment {
  const value = record as {
    id: string;
    tenant_id: string;
    run_id: string;
    component_id: string;
    file_url: string;
    file_name: string | null;
    mime_type: string | null;
    size_bytes: number | null;
    metadata: JsonRecord;
    created_by: string | null;
    created_at: Date;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    runId: value.run_id,
    componentId: value.component_id,
    fileUrl: value.file_url,
    fileName: value.file_name ?? undefined,
    mimeType: value.mime_type ?? undefined,
    sizeBytes: value.size_bytes ?? undefined,
    metadata: value.metadata,
    createdBy: value.created_by ?? undefined,
    createdAt: value.created_at,
  };
}

function mapMarkerRecord(record: unknown): ChecklistMarker {
  const value = record as {
    id: string;
    tenant_id: string;
    run_id: string;
    component_id: string;
    x: number;
    y: number;
    marker_type: string;
    description: string | null;
    metadata: JsonRecord;
    created_by: string | null;
    created_at: Date;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    runId: value.run_id,
    componentId: value.component_id,
    x: value.x,
    y: value.y,
    markerType: value.marker_type,
    description: value.description ?? undefined,
    metadata: value.metadata,
    createdBy: value.created_by ?? undefined,
    createdAt: value.created_at,
  };
}

function mapAcknowledgementRecord(record: unknown): ChecklistAcknowledgement {
  const value = record as {
    id: string;
    tenant_id: string;
    run_id: string;
    acknowledged_by: string;
    message: string;
    observation: string | null;
    acknowledged_at: Date;
    metadata: JsonRecord;
  };

  return {
    id: value.id,
    tenantId: value.tenant_id,
    runId: value.run_id,
    acknowledgedBy: value.acknowledged_by,
    message: value.message,
    observation: value.observation ?? undefined,
    acknowledgedAt: value.acknowledged_at,
    metadata: value.metadata,
  };
}
