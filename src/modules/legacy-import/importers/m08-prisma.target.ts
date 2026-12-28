import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { lockPartyTx } from "../../../database/party-lock.js";
import type { AuthenticatedActor } from "../../auth/types/auth.types.js";
import {
  applyLegacyM08ProcessLinks, LEGACY_M08_SLICE_SIZE, partitionRowsByOrganization, planLegacyM08ProcessLinkFiches,
  type ApplyLegacyM08ProcessLinksResult, type M08ProjectionTarget, type M08ProjectionTargetTx,
} from "./m08.import.js";
import { indexLegacyM08Vehicles, LEGACY_M08_TABLES, type PlannedParty } from "./m08.js";
import { isLegacyRowDeleted } from "../contracts/legacy-deletion-marks.js";
import { lockAndAssertLegacyImportLease } from "../legacy-import-lease.js";
import { assertNoStaleLegacyArchiveVersion } from "../legacy-archive-version-gate.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "../legacy-import-issues.service.js";
import { LegacyImportError, type LegacyImportLeaseIdentity, type LegacyM01LinkPlan, type ProjectLegacyM08PeopleInput } from "../legacy-import.types.js";
import { assertM03RecordImage, completeM03Record } from "./m03-physical-record.js";
import { LegacyM03RowChangedError } from "./m03.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../../core-saas/access-scope/user-access-scope.js";

export type M08PartyWrite = {
  readonly kind: string;
  readonly displayName: string;
  readonly documentType: string;
  readonly documentKey: string | null;
  readonly documentCountry?: string | null;
  readonly identityConfidence: string;
};

export type M08TableContext = {
  readonly branchId?: string | null;
  readonly yardId?: string | null;
};

export type M08AtomicWriter = {
  ensureParty(input: M08PartyWrite): Promise<{ readonly id: string; readonly created: boolean }>;
  createContact(data: Prisma.PartyContactUncheckedCreateInput): Promise<string>;
  createDocument(data: Prisma.PartyDocumentUncheckedCreateInput): Promise<string>;
  createKind(data: Prisma.PartyKindUncheckedCreateInput): Promise<string>;
  createRole(data: Prisma.ProcessPartyRoleUncheckedCreateInput): Promise<string>;
  createHistoricalRecord(data: Prisma.HistoricalRecordUncheckedCreateInput): Promise<string>;
  createRecordMap(data: Prisma.LegacyRecordMapUncheckedCreateInput): Promise<string>;
  createIssue(data: Prisma.LegacyImportIssueUncheckedCreateInput): Promise<string>;
  commitBatch(data: Prisma.LegacyImportBatchUncheckedUpdateInput): Promise<void>;
};

export type PrismaM08ProjectionTarget = {
  readonly tenantId: string;
  readonly actorUserId: string;
  runTable<T>(context: M08TableContext, work: (writer: M08AtomicWriter) => Promise<T>): Promise<T>;
};

type FactoryContext = {
  readonly actor: Pick<AuthenticatedActor, "tenantId" | "userId">;
  readonly importBatchId: string;
  readonly accessScopeReader: UserAccessScopeReader;
};

type PartyCreateInput = M08PartyWrite & {
  readonly tenantId: string;
  readonly actorUserId: string;
};

async function createPartyRow(
  tx: Prisma.TransactionClient,
  partyData: Prisma.PartyUncheckedCreateInput,
): Promise<{ readonly id: string }> {
  const row = await tx.party.create({ data: partyData });
  return row;
}

async function createProvisionalParty(
  tx: Prisma.TransactionClient,
  input: PartyCreateInput,
): Promise<{ readonly id: string; readonly created: true }> {
  const partyData: Prisma.PartyUncheckedCreateInput = {
    tenant_id: input.tenantId,
    kind: input.kind,
    display_name: input.displayName,
    document_type: input.documentType,
    document_key: null,
    document_country: input.documentCountry ?? null,
    identity_confidence: "PROVISIONAL",
    created_by: input.actorUserId,
    updated_by: input.actorUserId,
  };
  const party = await createPartyRow(tx, partyData);
  return { id: party.id, created: true };
}

function assertScopedResource(
  accessScope: Awaited<ReturnType<typeof resolveActorAccessScope>>,
  context: M08TableContext,
): void {
  if (!canAccessScopedResource(accessScope, context)) {
    throw new Error("legacy_m08_scope_denied");
  }
}

