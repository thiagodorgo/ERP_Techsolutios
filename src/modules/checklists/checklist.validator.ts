import { CHECKLIST_APPLICABILITY_ROLES } from "./applicability/checklist-applicability.types.js";
import { YARD_VEHICLE_INSPECTION_TYPES } from "./yard-checklist.types.js";
import { z } from "zod";

import {
  CHECKLIST_COMPONENT_TYPES,
  CHECKLIST_RUN_STATUSES,
  CHECKLIST_STATUSES,
  CHECKLIST_TYPES,
  type ChecklistComponentType,
  type ChecklistRunStatus,
  type ChecklistStatus,
  type ChecklistType,
  type JsonRecord,
} from "./checklist.types.js";

const jsonRecordSchema = z
  .record(z.unknown())
  .default({})
  .transform((value) => value as JsonRecord);

const checklistTypeSchema = z.enum(CHECKLIST_TYPES);
const checklistStatusSchema = z.enum(CHECKLIST_STATUSES);
const collectionJustificationSchema = z.string().trim().min(5).max(500);
const checklistRunStatusSchema = z.enum(CHECKLIST_RUN_STATUSES);
const componentTypeSchema = z.enum(CHECKLIST_COMPONENT_TYPES);

const componentSchema = z
  .object({
    componentKey: z.string().trim().min(1).optional(),
    type: componentTypeSchema,
    label: z.string().trim().min(1),
    required: z.boolean().default(false),
    orderIndex: z.number().int().nonnegative().optional(),
    config: jsonRecordSchema,
    validationRules: jsonRecordSchema,
    visibilityRules: jsonRecordSchema,
  })
  // CHECKLIST P1 PR-01 — validacao POR-TIPO: escolha (single/multi) exige `config.options` como lista NAO-VAZIA de
  // strings nao-vazias; senao o componente e inauthoravel/irrenderizavel no mobile. Outros tipos: config livre (JSON).
  .superRefine((component, ctx) => {
    if (component.type !== "single_choice" && component.type !== "multi_choice") return;
    const options = (component.config as Record<string, unknown>).options;
    const valid = Array.isArray(options) && options.length > 0 && options.every((opt) => typeof opt === "string" && opt.trim().length > 0);
    if (!valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["config", "options"],
        message: "Componente de escolha exige config.options como lista nao-vazia de textos.",
      });
    }
  });

const updateComponentSchema = componentSchema.and(z.object({
  componentKey: z.string().trim().min(1),
}));

const expectedUpdatedAtSchema = z.string().datetime({ offset: true }).transform((value) => new Date(value));

export type ChecklistComponentInput = {
  readonly componentKey?: string;
  readonly type: ChecklistComponentType;
  readonly label: string;
  readonly required: boolean;
  readonly orderIndex?: number;
  readonly config: JsonRecord;
  readonly validationRules: JsonRecord;
  readonly visibilityRules: JsonRecord;
};

export type CreateChecklistTemplateInput = {
  readonly name: string;
  readonly description?: string;
  readonly type: ChecklistType;
  readonly schema: JsonRecord;
  readonly components: readonly ChecklistComponentInput[];
};

export type UpdateChecklistTemplateInput = {
  readonly expectedUpdatedAt: Date;
  readonly name?: string;
  readonly description?: string | null;
  // CHECKLIST P1 PR-02c (P-CHK-PATCH-SEM-TYPE) — `type` passa a ser aceito no PATCH. Antes o
  // `z.object` do parser o DESCARTAVA em silencio e nenhum dos dois repositorios gravava a coluna:
  // qualquer UI que oferecesse a troca de tipo mentia (o usuario escolhia, salvava, e o valor
  // voltava ao anterior). A coluna `type` ja existe em `checklist_templates` — sem migration.
  readonly type?: ChecklistType;
  readonly status?: ChecklistStatus;
  readonly schema?: JsonRecord;
  readonly components?: readonly ChecklistComponentInput[];
};

