// B-LEG-M02-15a — executor do projetor de vistorias históricas (E2.3-D3 a D9 com as trocas de E3.2).
// Aplica o planejador PURO de m02.ts contra o banco: TODA linha vira acervo + mapa; a pendência é
// explícita (D7) e a run histórica só nasce quando tudo está comprovado (D5), com o veículo resolvido
// para EXATAMENTE um processo de custódia pela porta declarada do LegacyRecordMap (D6).
// Escritas em fatias de no máximo LEGACY_M02_SLICE_SIZE linhas de origem, cada fatia numa transação
// `withTenantRls`; dentro da fatia, primeiro se lê os mapas existentes e só depois se escreve (D8).
// Repetir não duplica e converge para o mesmo estado; origem com conteúdo divergente falha fechado
// (E3.2-D3). A 15a não cria processo, veículo, modelo de pátio nem mapa de `veiculos`.

import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import {
  lockHistoricalAttachmentByOrigin,
  resolveHistoricalAttachmentOrigin,
} from "../../legacy-archive/historical-attachment-origin.js";
import { ensureLegacyYardChecklistV1Templates } from "../../checklists/yard-checklist.legacy-baseline.js";
import type { YardVehicleInspectionType } from "../../checklists/yard-checklist.types.js";
import { assertM02SliceReconciled, reconcileM02InspectionSlice, type M02ReconciliationRow } from "./m02.reconciliation.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueCode, LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import {
  LegacyImportError,
  type LegacyM02InspectionCounters,
  type ProjectLegacyM02InspectionsInput,
} from "../legacy-import.types.js";
import {
  LEGACY_M02_TABLE_SPECS,
  planLegacyM02Projection,
  type PlannedLegacyM02Issue,
  type PlannedLegacyM02Row,
} from "./m02.js";
import {
  episodesFromEvents,
  pickLegacyCustodyEpisodeAt,
  readLegacyCustodyEvents,
  type LegacyCustodyTimelineEvent,
} from "./legacy-custody-timeline.js";

/** D8 — máximo de linhas de origem por transação; os testes leem esta constante. */
export const LEGACY_M02_SLICE_SIZE = 50;

const VEHICLE_COLUMN_BY_TABLE: ReadonlyMap<string, string> = new Map(
  LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec.vehicleColumn]),
);

type YardTemplateRef = { readonly id: string; readonly version: number };