// CA-31 / E7: antes de gravar veiculos@2, o acervo imutável do tenant não pode já conter veiculos@1.
// O gate age sobre `source_table = "veiculos"` e fecha a ingestão/mudança; a escrita fica na F2.
async function assertNoExistingLegacyVehicleArchiveVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<void> {
  const existing = await tx.historicalRecord.findFirst({
    where: { tenant_id: tenantId, source_table: "veiculos", payload_schema_version: "veiculos@1" },
    select: { id: true },
  });
  if (existing) throw new Error("legacy_vehicle_archive_version_exists");
}

export async function createPrismaM08ProjectionTarget(
  client: PrismaClient,
  { actor, importBatchId, accessScopeReader }: FactoryContext,
): Promise<PrismaM08ProjectionTarget> {
  const accessScope = await resolveActorAccessScope(accessScopeReader, actor);

  const batch = await withTenantRls(client, actor.tenantId, (tx) =>
    tx.legacyImportBatch.findFirst({
      where: { id: importBatchId, tenant_id: actor.tenantId },
      select: { id: true, tenant_id: true, operator_id: true, created_by: true },
    }),
  );
  if (!batch || batch.tenant_id !== actor.tenantId) throw new Error("legacy_m08_batch_actor_mismatch");
  if (batch.operator_id && batch.operator_id !== actor.userId) throw new Error("legacy_m08_batch_actor_mismatch");

  return {
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    async runTable<T>(context: M08TableContext, work: (writer: M08AtomicWriter) => Promise<T>): Promise<T> {
      assertScopedResource(accessScope, context);
      return withTenantRls(client, actor.tenantId, async (tx) => {
        const ensureParty = async (party: M08PartyWrite): Promise<{ readonly id: string; readonly created: boolean }> => {
          const input: PartyCreateInput = {
            ...party,
            tenantId: actor.tenantId,
            actorUserId: actor.userId,
          };
          if (input.documentKey === null) return createProvisionalParty(tx, input);

          const existing = await tx.party.findFirst({
            where: {
              tenant_id: actor.tenantId,
              document_type: input.documentType,
              document_key: input.documentKey,
            },
            select: { id: true, display_name: true },
          });
          if (existing) {
            if (existing.display_name !== input.displayName) {
              await tx.party.update({
                where: { id: existing.id },
                data: { display_name: input.displayName, updated_by: actor.userId },
              });
            }
            return { id: existing.id, created: false };
          }

          const partyData: Prisma.PartyUncheckedCreateInput = {
            tenant_id: actor.tenantId,
            kind: input.kind,
            display_name: input.displayName,
            document_type: input.documentType,
            document_key: input.documentKey,
            document_country: input.documentCountry ?? null,
            identity_confidence: input.identityConfidence,
            created_by: actor.userId,
            updated_by: actor.userId,
          };
          const created = await createPartyRow(tx, partyData);
          return { id: created.id, created: true };
        };

        const writer: M08AtomicWriter = {
          ensureParty,
          async createContact(contactData) {
            await lockPartyTx(tx, actor.tenantId, contactData.party_id);
            await tx.partyContact.updateMany({
              where: {
                tenant_id: actor.tenantId,
                party_id: contactData.party_id,
                kind: contactData.kind,
                is_current: true,
              },
              data: { is_current: false },
            });
            const row = await tx.partyContact.create({ data: contactData });
            return row.id;
          },
          async createDocument(documentData) {
            const row = await tx.partyDocument.create({ data: documentData });
            return row.id;
          },
          async createKind(kindData) {
            const row = await tx.partyKind.create({ data: kindData });
            return row.id;
          },
          async createRole(roleData) {
            const row = await tx.processPartyRole.create({ data: roleData });
            return row.id;
          },
          async createHistoricalRecord(recordData) {
            await assertNoStaleLegacyArchiveVersion(tx, actor.tenantId, recordData.source_table);
            const row = await tx.historicalRecord.create({ data: recordData });
            return row.id;
          },
          async createRecordMap(mapData) {
            const row = await tx.legacyRecordMap.create({ data: mapData });
            return row.id;
          },
          async createIssue(issueData) {
            const row = await tx.legacyImportIssue.create({ data: issueData });
            return row.id;
          },
          async commitBatch(checkpointData) {
            const batchWhere = { id: importBatchId };
            await tx.legacyImportBatch.update({ where: batchWhere, data: checkpointData });
          },
        };

        return work(writer);
      });
    },
  };
}