export type CreateChecklistRunInput = {
  readonly checklistId: string;
  readonly relatedEntityType?: string;
  readonly relatedEntityId?: string;
  // P0a — quando presente, amarra a run ao `local_run_id` do mobile para idempotência DURÁVEL do replay de
  // `checklist.run_create` (unique [tenant_id, client_run_key]). Ausente no caminho REST/web (parser não o lê).
  readonly clientRunKey?: string;
  readonly collectionStartActionId?: string;
  // d15colsrv (F2) — justificativa da vistoria de COLEÇÃO/ENTREGA aberta pela web. Só no INSERT do rascunho
  // manual (nunca via PATCH). Ausente na criação por despacho/sync de campo.
  readonly collectionJustification?: string;
  readonly answers: readonly UpsertChecklistAnswerInput[];
};

export type CreateCollectionJustificationInput = {
  readonly reason: string;
};

export type UpdateChecklistRunInput = {
  readonly status?: ChecklistRunStatus;
  readonly answers: readonly UpsertChecklistAnswerInput[];
  readonly answerChannel?: "web" | "sync";
};

export type UpsertChecklistAnswerInput = {
  readonly componentId: string;
  readonly value: unknown;
  readonly metadata: JsonRecord;
  readonly expectedVersion?: string | null;
};

export type CreateChecklistAttachmentInput = {
  readonly componentId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly metadata: JsonRecord;
};

export type CreateChecklistMarkerInput = {
  readonly componentId: string;
  readonly x: number;
  readonly y: number;
  readonly markerType: string;
  readonly description?: string;
  readonly metadata: JsonRecord;
};

export type CompleteChecklistRunInput = {
  readonly hasDivergence: boolean;
  readonly observation?: string;
};

export type RegisterDivergenceInput = {
  readonly observation: string;
  readonly componentId: string;
  // P0a — fileUrl passa a ser OPCIONAL. O caminho REST (parseRegisterDivergenceDto) continua EXIGINDO-o, então
  // o comportamento web/existente não muda. Só o sync do mobile registra divergência SEM arquivo (payload é
  // componente + observação; a foto, quando houver, sobe pelo multipart). Sem fileUrl, registerDivergence pula
  // a criação de anexo (nada de "anexo fantasma") e apenas marca a divergência (transição pending_ack + auditoria).
  readonly fileUrl?: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly metadata: JsonRecord;
};

// CHECKLIST P1 PR-03 — reabrir vistoria concluída EXIGE motivo declarado. É o que a auditoria mostra depois
// ("por que a prova foi reaberta"); sem ele a reabertura vira ato anônimo sobre documento assinado.
//
// B-LEG-M02-10a — `clientActionId` é a chave de idempotência DURÁVEL do ato de reabrir (A-04). É OPCIONAL:
// a rota é anterior a ela, e quem não a manda continua reabrindo normalmente, protegido pelo unique
// `(tenant_id, reopened_from_run_id)`. Quando vem, repetir a mesma chave com o mesmo pedido devolve a mesma
// versão, em vez de cair no 409 de dupla reabertura — que significa "outra pessoa já reabriu", não "você já
// reabriu esta mesma intenção".
export type ReopenChecklistRunInput = {
  readonly reason: string;
  readonly clientActionId?: string;
};

export type CreateChecklistAcknowledgementInput = {
  readonly message: string;
  readonly observation?: string;
  readonly metadata: JsonRecord;
};

export function parseCreateChecklistTemplateDto(body: Record<string, unknown>): CreateChecklistTemplateInput {
  const parsed = z.object({
    name: z.string().trim().min(1),
    description: z.string().trim().min(1).optional(),
    type: checklistTypeSchema,
    schema: jsonRecordSchema,
    components: z.array(componentSchema).min(1),
  }).parse(body);

  return {
    ...parsed,
    components: normalizeComponents(parsed.components),
  };
}