export async function applyLegacyM02Inspections(
  client: PrismaClient,
  tenantId: string,
  input: ProjectLegacyM02InspectionsInput,
): Promise<LegacyM02InspectionCounters> {
  // D2 — validação completa da entrada contra o catálogo ANTES de tocar o banco.
  const plan = planLegacyM02Projection({ snapshotDate: input.snapshotDate, tables: input.tables });

  // E3.2-D5 — exatamente um modelo de pátio publicado por tipo presente na entrada, antes de qualquer
  // escrita; zero ou mais de um falha fechado com o código do plano (é a prova de que a organização tem o pátio).
  // B-GRV-M02-15 (decisão do dono de 18/12, item 3) — a vistoria antiga responde contra a VERSÃO 1 do modelo da
  // própria organização: o baseline oculto materializado do catálogo, nunca a cópia corrente que o cliente ajustou.
  const typesPresent = [...new Set(plan.rows.map((row) => row.vehicleInspectionType))].sort();
  const templates = new Map<YardVehicleInspectionType, YardTemplateRef>();
  const componentsByType = new Map<YardVehicleInspectionType, ReadonlyMap<string, string>>();
  await withTenantRls(client, tenantId, async (tx) => {
    const published = await tx.checklistTemplate.findMany({
      where: {
        tenant_id: tenantId,
        status: "published",
        deleted_at: null,
        schema: { path: ["kind"], equals: "yard_inspection" },
      },
      select: { id: true, schema: true },
    });
    for (const type of typesPresent) {
      const matching = published.filter((template) => yardTemplateTypeOf(template.schema) === type);
      if (matching.length === 0) throw new Error(`legacy_m02_yard_template_missing:${type}`);
      if (matching.length > 1) throw new Error(`legacy_m02_yard_template_ambiguous:${type}`);
    }
    if (typesPresent.length === 0) return;
    await ensureLegacyYardChecklistV1Templates(tx, { tenantId, actorUserId: input.actorUserId ?? null });
    const baselines = await tx.checklistTemplate.findMany({
      where: {
        tenant_id: tenantId,
        deleted_at: null,
        schema: { path: ["kind"], equals: "yard_inspection_legacy_v1" },
      },
    });
    for (const type of typesPresent) {
      const matching = baselines.filter((template) => yardTemplateTypeOf(template.schema) === type);
      if (matching.length !== 1) throw new Error(`legacy_m02_yard_baseline_missing:${type}`);
      const template = matching[0]!;
      templates.set(type, { id: template.id, version: template.version });
      const components = await tx.checklistTemplateComponent.findMany({
        where: { tenant_id: tenantId, template_id: template.id },
      });
      componentsByType.set(
        type,
        new Map(components.map((component) => [component.component_key, component.id])),
      );
    }
  });

  // D5 — componente ausente para uma resposta candidata: erro antes de qualquer escrita.
  for (const row of plan.rows) {
    if (row.run === null) continue;
    const components = componentsByType.get(row.vehicleInspectionType);
    for (const answer of row.run.answers) {
      if (!components?.has(answer.componentKey)) {
        throw new Error(`legacy_m02_component_missing:${answer.componentKey}`);
      }
    }
  }

  let total = 0;
  let projected = 0;
  let held = 0;
  let excluded = 0;
  for (let start = 0; start < plan.rows.length; start += LEGACY_M02_SLICE_SIZE) {
    const slice = plan.rows.slice(start, start + LEGACY_M02_SLICE_SIZE);
    const counters = await withTenantRls(client, tenantId, async (tx) => {
      // Veículo excluído no sistema antigo: a marca vem do arquivo da própria organização.
      const excludedVehicles = await tx.historicalRecord.findMany({
        where: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: "veiculos",
          source_key: { in: [...new Set(slice.flatMap((row) => (row.vehicleSourceKey === null ? [] : [row.vehicleSourceKey])))] },
          payload: { path: ["ve_apagado"], equals: "S" },
        },
        select: { source_key: true },
      });
      const excludedVehicleKeys = new Set(excludedVehicles.map((vehicle) => vehicle.source_key));
      return applySlice(tx, tenantId, input, templates, componentsByType, slice, excludedVehicleKeys);
    });
    total += counters.total;
    projected += counters.projected;
    held += counters.held;
    excluded += counters.excluded;
  }
  return { total, projected, held, excluded };
}

function yardTemplateTypeOf(schema: Prisma.JsonValue): YardVehicleInspectionType | null {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return null;
  const value = (schema as Record<string, unknown>).vehicleInspectionType;
  return typeof value === "string" ? (value as YardVehicleInspectionType) : null;
}