function normalizedMapKey(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("pt-BR");
}

type PrismaM08PeopleTarget = Omit<M08ProjectionTarget, "runTable"> & {
  runTable<T>(
    table: Parameters<M08ProjectionTarget["runTable"]>[0],
    context: Parameters<M08ProjectionTarget["runTable"]>[1],
    work: (target: M08ProjectionTargetTx, tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T>;
};

/** Alvo completo consumido por applyLegacyM08People; mantém o alvo atômico estreito acima para os drills G1-G3. */
export async function createPrismaM08PeopleTarget(
  client: PrismaClient,
  { actor, importBatchId, accessScopeReader, lease }: FactoryContext & { readonly lease?: LegacyImportLeaseIdentity },
): Promise<PrismaM08PeopleTarget> {
  if (lease && lease.batchId !== importBatchId) throw new Error("legacy_m08_batch_lease_mismatch");
  const accessScope = await resolveActorAccessScope(accessScopeReader, actor);
  const batch = await withTenantRls(client, actor.tenantId, (tx) => tx.legacyImportBatch.findFirst({
    where: { id: importBatchId, tenant_id: actor.tenantId },
    select: { id: true, tenant_id: true, operator_id: true, source_snapshot: true },
  }));
  if (!batch || batch.tenant_id !== actor.tenantId || (batch.operator_id && batch.operator_id !== actor.userId)) {
    throw new Error("legacy_m08_batch_actor_mismatch");
  }

  const archivedInThisRun = new Set<string>();

  const resolveMapOutside = (sourceTable: string, sourceKey: string, targetModel: string) =>
    withTenantRls(client, actor.tenantId, async (tx) => {
      const row = await tx.legacyRecordMap.findFirst({
        where: { tenant_id: actor.tenantId, source_system: "patio_legacy", source_table: sourceTable, source_key: sourceKey, target_model: targetModel },
        select: { target_id: true },
      });
      return row?.target_id ?? null;
    });

  return {
    checkpointManagedByRunner: lease !== undefined,
    async resolveBranchId(branchId) {
      return withTenantRls(client, actor.tenantId, async (tx) => {
        const row = await tx.branch.findFirst({ where: { tenant_id: actor.tenantId, id: branchId }, select: { id: true } });
        return row?.id ?? null;
      });
    },
    resolveYardId: (sourceKey) => resolveMapOutside("patios", sourceKey, "Yard"),
    resolveAuthorityUnitId: (sourceKey) => resolveMapOutside("autoridades", sourceKey, "AuthorityUnit"),
    async runTable(_table, context, work) {
      assertScopedResource(accessScope, context);
      return withTenantRls(client, actor.tenantId, async (tx) => {
        const tenantId = actor.tenantId;
        if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
        const resolveMap = async (sourceTable: string, sourceKey: string, targetModel: string): Promise<string | null> => {
          const row = await tx.legacyRecordMap.findFirst({
            where: { tenant_id: actor.tenantId, source_system: "patio_legacy", source_table: sourceTable, source_key: sourceKey, target_model: targetModel },
            select: { target_id: true },
          });
          return row?.target_id ?? null;
        };
        const putMap: M08ProjectionTargetTx["putMap"] = async (input) => {
          const exists = await tx.legacyRecordMap.findFirst({
            where: { tenant_id: actor.tenantId, source_system: "patio_legacy", source_table: input.sourceTable, source_key: input.sourceKey, target_model: input.targetModel, target_id: input.targetId },
            select: { id: true },
          });
          if (!exists) await tx.legacyRecordMap.create({ data: {
            tenant_id: actor.tenantId, source_system: "patio_legacy", source_table: input.sourceTable,
            source_key: input.sourceKey, source_key_normalized: normalizedMapKey(input.sourceKey), target_model: input.targetModel,
            target_id: input.targetId, relation_type: input.relationType, import_batch_id: importBatchId,
            created_by: actor.userId, updated_by: actor.userId,
          } });
        };
        const ensureParty: M08ProjectionTargetTx["ensureParty"] = async (party: PlannedParty) => {
          const input: PartyCreateInput = {
            kind: party.kind, displayName: party.displayName, documentType: party.document.documentType,
            documentKey: party.document.documentKey, documentCountry: party.document.documentCountry,
            identityConfidence: party.document.confidence, tenantId: actor.tenantId, actorUserId: actor.userId,
          };
          if (input.documentKey === null) return createProvisionalParty(tx, input);
          const existing = await tx.party.findFirst({ where: {
            tenant_id: actor.tenantId, document_type: input.documentType, document_key: input.documentKey,
          }, select: { id: true } });
          if (existing) return { id: existing.id, created: false };
          const created = await createPartyRow(tx, {
            tenant_id: actor.tenantId, kind: input.kind, display_name: input.displayName,
            document_type: input.documentType, document_key: input.documentKey,
            document_country: input.documentCountry ?? null, identity_confidence: input.identityConfidence,
            created_by: actor.userId, updated_by: actor.userId,
          });
          return { id: created.id, created: true };
        };
        const target: M08ProjectionTargetTx = {
          resolveMap,
          putMap,
          async archive(record) {
            await assertNoStaleLegacyArchiveVersion(tx, tenantId, record.sourceTable);
            await assertNoExistingLegacyVehicleArchiveVersion(tx, tenantId);
            const existingId = await resolveMap(record.sourceTable, record.sourceKey, "HistoricalRecord");
            const shared = record.sourceTable === "veiculos" || record.sourceTable === "veiculos_adicional" || record.sourceTable === "plataforma_pessoa";
            if (shared) {
              assertM03RecordImage(record);
              const origin = await tx.historicalRecord.findFirst({
                where: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey },
              });
              if (existingId && existingId !== origin?.id) throw new Error("legacy_m03_origin_conflict");
              if (origin) {
                if (archivedInThisRun.has(origin.id)) return;
                // A carga de pessoas diz QUAL linha mudou no antigo (referência opaca), sem mostrar o dado.
                const saved = await completeM03Record(tx, tenantId, batch, origin, record).catch((error: unknown) => {
                  if (!(error instanceof LegacyM03RowChangedError)) throw error;
                  throw new LegacyImportError(
                    "legacy_import_checkpoint_identity_mismatch",
                    `source_record_changed:${record.sourceTable}:${legacyIssueKeyRef(record.sourceSystem, record.sourceTable, record.sourceKey)}`,
                  );
                });
                await putMap({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, targetModel: "HistoricalRecord", targetId: saved.id, relationType: "1:1" });
                for (const map of record.recordMaps) {
                  await putMap({ sourceTable: map.sourceTable, sourceKey: map.sourceKey, targetModel: "HistoricalRecord", targetId: saved.id, relationType: map.relationType });
                }
                archivedInThisRun.add(saved.id);
                return;
              }
            }
            if (existingId) {
              // Chave repetida dentro da própria execução é da reconciliação da tabela (rows_not_reconciled).
              if (archivedInThisRun.has(existingId)) return;
              // O arquivo é imutável: a mesma linha volta calada, a linha que mudou no antigo é recusada.
              const existing = await tx.historicalRecord.findFirst({
                where: { tenant_id: actor.tenantId, id: existingId },
                select: { integrity_sha256: true },
              });
              if (existing?.integrity_sha256 !== record.integritySha256) {
                throw new LegacyImportError(
                  "legacy_import_checkpoint_identity_mismatch",
                  `source_record_changed:${record.sourceTable}:${legacyIssueKeyRef(record.sourceSystem, record.sourceTable, record.sourceKey)}`,
                );
              }
              return;
            }
            const historical = await tx.historicalRecord.create({ data: {
              tenant_id: actor.tenantId, source_system: record.sourceSystem, source_table: record.sourceTable,
              source_key: record.sourceKey, record_class: record.recordClass, period_state: record.periodState,
              branch_id: record.branchId ?? null, business_date: record.businessDate,
              payload: record.payload as Prisma.InputJsonValue, payload_schema_version: record.payloadSchemaVersion,
              integrity_sha256: record.integritySha256, import_batch_id: importBatchId,
              created_by: actor.userId, updated_by: actor.userId,
            } });
            await putMap({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, targetModel: "HistoricalRecord", targetId: historical.id, relationType: "1:1" });
            archivedInThisRun.add(historical.id);
            for (const map of record.recordMaps) {
              await putMap({ sourceTable: map.sourceTable, sourceKey: map.sourceKey, targetModel: "HistoricalRecord", targetId: historical.id, relationType: map.relationType });
            }
          },
          async hold(issue) {
            await upsertLegacyImportIssuePreservingReasons(tx, { tenantId: actor.tenantId, importBatchId, issue, actorUserId: actor.userId });
          },
          async recordCounterHold(issue) {
            await tx.legacyImportIssue.upsert({
              where: { tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
                tenant_id: actor.tenantId, import_batch_id: importBatchId, source_table: issue.sourceTable,
                source_key_ref: issue.sourceKeyRef, issue_code: issue.issueCode,
              } },
              create: { tenant_id: actor.tenantId, import_batch_id: importBatchId, source_table: issue.sourceTable,
                source_key_ref: issue.sourceKeyRef, issue_code: issue.issueCode, severity: issue.severity,
                reason: issue.reason, created_by: actor.userId, updated_by: actor.userId }, update: {},
            });
          },
          resolveProcessId: (sourceKey) => resolveMap("veiculos", sourceKey, "ImpoundProcess"),
          ensureParty,
          async ensurePartyDocument(input) {
            const existing = await tx.partyDocument.findFirst({ where: { tenant_id: actor.tenantId, party_id: input.partyId, type: input.type, value: input.value }, select: { id: true } });
            if (existing) return { id: existing.id, created: false };
            const created = await tx.partyDocument.create({ data: { tenant_id: actor.tenantId, party_id: input.partyId, type: input.type, value: input.value, source: input.source, created_by: actor.userId } });
            return { id: created.id, created: true };
          },
          async ensurePartyContact(input) {
            const existing = await tx.partyContact.findFirst({ where: { tenant_id: actor.tenantId, party_id: input.partyId, kind: input.kind,
              street: input.street ?? null, number: input.number ?? null, postal_code: input.postalCode ?? null,
              phone: input.phone ?? null, email: input.email ?? null }, select: { id: true } });
            if (existing) return { id: existing.id, created: false };
            // Mesma trava da pessoa dos outros escritores de contato: sem ela, a carga e uma correção simultânea deixam
            // dois vigentes. Só no caminho que escreve, para a recarga idêntica não prender ninguém.
            await lockPartyTx(tx, actor.tenantId, input.partyId);
            await tx.partyContact.updateMany({ where: { tenant_id: actor.tenantId, party_id: input.partyId, kind: input.kind, is_current: true }, data: { is_current: false } });
            const created = await tx.partyContact.create({ data: { tenant_id: actor.tenantId, party_id: input.partyId,
              kind: input.kind, source: input.source, street: input.street ?? null, number: input.number ?? null,
              complement: input.complement ?? null, neighborhood: input.neighborhood ?? null, city: input.city ?? null,
              state: input.state ?? null, postal_code: input.postalCode ?? null, phone: input.phone ?? null,
              email: input.email ?? null, valid_from: input.validFrom ?? new Date(0), is_current: true, created_by: actor.userId } });
            return { id: created.id, created: true };
          },
          async ensurePartyKind(input) {
            const existing = await tx.partyKind.findFirst({ where: { tenant_id: actor.tenantId, party_id: input.partyId, kind: input.kind }, select: { id: true } });
            if (existing) return { id: existing.id, created: false };
            const created = await tx.partyKind.create({ data: { tenant_id: actor.tenantId, party_id: input.partyId, kind: input.kind, since: input.since, created_by: actor.userId } });
            return { id: created.id, created: true };
          },
          async ensureProcessPartyRole(input) {
            const existing = await tx.processPartyRole.findFirst({ where: { tenant_id: actor.tenantId, process_id: input.processId, party_id: input.partyId, role: input.role, source: "legacy_import" }, select: { id: true } });
            if (existing) return { id: existing.id, created: false };
            const created = await tx.processPartyRole.create({ data: { tenant_id: actor.tenantId, process_id: input.processId,
              party_id: input.partyId, role: input.role, snapshot: input.snapshot as Prisma.InputJsonValue,
              source: "legacy_import", effective_at: input.effectiveAt, created_by: actor.userId } });
            return { id: created.id, created: true };
          },
          async checkpoint(input) {
            // O runner mantém o checkpoint genérico. Só o carregador isolado usa o formato legado.
            if (lease) return;
            await tx.legacyImportBatch.update({ where: { id: importBatchId }, data: {
              checkpoint: { table: input.table }, rows_read: { increment: input.rowsRead },
              rows_written: { increment: input.rowsWritten }, rows_held: { increment: input.rowsHeld },
              rows_skipped_structure_only: { increment: input.rowsSkippedStructureOnly }, updated_by: actor.userId,
            } });
          },
        };
        const result = await work(target, tx);
        if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
        return result;
      });
    },
  };
}