export function parseUpdateChecklistTemplateDto(body: Record<string, unknown>): UpdateChecklistTemplateInput {
  const parsed = z.object({
    expectedUpdatedAt: expectedUpdatedAtSchema,
    name: z.string().trim().min(1).optional(),
    description: z.union([z.string().trim().min(1), z.null()]).optional(),
    // PR-02c — mesmo enum do create (tipo invalido continua 400; ausente continua no-op).
    type: checklistTypeSchema.optional(),
    status: checklistStatusSchema.optional(),
    schema: jsonRecordSchema.optional(),
    components: z.array(updateComponentSchema).min(1).optional(),
  }).parse(body);

  return {
    ...parsed,
    ...(parsed.components ? { components: normalizeComponents(parsed.components) } : {}),
  };
}

export function parseExpectedUpdatedAtDto(body: Record<string, unknown>): Date {
  return z.object({ expectedUpdatedAt: expectedUpdatedAtSchema }).parse(body).expectedUpdatedAt;
}

export function parseExpectedUpdatedAtQuery(query: Record<string, unknown>): Date {
  return z.object({ expectedUpdatedAt: expectedUpdatedAtSchema }).parse(query).expectedUpdatedAt;
}

export function parseCreateChecklistRunDto(body: Record<string, unknown>): CreateChecklistRunInput {
  return z.object({
    checklistId: z.string().trim().min(1).optional(),
    templateId: z.string().trim().min(1).optional(),
    workOrderId: z.string().trim().optional(),
    relatedEntityType: z.string().trim().min(1).optional(),
    relatedEntityId: z.string().trim().min(1).optional(),
    // d15colsrv (F2) — justificativa opcional no INSERT manual da vistoria de coleta/entrega pela web.
    collectionJustification: collectionJustificationSchema.optional(),
    clientActionId: z.string().uuid().optional(),
    answers: z.array(answerSchema).default([]),
  }).transform((value, context) => {
    const checklistId = value.checklistId ?? value.templateId;

    if (!checklistId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["checklistId"],
        message: "checklistId is required.",
      });
      return z.NEVER;
    }

    const workOrderId = value.workOrderId && value.workOrderId.length > 0 ? value.workOrderId : undefined;

    return {
      checklistId,
      relatedEntityType: value.relatedEntityType ?? (workOrderId ? "work_order" : undefined),
      relatedEntityId: value.relatedEntityId ?? workOrderId,
      collectionJustification: value.collectionJustification,
      collectionStartActionId: value.clientActionId,
      answers: value.answers,
    };
  }).parse(body);
}

export function parseCreateCollectionJustificationDto(body: Record<string, unknown>): CreateCollectionJustificationInput {
  return z.object({
    reason: collectionJustificationSchema,
  }).parse(body);
}

export function parseUpdateChecklistRunDto(body: Record<string, unknown>): UpdateChecklistRunInput {
  return z.object({
    status: checklistRunStatusSchema.optional(),
    answers: z.array(answerSchema).default([]),
  }).parse(body);
}

export function parseCreateChecklistAttachmentDto(body: Record<string, unknown>): CreateChecklistAttachmentInput {
  return z.object({
    componentId: z.string().trim().min(1),
    fileUrl: z.string().trim().min(1),
    fileName: z.string().trim().min(1).optional(),
    mimeType: z.string().trim().min(1).optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
    metadata: jsonRecordSchema,
  }).parse(body);
}

export function parseCreateChecklistMarkerDto(body: Record<string, unknown>): CreateChecklistMarkerInput {
  return z.object({
    componentId: z.string().trim().min(1),
    x: z.number(),
    y: z.number(),
    markerType: z.string().trim().min(1),
    description: z.string().trim().min(1).optional(),
    metadata: jsonRecordSchema,
  }).parse(body);
}

export function parseCompleteChecklistRunDto(body: Record<string, unknown>): CompleteChecklistRunInput {
  return z.object({
    hasDivergence: z.boolean().default(false),
    observation: z.string().trim().min(1).optional(),
  }).parse(body);
}

export function parseRegisterDivergenceDto(body: Record<string, unknown>): RegisterDivergenceInput {
  return z.object({
    observation: z.string().trim().min(1),
    componentId: z.string().trim().min(1),
    fileUrl: z.string().trim().min(1),
    fileName: z.string().trim().min(1).optional(),
    mimeType: z.string().trim().min(1).optional(),
    metadata: jsonRecordSchema,
  }).parse(body);
}