async function applySlice(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM02InspectionsInput,
  templates: ReadonlyMap<YardVehicleInspectionType, YardTemplateRef>,
  componentsByType: ReadonlyMap<YardVehicleInspectionType, ReadonlyMap<string, string>>,
  slice: readonly PlannedLegacyM02Row[],
  excludedVehicleKeys: ReadonlySet<string>,
): Promise<LegacyM02InspectionCounters> {
  // D8 — ordem dentro da fatia: primeiro lê os mapas existentes das origens, só depois escreve.
  const existingMaps = new Map<string, { readonly id: string; readonly runId: string | null }>();
  if (slice.length > 0) {
    const found = await tx.legacyInspectionMap.findMany({
      where: {
        tenant_id: tenantId,
        source_system: input.sourceSystem,
        OR: slice.map((row) => ({ source_table: row.sourceTable, source_key: row.sourceKey })),
      },
    });
    for (const map of found) {
      existingMaps.set(originKey(map.source_table, map.source_key), { id: map.id, runId: map.run_id });
    }
  }

  let projected = 0;
  let held = 0;
  let excluded = 0;
  const expectedProcessByOrigin = new Map<string, string | null>();
  // B-GRV-M02-15 — a vistoria não grava evento: a linha do tempo do veículo é lida uma vez por fatia.
  const custodyEventsByVehicle = new Map<string, LegacyCustodyTimelineEvent[]>();
  for (const row of slice) {
    const existing = existingMaps.get(originKey(row.sourceTable, row.sourceKey)) ?? null;

    // D6 — veículo → EXATAMENTE um processo de custódia. B-GRV-M02-15 (decisão do dono de 17/12, item 3): com
    // eventos assinados do veículo na cadeia, a passagem é a que contém a DATA da vistoria; sem eventos, vale o mapa
    // declarado (a 15a não o cria), como antes.
    let process: { readonly id: string; readonly branchId: string | null; readonly yardId: string | null } | null = null;
    const extraIssues: PlannedLegacyM02Issue[] = [];
    if (row.run !== null && row.vehicleSourceKey !== null) {
      const vehicleColumn = VEHICLE_COLUMN_BY_TABLE.get(row.sourceTable)!;
      let custodyEvents = custodyEventsByVehicle.get(row.vehicleSourceKey);
      if (custodyEvents === undefined) {
        custodyEvents = await readLegacyCustodyEvents(tx, tenantId, input.sourceSystem, row.vehicleSourceKey);
        custodyEventsByVehicle.set(row.vehicleSourceKey, custodyEvents);
      }
      let targetIds: string[] = [];
      let ambiguous = false;
      if (custodyEvents.length > 0) {
        const picked = pickLegacyCustodyEpisodeAt(episodesFromEvents(custodyEvents), new Date(row.run.startedAt));
        if (picked.kind === "one") targetIds = [picked.episode.processId];
        ambiguous = picked.kind === "ambiguous";
      } else {
        const destinations = await tx.legacyRecordMap.findMany({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: "veiculos",
            source_key: row.vehicleSourceKey,
            target_model: "ImpoundProcess",
          },
        });
        targetIds = [...new Set(destinations.map((destination) => destination.target_id))];
        ambiguous = targetIds.length > 1;
      }
      if (targetIds.length === 1) {
        const resolved = await tx.impoundProcess.findFirst({
          where: { tenant_id: tenantId, id: targetIds[0] },
          select: { id: true, branch_id: true, yard_id: true },
        });
        if (resolved && (!input.requireProvenYard || resolved.yard_id)) {
          process = { id: resolved.id, branchId: resolved.branch_id, yardId: resolved.yard_id };
        }
      }
      if (process === null) {
        extraIssues.push({
          code: "ORPHAN_PARENT",
          column: vehicleColumn,
          issueClass: ambiguous ? "ambiguous_destination" : "no_unique_destination",
        });
      }
    }
    expectedProcessByOrigin.set(originKey(row.sourceTable, row.sourceKey), process?.id ?? null);

    // E3.2-D3 — o original inteiro vai ao acervo SEMPRE (upsert pela origem), e a conferência de
    // identidade roda para toda linha, em toda execução, antes de o D8 decidir pular.
    const record = await archiveRow(tx, tenantId, input, row, process?.branchId ?? null);

    // 15b-fix — liga o registro M02 de custódia aberta ao pátio do processo (base do escopo de pátio do acervo).
    if (process !== null && process.yardId !== null) {
      await upsertLegacyM02RecordYardLink(tx, tenantId, record.id, process.yardId, input.importBatchId);
    }

    // E3.2-D3 — anexo pendente por coluna de assinatura preenchida: UMA linha por origem (R5), pela porta única
    // de `historical_attachments`. Repetir ou voltar a passar pela 15b não duplica (o índice único é o árbitro).
    // Sem chave de armazenamento e sem hash; os bytes são da 15b, que completa a MESMA linha.
    for (const column of row.signatureColumns) {
      const signatureOrigin = await resolveHistoricalAttachmentOrigin(tx, tenantId, {
        historicalRecordId: record.id,
        sourceSystem: input.sourceSystem,
        sourceTable: row.sourceTable,
        sourceKey: row.sourceKey,
        sourceColumn: column,
        kind: "legacy_base64",
      });
      const signatureSeed = {
        historicalRecordId: record.id,
        processId: process?.id,
        stage: null,
        position: null,
        status: "pending_ingestion",
        kind: "legacy_base64",
        manifestRef: null,
        importBatchId: input.importBatchId,
        actorUserId: input.actorUserId ?? null,
        contentType: null,
      };
      await lockHistoricalAttachmentByOrigin(tx, signatureOrigin, signatureSeed);
    }

    // B-GRV-CARGA-EXCLUIDOS (CA-20): sem processo porque o veículo foi excluído no antigo → só arquivo, sem pendência.
    let ofExcludedVehicle = false;
    if (process === null && row.vehicleSourceKey !== null) {
      if (excludedVehicleKeys.has(row.vehicleSourceKey)) {
        ofExcludedVehicle = true;
      }
    }

    if (existing?.runId) {
      // D8 — origem com run: pula; o estado continua "projetada" (igual na 1ª execução e no replay).
      projected += 1;
      continue;
    }

    let runId: string | null = null;
    if (row.run !== null && process !== null) {
      // D5 — run histórica somente leitura: completed, papel pelo sentido, instante pela régua do M01.
      const template = templates.get(row.vehicleInspectionType)!;
      const components = componentsByType.get(row.vehicleInspectionType)!;
      const run = await tx.checklistRun.create({
        data: {
          tenant_id: tenantId,
          template_id: template.id,
          template_version: template.version,
          role: row.run.role,
          status: "completed",
          related_entity_type: "impound_process",
          related_entity_id: process.id,
          started_at: new Date(row.run.startedAt),
          completed_at: new Date(row.run.completedAt),
          started_by: input.actorUserId ?? null,
          completed_by: input.actorUserId ?? null,
        },
      });
      if (row.run.answers.length > 0) {
        await tx.checklistRunAnswer.createMany({
          data: row.run.answers.map((answer) => ({
            tenant_id: tenantId,
            run_id: run.id,
            component_id: components.get(answer.componentKey)!,
            value: answer.value,
            metadata: {
              source: "legacy_import",
              source_table: row.sourceTable,
              source_key: row.sourceKey,
              epoch: row.epoch,
            },
          })),
        });
      }
      await tx.impoundProcessChecklistLink.create({
        data: {
          tenant_id: tenantId,
          process_id: process.id,
          checklist_run_id: run.id,
          link_source: "AUTO",
          created_by: input.actorUserId ?? null,
        },
      });
      runId = run.id;
    }

    // D4 — mapa para toda linha: um por origem, sempre apontando para o acervo; `run_id` só com run.
    // A única atualização permitida num mapa existente é preencher o `run_id` quando a run nasce (D8).
    if (existing) {
      if (runId !== null) {
        await tx.legacyInspectionMap.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: existing.id } },
          data: { run_id: runId, updated_by: input.actorUserId ?? null },
        });
      }
    } else {
      await tx.legacyInspectionMap.create({
        data: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: row.sourceTable,
          source_key: row.sourceKey,
          historical_record_id: record.id,
          run_id: runId,
          epoch: row.epoch,
          vehicle_kind: row.vehicleInspectionType,
          direction: row.direction,
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
      // D7/D8 — pendência explícita só quando a origem é encontrada pela primeira vez. O motivo cita a
      // coluna e a classe do problema, nunca texto livre da linha. B-GRV-LEGADO-CONTEUDO (E1-03, supera o
      // D7 da 15a no ponto da razão): se a mesma pendência já existe no lote (retomada reusa o MESMO lote),
      // a razão nova é incorporada sem apagar a primeira; pendência já decidida não muda e a razão nova
      // fica só no histórico (D-DONO-1812-RESPOSTAS-1045 item 2).
      for (const issue of ofExcludedVehicle ? [] : mergeIssuesByCode(input.sourceSystem, row, extraIssues)) {
        await upsertLegacyImportIssuePreservingReasons(tx, {
          tenantId,
          importBatchId: input.importBatchId,
          issue,
          actorUserId: input.actorUserId ?? null,
        });
      }
    }

    if (runId !== null) projected += 1;
    else if (ofExcludedVehicle) excluded += 1;
    else held += 1;
  }
  const inspectionReport = await readInspectionParity(tx, tenantId, input, componentsByType, slice, expectedProcessByOrigin);
  assertM02SliceReconciled(inspectionReport);
  return { total: slice.length, projected, held, excluded };
}