export async function persistM08ProcessRoles(
  input: ProjectLegacyM08PeopleInput & { readonly plan: LegacyM01LinkPlan },
  target: PrismaM08PeopleTarget,
): Promise<ApplyLegacyM08ProcessLinksResult> {
  const vehicleRows = input.rows.veiculos ?? [];
  const deleted = new Set(vehicleRows.filter((row) => isLegacyRowDeleted("veiculos", row)).map((row) => String(row.ve_id ?? "")));
  const vehicles = indexLegacyM08Vehicles(vehicleRows.filter((row) => !isLegacyRowDeleted("veiculos", row)));
  const stepsByKey = new Map(input.plan.steps.map((step) => [step.sourceKey, step]));
  const countedByReason = new Map<string, number>();
  let linked = 0;

  for (const table of LEGACY_M08_TABLES) {
    for (const [code, rows] of partitionRowsByOrganization(table, input.rows[table] ?? [])) {
      const fiches = planLegacyM08ProcessLinkFiches(table, rows, deleted, vehicles);
      if (fiches.length === 0) continue;
      const mappedBranchId = code ? input.sourceOrganizationMap?.[code] : undefined;
      const branchId = mappedBranchId ? await target.resolveBranchId(mappedBranchId) : null;
      for (let start = 0; start < fiches.length; start += LEGACY_M08_SLICE_SIZE) {
        const slice = fiches.slice(start, start + LEGACY_M08_SLICE_SIZE);
        const keys = [...new Set(slice.flatMap(({ vehicleKey }) => vehicleKey === null ? [] : [vehicleKey]))];
        const steps = keys.flatMap((key) => {
          const step = stepsByKey.get(key);
          return step ? [step] : [];
        });
        const result = await target.runTable(table, { branchId }, async (writer, tx) => {
          const { openIssues, processIds } = await readM08LinkEvidence(tx, input, keys);
          return applyLegacyM08ProcessLinks({ fiches: slice, steps, openIssues, processIds, target: writer });
        });
        linked += result.linked;
        for (const [reason, count] of Object.entries(result.countedByReason)) {
          countedByReason.set(reason, (countedByReason.get(reason) ?? 0) + count);
        }
      }
    }
  }

  return { linked, countedByReason: Object.fromEntries(countedByReason) };
}

