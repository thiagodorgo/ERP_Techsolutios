import { Prisma, type PrismaClient } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";

import { normalizeLegacySourceKey } from "../dictionaries/index.js";
import { LegacyImportError, type ProjectLegacyGeographicCatalogInput } from "../legacy-import.types.js";

type GeographicTx = Prisma.TransactionClient;

export function compareLegacyGeographicProjection(
  projection: ProjectLegacyGeographicCatalogInput["projection"],
  persisted: { codes: readonly { kind: string; code: string; name: string; uf?: string | null; version: string; isAttended: boolean }[]; historicalRecords: readonly { sourceTable: string; sourceKey: string; payload: Readonly<Record<string, unknown>> }[]; maps: readonly unknown[]; issues: readonly unknown[]; structureOnlyTables: readonly unknown[] },
) {
  const comparisons: Array<{ sourceTable: string; sourceKey: string; field: string; sourceValue: unknown; targetValue: unknown }> = [];
  for (const code of projection.codes) {
    const target = persisted.codes.find((row) => row.kind === code.kind && row.code === code.code && row.isAttended === code.isAttended);
    for (const field of ["kind", "code", "name", "uf", "version", "isAttended"] as const) {
      comparisons.push({ sourceTable: "geographic_codes", sourceKey: `${code.kind}:${code.code}:${code.isAttended}`, field, sourceValue: code[field] ?? null, targetValue: target ? target[field] ?? null : undefined });
    }
  }
  for (const record of projection.historicalRecords) {
    const target = persisted.historicalRecords.find((row) => row.sourceTable === record.sourceTable && row.sourceKey === record.sourceKey);
    if (!target) comparisons.push({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, field: "historical_record", sourceValue: true, targetValue: false });
    const source = record.payload as Record<string, unknown>;
    for (const field of new Set([...Object.keys(source), ...Object.keys(target?.payload ?? {})])) {
      comparisons.push({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, field, sourceValue: source[field], targetValue: target?.payload[field] });
    }
  }
  for (const [field, expected, actual] of [
    ["map", projection.mapIntents, persisted.maps],
    ["issue", projection.issues, persisted.issues],
    ["structure_only", projection.structureOnlyTables, persisted.structureOnlyTables],
  ] as const) {
    for (const item of expected) {
      const entry = item as unknown as { sourceTable: string; sourceKey?: string; sourceKeyRef?: string; sourceColumn?: string };
      comparisons.push({ sourceTable: entry.sourceTable, sourceKey: entry.sourceKey ?? entry.sourceKeyRef ?? entry.sourceColumn ?? "", field, sourceValue: true, targetValue: actual.some((row) => isDeepStrictEqual(row, item)) });
    }
  }
  return comparisons;
}

export async function persistLegacyGeographicProjection(
  tx: GeographicTx,
  tenantId: string,
  input: ProjectLegacyGeographicCatalogInput,
): Promise<void> {
  const targets = await resolveGlobalCodes(tx, input.projection.codes);

  for (const code of input.projection.codes) {
    if (!code.isAttended) continue;
    const existing = await tx.geographicCode.findFirst({
      where: { tenant_id: tenantId, kind: code.kind, code: code.code, version: code.version },
    });
    const saved = existing
      ? await tx.geographicCode.update({
          where: { id: existing.id },
          data: { name: code.name, uf: code.uf ?? null, is_attended: true },
        })
      : await tx.geographicCode.create({
          data: {
            tenant_id: tenantId,
            kind: code.kind,
            code: code.code,
            name: code.name,
            uf: code.uf ?? null,
            version: code.version,
            is_attended: true,
          },
        });
    targets.set(targetKey(code.kind, code.code, true), saved.id);
  }

  for (const record of input.projection.historicalRecords) {
    const existing = await tx.historicalRecord.findUnique({
      where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey } },
    });
    if (existing && (!isDeepStrictEqual(existing.payload, record.payload) || existing.integrity_sha256 !== record.integritySha256)) {
      throw new LegacyImportError("invalid_legacy_import_input", "geographic_history_is_immutable");
    }
    if (!existing) {
      await tx.historicalRecord.create({
        data: {
          tenant_id: tenantId,
          source_system: record.sourceSystem,
          source_table: record.sourceTable,
          source_key: record.sourceKey,
          record_class: record.recordClass,
          period_state: record.periodState,
          branch_id: record.branchId ?? null,
          business_date: record.businessDate,
          payload: record.payload as Prisma.InputJsonValue,
          payload_schema_version: record.payloadSchemaVersion,
          integrity_sha256: record.integritySha256,
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
    }
  }

  for (const map of input.projection.mapIntents) {
    const targetId = targets.get(targetKey(map.targetKind, map.targetCode, map.isAttended));
    if (!targetId) throw new LegacyImportError("invalid_legacy_import_input", "geographic_map_target_missing");
    await tx.legacyRecordMap.upsert({
      where: {
        tenant_id_source_system_source_table_source_key_target_model_target_id: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: map.sourceTable,
          source_key: map.sourceKey,
          target_model: map.targetModel,
          target_id: targetId,
        },
      },
      create: {
        tenant_id: tenantId,
        source_system: input.sourceSystem,
        source_table: map.sourceTable,
        source_key: map.sourceKey,
        source_key_normalized: normalizeLegacySourceKey(map.sourceKey),
        target_model: map.targetModel,
        target_id: targetId,
        relation_type: "1:1",
        import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      },
      update: {},
    });
  }

  for (const issue of input.projection.issues) {
    await tx.legacyImportIssue.upsert({
      where: {
        tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
          tenant_id: tenantId,
          import_batch_id: input.importBatchId,
          source_table: issue.sourceTable,
          source_key_ref: issue.sourceKeyRef,
          issue_code: issue.issueCode,
        },
      },
      create: {
        tenant_id: tenantId,
        import_batch_id: input.importBatchId,
        source_table: issue.sourceTable,
        source_key_ref: issue.sourceKeyRef,
        issue_code: issue.issueCode,
        severity: issue.severity,
        reason: issue.reason,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      },
      update: {},
    });
  }
}

async function resolveGlobalCodes(
  tx: GeographicTx,
  codes: ProjectLegacyGeographicCatalogInput["projection"]["codes"],
): Promise<Map<string, string>> {
  const targets = new Map<string, string>();
  for (const code of codes) {
    if (code.isAttended) continue;
    const rows = await tx.$queryRaw<Array<{ id: string; name: string; uf: string | null }>>(Prisma.sql`
      SELECT id, name, uf FROM geographic_codes
      WHERE tenant_id IS NULL AND kind = ${code.kind} AND code = ${code.code} AND version = ${code.version}
    `);
    if (rows.length === 0) {
      throw new LegacyImportError("invalid_legacy_import_input", "legacy_geographic_global_catalog_missing");
    }
    if (rows.length !== 1 || rows[0]!.name !== code.name || rows[0]!.uf !== (code.uf ?? null)) {
      throw new LegacyImportError("invalid_legacy_import_input", "legacy_geographic_global_catalog_divergent");
    }
    targets.set(targetKey(code.kind, code.code, false), rows[0]!.id);
  }
  return targets;
}

function targetKey(kind: string, code: string, attended: boolean): string {
  return `${kind}\u001f${code}\u001f${attended ? "tenant" : "global"}`;
}
