import { createHash } from "node:crypto";
import type { HistoricalRecord, LegacyImportBatch, Prisma } from "@prisma/client";

import {
  assertLegacyArchiveProjection, isLegacyArchiveSourceTable, LegacyArchiveProjectionError, type LegacyArchiveSourceTable,
} from "../../legacy-archive/legacy-archive.types.js";
import { isLegacyCardRedaction, sanitizeLegacyCardRow } from "../card-sanitizer.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import { canonicalJson } from "../legacy-row.transformer.js";
import { composePhysicalPayload } from "./m03.js";

export async function completeM03Record(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batch: Pick<LegacyImportBatch, "id" | "source_snapshot">,
  candidate: HistoricalRecord,
  record: LegacyHistoricalRecordInput,
  yardId?: string | null,
): Promise<HistoricalRecord> {
  await tx.$queryRaw`
    SELECT id FROM historical_records WHERE tenant_id = ${tenantId}::uuid AND id = ${candidate.id}::uuid FOR UPDATE
  `;
  let saved = await tx.historicalRecord.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantId, id: candidate.id } } });
  const origin = saved.import_batch_id === batch.id ? batch : saved.import_batch_id && await tx.legacyImportBatch.findFirst({
    where: { tenant_id: tenantId, id: saved.import_batch_id },
  });
  if (!origin || origin.source_snapshot !== batch.source_snapshot || saved.source_system !== record.sourceSystem
    || saved.source_table !== record.sourceTable || saved.source_key !== record.sourceKey
    || saved.branch_id && record.branchId && saved.branch_id !== record.branchId) throw new Error("legacy_m03_origin_conflict");
  if (!isLegacyArchiveSourceTable(record.sourceTable)) throw new Error("legacy_m03_invalid_page");
  const previous: unknown = saved.payload;
  assertM03Projection(record.sourceTable, previous, saved.payload_schema_version);
  if (sanitizeLegacyCardRow(previous, record.sourceTable) !== previous ||
    createHash("sha256").update(canonicalJson(previous), "utf8").digest("hex") !== saved.integrity_sha256) {
    throw new Error("legacy_m03_payload_conflict");
  }
  const payload = composePhysicalPayload([previous, record.payload]);
  assertM03Projection(record.sourceTable, payload, record.payloadSchemaVersion);
  const integrity = createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
  if (saved.business_date && record.businessDate && saved.business_date.getTime() !== record.businessDate.getTime()) {
    throw new Error("legacy_m03_business_date_conflict");
  }
  const branchId = saved.branch_id ?? record.branchId ?? null;
  const businessDate = saved.business_date ?? record.businessDate;
  const existingKnown = saved.period_state === "open" || saved.period_state === "closed";
  const incomingKnown = record.periodState === "open" || record.periodState === "closed";
  if (existingKnown && incomingKnown && saved.period_state !== record.periodState) {
    throw new Error("legacy_m03_period_conflict");
  }
  const periodState = !existingKnown && incomingKnown ? record.periodState : saved.period_state;
  if (integrity !== saved.integrity_sha256 || saved.payload_schema_version !== record.payloadSchemaVersion
    || branchId !== saved.branch_id || businessDate !== saved.business_date || periodState !== saved.period_state) {
    const updated = await tx.historicalRecord.updateMany({
      where: { tenant_id: tenantId, id: saved.id, integrity_sha256: saved.integrity_sha256, payload_schema_version: saved.payload_schema_version },
      data: {
        payload: payload as Prisma.InputJsonObject,
        payload_schema_version: record.payloadSchemaVersion,
        integrity_sha256: integrity,
        branch_id: branchId,
        business_date: businessDate,
        period_state: periodState,
      },
    });
    if (updated.count !== 1) throw new Error("legacy_m03_payload_conflict");
    saved = await tx.historicalRecord.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantId, id: saved.id } } });
  }
  if (yardId === undefined) return saved;
  const link = {
    tenant_id: tenantId, historical_record_id: saved.id, target_entity_type: "Yard", relation: "record_yard",
  };
  const linked = await tx.historicalLink.findMany({ where: link, select: { target_entity_id: true } });
  if (linked.some(({ target_entity_id }) => target_entity_id !== yardId)) throw new Error("legacy_m03_yard_conflict");
  if (yardId && linked.length === 0) {
    const key = { ...link, target_entity_id: yardId };
    await tx.historicalLink.upsert({
      where: { tenant_id_historical_record_id_target_entity_type_target_entity_id_relation: key },
      create: {
        ...key, match_confidence: "exact", import_batch_id: batch.id,
        created_by: saved.created_by, updated_by: saved.updated_by,
      },
      update: {},
    });
  }
  return saved;
}

function assertM03Projection(table: LegacyArchiveSourceTable, payload: unknown, version: string): asserts payload is Readonly<Record<string, unknown>> {
  try {
    assertLegacyArchiveProjection(table, payload, version);
  } catch (error) {
    if (error instanceof LegacyArchiveProjectionError) throw new Error("legacy_m03_payload_invalid");
    throw error;
  }
}

export function assertM03RecordImage(record: LegacyHistoricalRecordInput): void {
  if (!isLegacyArchiveSourceTable(record.sourceTable)) throw new Error("legacy_m03_invalid_page");
  assertM03Projection(record.sourceTable, record.payload, record.payloadSchemaVersion);
  if (sanitizeLegacyCardRow(record.payload, record.sourceTable) !== record.payload
    || isLegacyCardRedaction(record.sourceKey) || record.recordMaps.some((map) => isLegacyCardRedaction(map.sourceKey))) {
    throw new Error("legacy_archive_sensitive_payload");
  }
  if (createHash("sha256").update(canonicalJson(record.payload), "utf8").digest("hex") !== record.integritySha256) {
    throw new Error("legacy_m03_payload_hash_mismatch");
  }
}