async function readM08LinkEvidence(
  tx: Prisma.TransactionClient,
  input: ProjectLegacyM08PeopleInput & { readonly plan: LegacyM01LinkPlan },
  keys: readonly string[],
) {
  const { actor, importBatchId, sourceSystem, plan } = input;
  const batchWhere = { tenant_id: actor.tenantId, import_batch_id: importBatchId, source_table: "veiculos" };
  const maps = await tx.legacyRecordMap.findMany({
    where: { ...batchWhere, source_system: sourceSystem, target_model: "ImpoundProcess", source_key: { in: [...keys] } },
    select: { source_key: true, target_id: true },
  });
  // Um de-para que aponta para um processo removido entre as passadas não resolve a ficha.
  const processes = await tx.impoundProcess.findMany({
    where: { tenant_id: actor.tenantId, id: { in: maps.map(({ target_id }) => target_id) } },
    select: { id: true },
  });
  const existingIds = new Set(processes.map(({ id }) => id));
  const processIds = new Map(maps.filter(({ source_key, target_id }) => !plan.holds.has(source_key) && existingIds.has(target_id))
    .map(({ source_key, target_id }) => [source_key, target_id]));

  const holds = keys.flatMap((key) => {
    const hold = plan.holds.get(key);
    return hold ? [{ key, ref: legacyIssueKeyRef(sourceSystem, "veiculos", key), ...hold }] : [];
  });
  const persisted = holds.length === 0 ? [] : await tx.legacyImportIssue.findMany({
    where: {
      ...batchWhere, state: "open",
      OR: holds.map(({ ref, issueCode }) => ({ source_key_ref: ref, issue_code: issueCode })),
    },
    select: { source_key_ref: true, issue_code: true, reason: true },
  });
  const openIssues = new Map(holds.filter(({ ref, issueCode, reason }) =>
    persisted.some((issue) => issue.source_key_ref === ref && issue.issue_code === issueCode && issue.reason.split(";").includes(reason)))
    .map(({ key, reason }) => [key, reason]));
  return { openIssues, processIds };
}
