// B-PROV-MODELOS-PATIO — provisionamento dos 4 modelos de vistoria de pátio nas organizações.
// Função única, repetível, que nunca mexe no que a organização já tem.
import type { Prisma } from "@prisma/client";

import { EnterpriseAuditLogService } from "../core-saas/audit/audit-log.service.js";
import { AuditLogRepository } from "../core-saas/repositories/audit-log.repository.js";
import type { YardChecklistTemplateDefinition } from "./yard-checklist.catalog.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "./yard-checklist.catalog.js";
import type { YardVehicleInspectionType } from "./yard-checklist.types.js";
import { YARD_CHECKLIST_ROLES, YARD_VEHICLE_INSPECTION_TYPES } from "./yard-checklist.types.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { CHECKLIST_AUDIT_ACTIONS } from "./checklist.audit.js";

export const YARD_MODULE_KEY = "patios";

export function hasYardModule(modules: readonly string[] | null | undefined): boolean {
  if (!modules || modules.length === 0) return false;
  return normalizeModuleKeys(modules).includes(YARD_MODULE_KEY); // PROV-TEM-PATIO
}

export type YardProvisioningTrigger = "organization_created" | "module_enabled" | "backfill" | "seed";

export type YardProvisioningResult = {
  readonly created: readonly YardVehicleInspectionType[];
  readonly kept: readonly YardVehicleInspectionType[];
  readonly rulesCreated: number;
  readonly rulesKept: number;
};

export type YardProvisioner = (
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly actorUserId: string | null;
    readonly trigger: YardProvisioningTrigger;
    readonly publishAuditEvent?: boolean;
  },
) => Promise<YardProvisioningResult>;

export function buildYardTemplateRows(definition: YardChecklistTemplateDefinition) {
  return {
    template: {
      name: definition.name,
      description: "Modelo padrão versionado da vistoria de entrada e saída do pátio.",
      type: "custom" as const,
      status: "published" as const,
      version: 1,
      schema: { kind: "yard_inspection" as const, vehicleInspectionType: definition.vehicleInspectionType },
    },
    components: definition.components.map((component, orderIndex) => ({
      component_key: component.key,
      type: component.type,
      label: component.label,
      required: false,
      order_index: orderIndex,
      config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
      validation_rules: {},
      visibility_rules: {},
    })),
  };
}

async function assertTenantContext(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
  const ctx = await tx.$queryRawUnsafe<Array<{ current_setting: string | null }>>(
    `SELECT current_setting('app.current_tenant_id', true) AS current_setting`,
  );
  const actual = ctx[0]?.current_setting ?? null;
  if (actual !== tenantId) {
    const err = new Error("Contexto de tenant não confere com o tenantId informado") as Error & { code: string };
    err.code = "yard_provisioning_context_mismatch";
    throw err;
  }
} // PROV-CTX