async function readInspectionParity(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM02InspectionsInput,
  componentsByType: ReadonlyMap<YardVehicleInspectionType, ReadonlyMap<string, string>>,
  slice: readonly PlannedLegacyM02Row[],
  expectedProcessByOrigin: ReadonlyMap<string, string | null>,
) {
  const expected: M02ReconciliationRow[] = [];
  const observed: M02ReconciliationRow[] = [];
  if (slice.length === 0) return [];
  const origins = slice.map((row) => ({ source_table: row.sourceTable, source_key: row.sourceKey }));
  const records = await tx.historicalRecord.findMany({ where: { tenant_id: tenantId, OR: origins } });
  const maps = await tx.legacyInspectionMap.findMany({ where: {
    tenant_id: tenantId, source_system: input.sourceSystem, OR: origins,
  } });
  const recordByOrigin = new Map(records.map((record) => [originKey(record.source_table, record.source_key), record]));
  const mapByOrigin = new Map(maps.map((map) => [originKey(map.source_table, map.source_key), map]));
  const runIds = maps.flatMap((map) => map.run_id ? [map.run_id] : []);
  const runs = runIds.length ? await tx.checklistRun.findMany({ where: { tenant_id: tenantId, id: { in: runIds } } }) : [];
  const answers = runIds.length ? await tx.checklistRunAnswer.findMany({ where: { tenant_id: tenantId, run_id: { in: runIds } } }) : [];
  const links = runIds.length ? await tx.impoundProcessChecklistLink.findMany({ where: { tenant_id: tenantId, checklist_run_id: { in: runIds } } }) : [];
  const recordIds = records.map((record) => record.id);
  const signatures = recordIds.length ? await tx.historicalAttachment.findMany({ where: {
    tenant_id: tenantId, historical_record_id: { in: recordIds },
  } }) : [];
  const runById = new Map(runs.map((run) => [run.id, run]));
  const linkByRunId = new Map(links.map((link) => [link.checklist_run_id, link]));
  for (const row of slice) {
    const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, row.sourceTable, row.sourceKey);
    const record = recordByOrigin.get(originKey(row.sourceTable, row.sourceKey)) ?? null;
    const map = mapByOrigin.get(originKey(row.sourceTable, row.sourceKey)) ?? null;
    const processId = expectedProcessByOrigin.get(originKey(row.sourceTable, row.sourceKey)) ?? null;
    const shouldHaveRun = row.run !== null && processId !== null;
    const run = map?.run_id ? runById.get(map.run_id) ?? null : null;
    const rowAnswers = run ? answers.filter((answer) => answer.run_id === run.id) : [];
    const link = run ? linkByRunId.get(run.id) ?? null : null;
    const rowSignatures = record ? signatures.filter((signature) => signature.historical_record_id === record.id) : [];
    const expectedFields: Record<string, unknown> = {
      ...row.payload,
      "record.present": true,
      "record.integrity_sha256": row.integritySha256,
      "record.source_system": input.sourceSystem,
      "record.payload_schema_version": `${row.sourceTable}@1`,
      "map.present": true,
      "map.historical_record_id": record?.id ?? null,
      "map.epoch": row.epoch,
      "map.direction": row.direction,
      "map.vehicle_kind": row.vehicleInspectionType,
      "run.present": shouldHaveRun,
    };
    const actualFields: Record<string, unknown> = {
      ...(record?.payload && typeof record.payload === "object" && !Array.isArray(record.payload) ? record.payload as Record<string, unknown> : {}),
      "record.present": record !== null,
      "record.integrity_sha256": record?.integrity_sha256 ?? null,
      "record.source_system": record?.source_system ?? null,
      "record.payload_schema_version": record?.payload_schema_version ?? null,
      "map.present": map !== null,
      "map.historical_record_id": map?.historical_record_id ?? null,
      "map.epoch": map?.epoch ?? null,
      "map.direction": map?.direction ?? null,
      "map.vehicle_kind": map?.vehicle_kind ?? null,
      "run.present": run !== null,
    };
    if (shouldHaveRun && row.run) {
      expectedFields["run.role"] = row.run.role;
      expectedFields["run.status"] = "completed";
      expectedFields["run.started_at"] = row.run.startedAt;
      expectedFields["run.completed_at"] = row.run.completedAt;
      expectedFields["run.process_id"] = processId;
      expectedFields["run.answer_count"] = row.run.answers.length;
      actualFields["run.role"] = run?.role ?? null;
      actualFields["run.status"] = run?.status ?? null;
      actualFields["run.started_at"] = run?.started_at?.toISOString() ?? null;
      actualFields["run.completed_at"] = run?.completed_at?.toISOString() ?? null;
      actualFields["run.process_id"] = link?.process_id ?? null;
      actualFields["run.answer_count"] = rowAnswers.length;
      for (const answer of row.run.answers) {
        const componentId = componentsByType.get(row.vehicleInspectionType)?.get(answer.componentKey);
        const key = `answer.${answer.componentKey}`;
        expectedFields[key] = answer.value;
        actualFields[key] = rowAnswers.find((item) => item.component_id === componentId)?.value ?? null;
      }
    }
    for (const column of row.signatureColumns) {
      const key = `signature.${column}`;
      expectedFields[key] = true;
      actualFields[key] = rowSignatures.some((item) => item.source_column === column);
    }
    expected.push({ sourceTable: row.sourceTable, sourceKeyRef, fields: expectedFields });
    observed.push({ sourceTable: row.sourceTable, sourceKeyRef, fields: actualFields });
  }
  return reconcileM02InspectionSlice(expected, observed);
}

