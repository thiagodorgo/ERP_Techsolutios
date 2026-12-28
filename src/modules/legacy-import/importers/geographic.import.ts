import { Prisma, type PrismaClient } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";

import { issueSeverity } from "../contracts/legacy-issue-policy.js";
import { normalizeLegacySourceKey } from "../dictionaries/index.js";
import { LegacyImportError, type ProjectLegacyGeographicCatalogInput } from "../legacy-import.types.js";

type GeographicTx = Prisma.TransactionClient;

export type PersistedGeographicComparisonRow = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly field: string;
  readonly sourceValue: unknown;
  readonly targetValue: unknown;
};

export type PersistedGeographicState = {
  readonly codes: readonly { readonly kind: string; readonly code: string; readonly name: string; readonly uf: string | null; readonly version: string; readonly isAttended: boolean }[];
  readonly historicalRecords: readonly { readonly sourceTable: string; readonly sourceKey: string; readonly payload: Readonly<Record<string, unknown>> }[];
  readonly maps: readonly { readonly sourceTable: string; readonly sourceKey: string; readonly targetModel: string; readonly targetKind: string | null; readonly targetCode: string | null; readonly isAttended: boolean | null }[];
  readonly issues: readonly { readonly sourceTable: string; readonly sourceKeyRef: string; readonly issueCode: string; readonly severity: string; readonly reason: string }[];
  readonly structureOnlyTables: readonly { readonly sourceTable: string; readonly sourceColumn: string; readonly destination: string; readonly observedRows: number }[];
};

// B-LEG-M12-01, fatia 01c — compara a projeção geográfica (esperado) contra o estado persistido
// (observado), normalizando cada artefato pela chave natural ANTES de comparar. A divergência não
// guarda valor cru: o engine agrega por tabela/campo e emite referência opaca.
export function compareLegacyGeographicProjection(
  projection: ProjectLegacyGeographicCatalogInput["projection"],
  persisted: PersistedGeographicState,
): PersistedGeographicComparisonRow[] {
  const comparisons: PersistedGeographicComparisonRow[] = [];

  // 1. Códigos globais/atendidos — chave natural (kind, code, version, isAttended); campo a campo.
  for (const code of projection.codes) {
    const target = persisted.codes.find(
      (row) => row.kind === code.kind && row.code === code.code && row.version === code.version && row.isAttended === code.isAttended,
    );
    const sourceKey = `${code.kind}:${code.code}`;
    for (const field of ["kind", "code", "name", "uf", "version", "isAttended"] as const) {
      comparisons.push({
        sourceTable: "geographic_codes",
        sourceKey,
        field,
        sourceValue: field === "uf" ? code.uf ?? null : code[field],
        targetValue: target ? target[field] : undefined,
      });
    }
  }

  // 2. Histórico integral — chave (sourceTable, sourceKey); payload campo a campo pela união de chaves.
  for (const record of projection.historicalRecords) {
    const target = persisted.historicalRecords.find((row) => row.sourceTable === record.sourceTable && row.sourceKey === record.sourceKey);
    if (!target) {
      comparisons.push({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, field: "historical_record", sourceValue: true, targetValue: false });
      continue;
    }
    const source = record.payload as Readonly<Record<string, unknown>>;
    for (const field of new Set([...Object.keys(source), ...Object.keys(target.payload)])) {
      comparisons.push({ sourceTable: record.sourceTable, sourceKey: record.sourceKey, field, sourceValue: source[field], targetValue: target.payload[field] });
    }
  }

  // 3. Mapas — chave (sourceTable, sourceKey, targetModel); alvo já resolvido de UUID para kind/code/flag.
  for (const intent of projection.mapIntents) {
    const target = persisted.maps.find(
      (row) => row.sourceTable === intent.sourceTable && row.sourceKey === intent.sourceKey && row.targetModel === intent.targetModel,
    );
    comparisons.push({
      sourceTable: intent.sourceTable,
      sourceKey: intent.sourceKey,
      field: "map",
      sourceValue: { targetKind: intent.targetKind, targetCode: intent.targetCode, isAttended: intent.isAttended },
      targetValue: target ? { targetKind: target.targetKind, targetCode: target.targetCode, isAttended: target.isAttended } : false,
    });
  }

  // 4. Issues — chave (sourceTable, sourceKeyRef, issueCode); uma issue por espera; órfã persistida conta.
  const issueKey = (row: { sourceTable: string; sourceKeyRef: string; issueCode: string }): string =>
    `${row.sourceTable}\u001f${row.sourceKeyRef}\u001f${row.issueCode}`;
  const byIssueKey = new Map(persisted.issues.map((row) => [issueKey(row), row] as const));
  for (const issue of projection.issues) {
    const key = issueKey(issue);
    const target = byIssueKey.get(key);
    comparisons.push({
      sourceTable: issue.sourceTable,
      sourceKey: issue.sourceKeyRef,
      field: "issue",
      sourceValue: { severity: issue.severity, reason: issue.reason },
      targetValue: target ? { severity: target.severity, reason: target.reason } : false,
    });
    byIssueKey.delete(key);
  }
  for (const orphan of byIssueKey.values()) {
    comparisons.push({ sourceTable: orphan.sourceTable, sourceKey: orphan.sourceKeyRef, field: "issue", sourceValue: false, targetValue: { severity: orphan.severity, reason: orphan.reason } });
  }

  // 5. Estrutura vazia — chave (sourceTable, sourceColumn); destino e linhas observadas.
  for (const table of projection.structureOnlyTables) {
    const target = persisted.structureOnlyTables.find(
      (row) => row.sourceTable === table.sourceTable && row.sourceColumn === table.sourceColumn,
    );
    comparisons.push({
      sourceTable: table.sourceTable,
      sourceKey: table.sourceColumn,
      field: "structure_only",
      sourceValue: { destination: table.destination, observedRows: table.observedRows },
      targetValue: target ? { destination: target.destination, observedRows: target.observedRows } : false,
    });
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
    if (issueSeverity(issue.sourceTable, issue.issueCode, issue.reason) !== issue.severity) {
      throw new Error("legacy_issue_severity_mismatch");
    }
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