async function lockTenantRow(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR UPDATE
  `;
  if (rows.length === 0) {
    const err = new Error("Organização não encontrada") as Error & { code: string };
    err.code = "yard_provisioning_tenant_not_found";
    throw err;
  }
} // PROV-TRAVA

async function templateExists(
  tx: Prisma.TransactionClient,
  tenantId: string,
  type: YardVehicleInspectionType,
): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ cnt: bigint }>>(
    `SELECT COUNT(*) AS cnt FROM checklist_templates
     WHERE tenant_id = $1::uuid
       AND schema->>'kind' = 'yard_inspection'
       AND schema->>'vehicleInspectionType' = $2 -- PROV-EXISTE-QUALQUER-ESTADO`,
    tenantId,
    type,
  );
  return Number(rows[0]!.cnt) > 0;
}

async function organizationRuleExists(
  tx: Prisma.TransactionClient,
  tenantId: string,
  type: YardVehicleInspectionType,
  role: string,
): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ cnt: bigint }>>(
    `SELECT COUNT(*) AS cnt FROM checklist_applicability_rules
     WHERE tenant_id = $1::uuid
       AND vehicle_inspection_type = $2
       AND role = $3
       AND is_active = true
       AND deleted_at IS NULL`,
    tenantId,
    type,
    role,
  );
  return Number(rows[0]!.cnt) > 0;
}

async function recordProvisioningTrail(
  tx: Prisma.TransactionClient,
  input: { tenantId: string; actorUserId: string | null; trigger: YardProvisioningTrigger; publishAuditEvent?: boolean },
  summary: { created: readonly YardVehicleInspectionType[]; rulesCreated: number; rulesKept: number; kept: readonly YardVehicleInspectionType[] },
): Promise<void> {
  const auditRepo = new AuditLogRepository(tx);
  const auditService = new EnterpriseAuditLogService(auditRepo, {
    publishEvent: input.publishAuditEvent ?? true,
  });
  await auditService.record({
    tenantId: input.tenantId,
    actorId: input.actorUserId,
    actorType: input.actorUserId ? "user" : "system",
    action: CHECKLIST_AUDIT_ACTIONS.yardDefaultsProvisioned,
    resourceType: "checklist_template",
    outcome: "success",
    severity: "info",
    metadata: {
      trigger: input.trigger,
      created_types: [...summary.created],
      kept_types: [...summary.kept],
      rules_created: summary.rulesCreated,
      rules_kept: summary.rulesKept,
    },
  });
} // PROV-TRILHA

export const provisionYardChecklistTemplates: YardProvisioner = async (tx, input) => {
  // 1. Contexto
  await assertTenantContext(tx, input.tenantId);

  // 2. Trava
  await lockTenantRow(tx, input.tenantId);

  const created: YardVehicleInspectionType[] = [];
  const kept: YardVehicleInspectionType[] = [];
  let rulesCreated = 0;
  let rulesKept = 0;

  // 3. Para cada tipo
  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    const type = definition.vehicleInspectionType;

    // Existe?
    const existing = await templateExists(tx, input.tenantId, type);
    if (existing) { kept.push(type); continue; } // PROV-NAO-TOCA

    // Não existe → cria modelo
    const rows = buildYardTemplateRows(definition);

    const template = await tx.checklistTemplate.create({
      data: {
        tenant_id: input.tenantId,
        name: rows.template.name,
        description: rows.template.description,
        type: rows.template.type,
        status: rows.template.status,
        version: rows.template.version,
        schema: rows.template.schema as Prisma.InputJsonObject,
        created_by: input.actorUserId,
        updated_by: input.actorUserId,
        published_at: new Date(),
      },
    });

    // Cria componentes
    const compData = rows.components.map((c) => ({
      tenant_id: input.tenantId,
      template_id: template.id,
      component_key: c.component_key,
      type: c.type,
      label: c.label,
      required: c.required,
      order_index: c.order_index,
      config: c.config as Prisma.InputJsonObject,
      validation_rules: c.validation_rules as Prisma.InputJsonObject,
      visibility_rules: c.visibility_rules as Prisma.InputJsonObject,
    }));
    await tx.checklistTemplateComponent.createMany({ data: compData });

    // Cria regras
    for (const role of YARD_CHECKLIST_ROLES) {
      if (await organizationRuleExists(tx, input.tenantId, type, role)) { rulesKept += 1; continue; } // PROV-REGRA-DA-ORG
      await tx.checklistApplicabilityRule.create({
        data: {
          tenant_id: input.tenantId,
          template_id: template.id,
          vehicle_inspection_type: type,
          role,
          is_active: true,
          notes: "Modelo padrão da vistoria de pátio por tipo de veículo.",
          created_by: input.actorUserId,
          updated_by: input.actorUserId,
        },
      });
      rulesCreated += 1;
    }

    created.push(type);
  }

  // 4. Trilha
  if (created.length > 0 || rulesCreated > 0) {
    await recordProvisioningTrail(tx, input, { created, kept, rulesCreated, rulesKept });
  }

  return { created, kept, rulesCreated, rulesKept };
};

// B-GRV-VEICULO-CUSTODIA-VIRADA (ERRATA CRÍTICA CX-0912, E-CX-02/E-CX-05; D-DONO-1812-RESPOSTAS-MANHA item 3) — as
// vistorias antigas do legado são importadas contra a VERSÃO 1 do modelo de pátio da própria organização, nunca contra a
// cópia corrente que o cliente ajustou (a edição do modelo é no lugar e pode remover componente). Por isso cada
// organização ganha, na primeira carga, 4 baselines OCULTOS e imutáveis (`archived`, fora das listas e da regra de
// aplicabilidade), montados do catálogo `YARD_CHECKLIST_TEMPLATE_DEFINITIONS`. Repetível: o que existe não é tocado; o
// índice único parcial `checklist_templates_legacy_yard_v1_key` é o árbitro de um baseline por organização e tipo.
export const LEGACY_YARD_BASELINE_SCHEMA_KIND = "yard_inspection_legacy_v1";

async function legacyBaselineExists(
  tx: Prisma.TransactionClient,
  tenantId: string,
  type: YardVehicleInspectionType,
): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ cnt: bigint }>>(
    `SELECT COUNT(*) AS cnt FROM checklist_templates
     WHERE tenant_id = $1::uuid
       AND schema->>'kind' = $2
       AND schema->>'legacyBaseline' = 'v1'
       AND schema->>'vehicleInspectionType' = $3`,
    tenantId,
    LEGACY_YARD_BASELINE_SCHEMA_KIND,
    type,
  );
  return Number(rows[0]!.cnt) > 0;
}

export async function ensureLegacyYardChecklistV1Templates(
  tx: Prisma.TransactionClient,
  input: { readonly tenantId: string; readonly actorUserId: string | null },
): Promise<{ readonly created: readonly YardVehicleInspectionType[]; readonly kept: readonly YardVehicleInspectionType[] }> {
  await assertTenantContext(tx, input.tenantId);
  await lockTenantRow(tx, input.tenantId);
  const created: YardVehicleInspectionType[] = [];
  const kept: YardVehicleInspectionType[] = [];
  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    const type = definition.vehicleInspectionType;
    if (await legacyBaselineExists(tx, input.tenantId, type)) {
      kept.push(type);
      continue;
    }
    const rows = buildYardTemplateRows(definition);
    const template = await tx.checklistTemplate.create({
      data: {
        tenant_id: input.tenantId,
        name: `${rows.template.name} (versão 1 do legado)`,
        description: "Versão 1 do modelo de pátio, guardada para as vistorias importadas do sistema antigo. Somente leitura.",
        type: rows.template.type,
        status: "archived",
        version: 1,
        schema: { kind: LEGACY_YARD_BASELINE_SCHEMA_KIND, vehicleInspectionType: type, legacyBaseline: "v1" },
        created_by: input.actorUserId,
        updated_by: input.actorUserId,
      },
    });
    await tx.checklistTemplateComponent.createMany({
      data: rows.components.map((c) => ({
        tenant_id: input.tenantId,
        template_id: template.id,
        component_key: c.component_key,
        type: c.type,
        label: c.label,
        required: c.required,
        order_index: c.order_index,
        config: c.config as Prisma.InputJsonObject,
        validation_rules: c.validation_rules as Prisma.InputJsonObject,
        visibility_rules: c.visibility_rules as Prisma.InputJsonObject,
      })),
    });
    created.push(type);
  }
  return { created, kept };
}