async function upsertLegacyM02RecordYardLink(
  tx: Prisma.TransactionClient,
  tenantId: string,
  recordId: string,
  yardId: string,
  importBatchId: string,
): Promise<void> {
  await tx.historicalLink.upsert({
    where: {
      tenant_id_historical_record_id_target_entity_type_target_entity_id_relation: {
        tenant_id: tenantId,
        historical_record_id: recordId,
        target_entity_type: "Yard",
        target_entity_id: yardId,
        relation: "record_yard",
      },
    },
    create: {
      tenant_id: tenantId,
      historical_record_id: recordId,
      target_entity_type: "Yard",
      target_entity_id: yardId,
      relation: "record_yard",
      match_confidence: "exact",
      import_batch_id: importBatchId,
    },
    update: { import_batch_id: importBatchId },
  });
}

async function archiveRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM02InspectionsInput,
  row: PlannedLegacyM02Row,
  branchId: string | null,
) {
  const saved = await tx.historicalRecord.upsert({
    where: {
      tenant_id_source_table_source_key: {
        tenant_id: tenantId,
        source_table: row.sourceTable,
        source_key: row.sourceKey,
      },
    },
    create: {
      tenant_id: tenantId,
      source_system: input.sourceSystem,
      source_table: row.sourceTable,
      source_key: row.sourceKey,
      record_class: "historical",
      // D3 — `undetermined` sem data válida; a data civil válida vale mesmo com a linha em espera.
      period_state: row.businessDate === null ? "undetermined" : "historical",
      branch_id: branchId,
      business_date: row.businessDate === null ? null : new Date(`${row.businessDate}T00:00:00.000Z`),
      payload: row.payload as Prisma.InputJsonObject,
      payload_schema_version: `${row.sourceTable}@1`,
      integrity_sha256: row.integritySha256,
      import_batch_id: input.importBatchId,
      created_by: input.actorUserId ?? null,
      updated_by: input.actorUserId ?? null,
    },
    update: {},
  });
  // E3.2-D3 — origem divergente falha fechado: nada é sobrescrito e a fatia inteira recua.
  if (saved.integrity_sha256 !== row.integritySha256 || saved.source_system !== input.sourceSystem) {
    throw new LegacyImportError(
      "legacy_import_checkpoint_identity_mismatch",
      `source_record_changed:${row.sourceTable}:${row.sourceKey}`,
    );
  }
  return saved;
}

function originKey(sourceTable: string, sourceKey: string): string {
  return `${sourceTable}\n${sourceKey}`;
}

function mergeIssuesByCode(
  sourceSystem: string,
  row: PlannedLegacyM02Row,
  extraIssues: readonly PlannedLegacyM02Issue[],
): readonly LegacyImportIssueDraft[] {
  const reasonsByCode = new Map<LegacyImportIssueCode, string[]>();
  for (const issue of [...row.issues, ...extraIssues]) {
    const reasons = reasonsByCode.get(issue.code) ?? [];
    reasons.push(`${issue.column}:${issue.issueClass}`);
    reasonsByCode.set(issue.code, reasons);
  }
  const sourceKeyRef = legacyIssueKeyRef(sourceSystem, row.sourceTable, row.sourceKey);
  return [...reasonsByCode.entries()].map(([issueCode, reasons]) => ({
    sourceTable: row.sourceTable,
    sourceKeyRef,
    issueCode,
    severity: "review" as const,
    reason: reasons.join(";"),
  }));
}
