import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { lockAndAssertLegacyImportLease } from "../legacy-import-lease.js";
import { normalizeLegacySourceKey } from "../dictionaries/index.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import type {
  LegacyImportLeaseIdentity,
  LegacyM01ProjectionCounters,
  ProjectLegacyM01ProcessesInput,
} from "../legacy-import.types.js";
import {
  planM01Projection,
  type LegacyM01ProjectionRecord,
  type M01ProjectionStep,
} from "./m01-projection.js";

export const LEGACY_M01_SLICE_SIZE = 50;

let legacyM01ProjectionFailpoint: ((sourceKey: string) => Promise<void> | void) | null = null;

export function setLegacyM01ProjectionFailpointForTests(
  failpoint: ((sourceKey: string) => Promise<void> | void) | null,
): void {
  legacyM01ProjectionFailpoint = failpoint;
}

export function buildM01MapData(input: {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly sourceKey: string;
  readonly targetId: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
}): Prisma.LegacyRecordMapUncheckedCreateInput {
  return {
    tenant_id: input.tenantId,
    source_system: input.sourceSystem,
    source_table: "veiculos",
    source_key: input.sourceKey,
    source_key_normalized: normalizeLegacySourceKey(input.sourceKey),
    target_model: "ImpoundProcess",
    target_id: input.targetId,
    relation_type: "1:1",
    import_batch_id: input.importBatchId,
    created_by: input.actorUserId ?? null,
    updated_by: input.actorUserId ?? null,
  };
}

export async function applyLegacyM01Projection(
  client: PrismaClient,
  tenantId: string,
  input: ProjectLegacyM01ProcessesInput,
  lease: LegacyImportLeaseIdentity,
): Promise<LegacyM01ProjectionCounters> {
  const archived = await withTenantRls(client, tenantId, (tx) =>
    tx.historicalRecord.findMany({
      where: {
        tenant_id: tenantId,
        import_batch_id: input.importBatchId,
        source_table: "veiculos",
        payload_schema_version: "veiculos@2",
      },
      select: { source_key: true, payload: true },
      orderBy: { source_key: "asc" },
    }),
  );
  const records: LegacyM01ProjectionRecord[] = archived.map((row) => ({
    ...jsonObject(row.payload),
    sourceKey: row.source_key,
  }));
  const steps = planM01Projection(records, {
    actorTenantId: tenantId,
    statusMap: input.statusMap,
    yardMap: input.yardMap,
    testYardKeys: input.testYardKeys,
    branchMap: input.branchMap,
    profileByYardMap: input.profileByYardMap,
    originAuthorityMap: input.originAuthorityMap,
    cutoverDate: input.cutoverDate,
  });

  const totals = { total: 0, projected: 0, held: 0, pendingByReason: {} as Record<string, number> };
  for (let start = 0; start < records.length; start += LEGACY_M01_SLICE_SIZE) {
    const slice = records.slice(start, start + LEGACY_M01_SLICE_SIZE).map((record, index) => ({
      record,
      step: steps[start + index]!,
    }));
    const current = await withTenantRls(client, tenantId, (tx) => applySlice(tx, tenantId, input, lease, slice));
    totals.total += current.total;
    totals.projected += current.projected;
    totals.held += current.held;
    for (const [reason, count] of Object.entries(current.pendingByReason)) {
      totals.pendingByReason[reason] = (totals.pendingByReason[reason] ?? 0) + count;
    }
  }
  return totals;
}

async function applySlice(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM01ProcessesInput,
  lease: LegacyImportLeaseIdentity,
  slice: readonly { readonly record: LegacyM01ProjectionRecord; readonly step: M01ProjectionStep }[],
): Promise<LegacyM01ProjectionCounters> {
  await lockAndAssertLegacyImportLease(tx, tenantId, lease);
  const sliceKeys = slice.map(({ record }) => record.sourceKey);
  const maps = await tx.legacyRecordMap.findMany({
    where: {
      tenant_id: tenantId,
      source_system: input.sourceSystem,
      source_table: "veiculos",
      target_model: "ImpoundProcess",
      source_key: { in: sliceKeys },
    },
    select: { source_key: true, target_id: true },
  });
  const existingBySourceKey = new Map<string, string[]>();
  for (const map of maps) {
    const targets = existingBySourceKey.get(map.source_key) ?? [];
    targets.push(map.target_id);
    existingBySourceKey.set(map.source_key, targets);
  }

  let projected = 0;
  let held = 0;
  const pendingByReason: Record<string, number> = {};
  const hold = async (sourceKey: string, issueCode: LegacyImportIssueCode, reason: string) => {
    await upsertLegacyImportIssuePreservingReasons(tx, {
      tenantId,
      importBatchId: input.importBatchId,
      issue: {
        sourceTable: "veiculos",
        sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, "veiculos", sourceKey),
        issueCode,
        severity: "review",
        reason,
      },
      actorUserId: input.actorUserId ?? null,
    });
    held += 1;
    pendingByReason[reason] = (pendingByReason[reason] ?? 0) + 1;
  };

  for (const { record, step } of slice) {
    const mapped = existingBySourceKey.get(record.sourceKey) ?? [];
    if (mapped.length === 1) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "duplicado_destino_existente");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    if (mapped.length > 1) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "vinculo_ambiguo");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    if (step.kind === "hold") {
      await hold(record.sourceKey, step.issueCode, step.reason);
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }

    const profile = await tx.jurisdictionProfile.findFirst({
      where: { tenant_id: tenantId, id: step.profileId },
      include: { daily_service_catalog: { select: { free_allowance: true, quantity_cap: true } } },
    });
    if (!profile) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "perfil_nao_mapeado");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    if (!Array.isArray(profile.release_requirements)) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "perfil_regime_invalido");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    const process = await tx.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        vehicle_unidentified: true,
        unidentified_reason: "legacy_projection_without_identity",
        yard_id: step.yardId,
        profile_id: profile.id,
        branch_id: step.branchId,
        regime_scope: profile.scope,
        regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap,
        regime_release_requirements: profile.release_requirements,
        regime_daily_service_catalog_id: profile.daily_service_catalog_id,
        regime_daily_date_midnight_rule: profile.daily_date_midnight_rule,
        regime_daily_date_overnight_rule: profile.daily_date_overnight_rule,
        regime_daily_free_allowance: profile.daily_service_catalog?.free_allowance ?? null,
        regime_daily_quantity_cap: profile.daily_service_catalog?.quantity_cap ?? null,
        regime_entry_composition_required: profile.entry_composition_required,
        status: step.status,
        entered_at: step.enteredAt === null ? null : new Date(step.enteredAt),
        declared_entered_at: step.declaredEnteredAt === null ? null : new Date(step.declaredEnteredAt),
        origin_authority: step.originAuthority,
        custody_seq_head: 0,
        custody_hash_head: null,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      },
    });
    await tx.legacyRecordMap.create({
      data: buildM01MapData({
        tenantId,
        sourceSystem: input.sourceSystem,
        sourceKey: record.sourceKey,
        targetId: process.id,
        importBatchId: input.importBatchId,
        actorUserId: input.actorUserId,
      }),
    });
    projected += 1;
    await legacyM01ProjectionFailpoint?.(record.sourceKey);
  }
  return { total: slice.length, projected, held, pendingByReason };
}

function jsonObject(value: Prisma.JsonValue): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}