// B-LEG-M02-10a — teto do `client_action_id` da reabertura. É o MESMO teto do `client_action_id` da vistoria
// de pátio (`YARD_CLIENT_ACTION_ID_MAX_LENGTH`, em impound.checklist-link.service.ts) e do CHECK
// `checklist_reopen_actions_action_chk` da migração 20261208011500: REST, sync do pátio e banco recusam no
// mesmo comprimento, para a chave não ser válida numa porta e inválida na outra.
const REOPEN_CLIENT_ACTION_ID_MAX_LENGTH = 128;

export function parseReopenChecklistRunDto(body: Record<string, unknown>): ReopenChecklistRunInput {
  const parsed = z.object({
    // Mínimo de 5 caracteres: "ok"/"x" não é justificativa. Teto de 500 evita despejo de texto na auditoria.
    reason: z.string().trim().min(5).max(500),
    // B-LEG-M02-10a — chave de idempotência do ato. O campo é opcional, mas, SE vier, tem de ser uma chave de
    // verdade: vazia ou só espaço é 400, não "ausente". O cliente que não tem chave omite o campo, que é
    // exatamente o que o reenvio da vistoria de pátio exige (`client_action_id_required`). Snake_case na
    // porta e camelCase para dentro: a mesma convenção dos outros parsers deste arquivo.
    client_action_id: z.string().trim().min(1).max(REOPEN_CLIENT_ACTION_ID_MAX_LENGTH).optional(),
  }).parse(body);

  return {
    reason: parsed.reason,
    ...(parsed.client_action_id ? { clientActionId: parsed.client_action_id } : {}),
  };
}

export function parseCreateChecklistAcknowledgementDto(body: Record<string, unknown>): CreateChecklistAcknowledgementInput {
  return z.object({
    message: z.string().trim().min(1),
    observation: z.string().trim().min(1).optional(),
    metadata: jsonRecordSchema,
  }).parse(body);
}

const answerValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.unknown()),
]);

const answerSchema = z.object({
  componentId: z.string().trim().min(1),
  value: answerValueSchema,
  metadata: jsonRecordSchema,
  expectedVersion: z.string().datetime().nullable().optional(),
});

function normalizeComponents(
  components: readonly z.infer<typeof componentSchema>[],
): ChecklistComponentInput[] {
  return components.map((component, index) => ({
    ...component,
    componentKey: component.componentKey ?? `${component.type}_${index + 1}`,
    orderIndex: component.orderIndex ?? index,
  }));
}

const applicabilityShape = {
  role: z.enum(CHECKLIST_APPLICABILITY_ROLES).optional(),
  vehicleInspectionType: z.enum(YARD_VEHICLE_INSPECTION_TYPES).optional(),
  yardId: z.string().uuid().optional(),
  serviceType: z.string().trim().min(1).optional(),
  serviceCatalogId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
};

/** Regras declaradas junto da publicação. Ausente = nenhuma (vale o que o modelo já tem). */
export function parsePublishApplicabilityDto(body: Record<string, unknown>) {
  return z.object({ applicability: z.array(z.object(applicabilityShape)).max(100).default([]) }).parse(body).applicability;
}

export function parseCreateApplicabilityRuleDto(body: Record<string, unknown>) {
  return z.object({ ...applicabilityShape, templateId: z.string().uuid().optional() }).parse(body);
}

export function parseUpdateApplicabilityRuleDto(body: Record<string, unknown>) {
  return z
    .object({
      role: z.enum(CHECKLIST_APPLICABILITY_ROLES).optional(),
      vehicleInspectionType: z.enum(YARD_VEHICLE_INSPECTION_TYPES).nullable().optional(),
      yardId: z.string().uuid().nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .parse(body);
}

export function parseApplicabilityFilter(query: Record<string, unknown>) {
  return z
    .object({ yardId: z.string().uuid().optional(), vehicleInspectionType: z.enum(YARD_VEHICLE_INSPECTION_TYPES).optional() })
    .parse(query);
}
