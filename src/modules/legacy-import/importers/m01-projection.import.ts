import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { lockAndAssertLegacyImportLease } from "../legacy-import-lease.js";
import { normalizeLegacySourceKey } from "../dictionaries/index.js";
import { PROMOTION_LINK_RELATION } from "../../legacy-archive/legacy-archive-promotion.types.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "../legacy-import-issues.service.js";
import { claimLegacyImportBranchForWrite } from "../legacy-import-branch-binding.js";
import type { LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import type {
  LegacyImportLeaseIdentity,
  LegacyM01ProjectionCounters,
  LegacyM01LinkPlan,
  M01ExcludedSignal,
  ProjectLegacyM01ProcessesInput,
} from "../legacy-import.types.js";
import { M01_EXCLUDED_SIGNALS } from "../legacy-import.types.js";
import {
  assertM01ExcludedSignals,
  hasM01PaymentDate,
  planM01Projection,
  type LegacyM01ProjectionRecord,
  type M01ProjectionStep,
} from "./m01-projection.js";

import { planM01Restrictions } from "./m01-restrictions.js";

export const LEGACY_M01_SLICE_SIZE = 50;

/**
 * B-LEG-M06-08 — porta da gravação da venda importada, injetada: ela escreve na cadeia da custódia, e o caminho de carga não
 * importa aquele módulo (B-LEG-M14-05 C2/C4). Quem compõe passa `applyLegacySaleTx` (`m06-legacy-sale.ts`).
 */
export type LegacySaleWriter = (
  tx: Prisma.TransactionClient,
  context: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly sourceSystem: string;
    readonly cutoverDate: string;
    readonly yardTimeZone: string;
    readonly record: LegacyM01ProjectionRecord;
  },
  createProcess: (frozenAt: Date, recordSale: (processId: string) => Promise<void>) => Promise<string>,
  review: (reason: string) => Promise<void>,
) => Promise<string>;

type ArchivedM01Vehicle = LegacyM01ProjectionRecord & { readonly recordId: string };
type M01Hold = { readonly issueCode: LegacyImportIssueCode; readonly reason: string };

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
  saleWriter?: LegacySaleWriter,
  onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
  guardLoad?: import("../legacy-import-prisma.repository.js").GuardLegacyLoad,
): Promise<LegacyM01ProjectionCounters> {
  assertM01ExcludedSignals(input.excludedSignals);
  const { archived, additional, sourceSnapshot } = await withTenantRls(client, tenantId, async (tx) => {
    const batch = await tx.legacyImportBatch.findFirst({
      where: { tenant_id: tenantId, id: input.importBatchId },
      select: { source_snapshot: true },
    });
    if (!batch) throw new Error("legacy_import_batch_not_found");
    // O acervo conserva o primeiro lote que gravou cada ficha do snapshot.
    const snapshot = {
      tenant_id: tenantId,
      source_system: input.sourceSystem,
      import_batch: { is: { tenant_id: tenantId, source_snapshot: batch.source_snapshot } },
    };
    const archived = await tx.historicalRecord.findMany({
      where: { ...snapshot, source_table: "veiculos", payload_schema_version: "veiculos@2" },
      select: { id: true, source_key: true, payload: true },
      orderBy: { source_key: "asc" },
    });
    if (archived.length === 0) throw new Error("legacy_m01_source_empty");
    const additional = await tx.historicalRecord.findMany({
      where: { ...snapshot, source_table: "veiculos_adicional" },
      select: { payload: true },
    });
    if (additional.length === 0) throw new Error("legacy_m01_restrictions_source_missing");
    return { archived, additional, sourceSnapshot: batch.source_snapshot };
  });
  const records: ArchivedM01Vehicle[] = archived.map((row) => ({
    ...jsonObject(row.payload),
    sourceKey: row.source_key,
    recordId: row.id,
  }));
  const restrictionsByVehicle = planM01Restrictions(additional.map((row) => jsonObject(row.payload)), records);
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

  // Levantamento pela metade esconderia dinheiro de excluído: recusa antes de escrever qualquer processo.
  if (steps.some((step) => step.kind === "excluded" && !input.excludedSignals.has(step.sourceKey))) {
    throw new Error("legacy_m01_excluded_signals_incomplete");
  }

  const totals = emptyCounters();
  const holds = new Map<string, M01Hold>();
  for (let start = 0; start < records.length; start += LEGACY_M01_SLICE_SIZE) {
    const slice = records.slice(start, start + LEGACY_M01_SLICE_SIZE).map((record, index) => ({
      record,
      step: steps[start + index]!,
    }));
    const current = await withTenantRls(client, tenantId, async (tx) => {
      await guardLoad?.(tx, tenantId, input.importBatchId);
      const recordIds = slice.map(({ record }) => record.recordId);
      const promoted = await tx.historicalLink.findMany({
        where: { tenant_id: tenantId, relation: PROMOTION_LINK_RELATION, historical_record_id: { in: recordIds } },
        select: { historical_record_id: true },
      });
      const yardIds = slice.flatMap(({ step }) => (step.kind === "process" ? [step.yardId] : []));
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: [...new Set(yardIds)] } },
        select: { id: true, branch_id: true, timezone: true },
      });
      const yardsById = new Map(yards.map((yard) => [yard.id.toLowerCase(), yard]));
      return applySlice(
        tx, tenantId, input, lease, slice, new Set(promoted.map((link) => link.historical_record_id)), yardsById, restrictionsByVehicle, saleWriter, holds);
    });
    for (const field of ["total", "projected", "held", "alreadyLoaded", "excluded"] as const) totals[field] += current[field];
    for (const field of ["pendingByReason", "excludedByReason", "noticesByReason"] as const) {
      for (const [reason, count] of Object.entries(current[field])) addReason(totals[field], reason, count);
    }
  }
  const excluded = new Set(steps.filter(({ kind }) => kind === "excluded").map(({ sourceKey }) => sourceKey));
  const eligibleKeys = archived.map(({ source_key }) => source_key).filter((key) => !excluded.has(key));
  await assertPersistedM01VehicleCoverage(client, tenantId, input, lease, sourceSnapshot, eligibleKeys, holds, guardLoad);
  onLinkPlan?.({ sourceSnapshot, steps, holds });
  return totals;
}

function m01ProcessMapWhere(tenantId: string, sourceSystem: string, sourceKeys: string[]): Prisma.LegacyRecordMapWhereInput {
  return {
    tenant_id: tenantId,
    source_system: sourceSystem,
    source_table: "veiculos",
    target_model: "ImpoundProcess",
    source_key: { in: sourceKeys },
  };
}

async function assertPersistedM01VehicleCoverage(
  client: PrismaClient,
  tenantId: string,
  input: ProjectLegacyM01ProcessesInput,
  lease: LegacyImportLeaseIdentity,
  sourceSnapshot: string,
  eligibleKeys: readonly string[],
  holds: ReadonlyMap<string, M01Hold>,
  guardLoad?: import("../legacy-import-prisma.repository.js").GuardLegacyLoad,
): Promise<void> {
  const importBatch = { is: { tenant_id: tenantId, source_snapshot: sourceSnapshot } };
  for (let start = 0; start < eligibleKeys.length; start += LEGACY_M01_SLICE_SIZE) {
    const keys = eligibleKeys.slice(start, start + LEGACY_M01_SLICE_SIZE);
    await withTenantRls(client, tenantId, async (tx) => {
      await guardLoad?.(tx, tenantId, input.importBatchId);
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const maps = await tx.legacyRecordMap.findMany({
        where: { ...m01ProcessMapWhere(tenantId, input.sourceSystem, keys), import_batch: importBatch },
        select: { source_key: true, target_id: true },
      });
      const processes = await tx.impoundProcess.findMany({
        where: { tenant_id: tenantId, id: { in: maps.map(({ target_id }) => target_id) } },
        select: { id: true },
      });
      const processIds = new Set(processes.map(({ id }) => id));
      const mapped = new Set(maps.filter(({ target_id }) => processIds.has(target_id)).map(({ source_key }) => source_key));
      const expectedIssues = keys.filter((key) => !mapped.has(key)).map((key) => {
        const hold = holds.get(key);
        if (!hold) throw new Error("legacy_m01_vehicle_coverage_missing");
        return { ref: legacyIssueKeyRef(input.sourceSystem, "veiculos", key), ...hold };
      });
      if (expectedIssues.length === 0) return;
      const persisted = await tx.legacyImportIssue.findMany({
        where: {
          tenant_id: tenantId, import_batch: importBatch, source_table: "veiculos", state: "open",
          OR: expectedIssues.map(({ ref, issueCode }) => ({ source_key_ref: ref, issue_code: issueCode })),
        },
        select: { source_key_ref: true, issue_code: true, reason: true },
      });
      if (expectedIssues.some(({ ref, issueCode, reason }) => !persisted.some((issue) =>
        issue.source_key_ref === ref && issue.issue_code === issueCode && issue.reason.split(";").includes(reason)))) {
        throw new Error("legacy_m01_vehicle_coverage_missing");
      }
    });
  }
}

type MutableM01Counters = {
  -readonly [Field in keyof LegacyM01ProjectionCounters]: LegacyM01ProjectionCounters[Field] extends number
    ? number
    : Record<string, number>;
};

function emptyCounters(): MutableM01Counters {
  return {
    total: 0, projected: 0, held: 0, alreadyLoaded: 0, excluded: 0,
    pendingByReason: {}, excludedByReason: {}, noticesByReason: {},
  };
}

function addReason(target: Record<string, number>, reason: string, count = 1): void {
  target[reason] = (target[reason] ?? 0) + count;
}

function excludedReason(moneySignals: readonly M01ExcludedSignal[]): string {
  return ["excluido_no_antigo", ...moneySignals].join(";");
}

async function applySlice(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM01ProcessesInput,
  lease: LegacyImportLeaseIdentity,
  slice: readonly { readonly record: ArchivedM01Vehicle; readonly step: M01ProjectionStep }[],
  promotedRecordIds: ReadonlySet<string>,
  yardsById: ReadonlyMap<string, { readonly branch_id: string | null; readonly timezone: string }>,
  restrictionsByVehicle: ReturnType<typeof planM01Restrictions>,
  saleWriter: LegacySaleWriter | undefined,
  holds: Map<string, M01Hold>,
): Promise<LegacyM01ProjectionCounters> {
  await lockAndAssertLegacyImportLease(tx, tenantId, lease);
  const sliceKeys = slice.map(({ record }) => record.sourceKey);
  const maps = await tx.legacyRecordMap.findMany({
    where: m01ProcessMapWhere(tenantId, input.sourceSystem, sliceKeys),
    select: { source_key: true, target_id: true, import_batch_id: true },
  });
  const existingBySourceKey = new Map<string, { readonly targetId: string; readonly importBatchId: string | null }[]>();
  for (const map of maps) {
    const targets = existingBySourceKey.get(map.source_key) ?? [];
    targets.push({ targetId: map.target_id, importBatchId: map.import_batch_id });
    existingBySourceKey.set(map.source_key, targets);
  }

  const claimedBranches = new Set<string>();
  const ensureBranchClaim = async (branchId: string): Promise<void> => {
    if (claimedBranches.has(branchId)) return;
    await claimLegacyImportBranchForWrite(tx, tenantId, branchId);
    claimedBranches.add(branchId);
  };

  const counters = emptyCounters();
  counters.total = slice.length;
  const recordIssue = async (
    sourceKey: string,
    issueCode: LegacyImportIssueCode,
    severity: "review" | "info",
    reason: string,
  ) => {
    await upsertLegacyImportIssuePreservingReasons(tx, {
      tenantId,
      importBatchId: input.importBatchId,
      issue: {
        sourceTable: "veiculos",
        sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, "veiculos", sourceKey),
        issueCode,
        severity,
        reason,
      },
      actorUserId: input.actorUserId ?? null,
    });
  };
  const hold = async (sourceKey: string, issueCode: LegacyImportIssueCode, reason: string) => {
    await recordIssue(sourceKey, issueCode, "review", reason);
    holds.set(sourceKey, { issueCode, reason });
    counters.held += 1;
    addReason(counters.pendingByReason, reason);
  };
  /** Excluído que alguém precisa conferir: vai para a lista sem contar como espera. */
  const notice = async (sourceKey: string, reason: string) => {
    await recordIssue(sourceKey, "AMBIGUOUS_OPEN_STATE", "review", reason);
    addReason(counters.noticesByReason, reason);
  };

  for (const { record, step } of slice) {
    const mapped = existingBySourceKey.get(record.sourceKey) ?? [];
    if (step.kind === "excluded") {
      const signals = new Set(input.excludedSignals.get(record.sourceKey));
      if (hasM01PaymentDate(record)) signals.add("dinheiro_recebido");
      counters.excluded += 1;
      addReason(counters.excludedByReason, M01_EXCLUDED_SIGNALS.find((signal) => signals.has(signal)) ?? "nada_preso");
      const moneySignals = M01_EXCLUDED_SIGNALS.filter((signal) => signal !== "foto_ou_vistoria" && signals.has(signal));
      if (mapped.length > 0) await notice(record.sourceKey, "excluido_no_antigo_depois_da_carga");
      if (moneySignals.length > 0) await notice(record.sourceKey, excludedReason(moneySignals));
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    if (mapped.length === 1) {
      if (mapped[0]!.importBatchId === input.importBatchId) {
        counters.alreadyLoaded += 1;
        await legacyM01ProjectionFailpoint?.(record.sourceKey);
        continue;
      }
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
    if (promotedRecordIds.has(record.recordId)) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "ja_promovido_do_arquivo");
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
    const releaseRequirements = profile.release_requirements;
    if (!Array.isArray(releaseRequirements)) {
      await hold(record.sourceKey, "ORPHAN_PARENT", "perfil_regime_invalido");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    // Pátio de outra filial não recebe processo; corrigida a filial do pátio, a retomada do lote o cria.
    const yard = yardsById.get(step.yardId.toLowerCase());
    if (!yard || yard.branch_id?.toLowerCase() !== step.branchId.toLowerCase()) {
      await hold(record.sourceKey, "PATIO_FILIAL_DIVERGENTE", "filial_do_patio_divergente");
      await legacyM01ProjectionFailpoint?.(record.sourceKey);
      continue;
    }
    await ensureBranchClaim(step.branchId);
    const checkedProfile = { ...profile, release_requirements: releaseRequirements };
    let processId: string;
    if (step.status === "AUCTION_CLOSED") {
      if (!input.actorUserId) throw new Error("legacy_sale_actor_required");
      // Sem quem grave a venda, a carga para: processo leiloado sem a venda pareceria veículo a repartir.
      if (!saleWriter) throw new Error("legacy_sale_writer_required");
      processId = await saleWriter(tx, {
        tenantId,
        actorUserId: input.actorUserId,
        sourceSystem: input.sourceSystem,
        cutoverDate: input.cutoverDate,
        yardTimeZone: yard.timezone,
        record,
      }, (frozenAt, recordSale) => createM01ProcessTx(tx, tenantId, input, step, checkedProfile, { frozenAt, recordSale }),
      (reason) => notice(record.sourceKey, reason));
    } else {
      processId = await createM01ProcessTx(tx, tenantId, input, step, checkedProfile);
    }
    const restrictionPlan = restrictionsByVehicle.get(record.sourceKey);
    for (const restriction of restrictionPlan?.restrictions ?? []) {
      await tx.processLegalRestriction.create({ data: {
        tenant_id: tenantId, process_id: processId, type: restriction.type, origin: "MANUAL",
        reason: "Registrado no sistema antigo", valid_from: new Date(`${input.cutoverDate}T00:00:00.000Z`),
        legacy_block_code: restriction.legacyBlockCode ?? null,
        created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
      } });
    }
    for (const warning of restrictionPlan?.notices ?? []) await notice(record.sourceKey, warning);
    counters.projected += 1;
    // Aviso não segura a carga nem conta como espera: o processo nasceu.
    if (step.notices.length > 0) {
      await recordIssue(record.sourceKey, "AMBIGUOUS_OPEN_STATE", "info", step.notices.join(";"));
      for (const reason of step.notices) addReason(counters.noticesByReason, reason);
    }
    await legacyM01ProjectionFailpoint?.(record.sourceKey);
  }
  return counters;
}

export async function createM01ProcessTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyM01ProcessesInput,
  step: Extract<M01ProjectionStep, { kind: "process" }>,
  profile: Prisma.JurisdictionProfileGetPayload<{
    include: { daily_service_catalog: { select: { free_allowance: true; quantity_cap: true } } };
  }> & { release_requirements: Prisma.InputJsonArray },
  sale?: { frozenAt: Date; recordSale: (processId: string) => Promise<void> },
): Promise<string> {
  const process = await tx.impoundProcess.create({
    data: {
      tenant_id: tenantId,
      vehicle_plate: step.identity.plate,
      vehicle_chassis: step.identity.chassis,
      vehicle_renavam: step.identity.renavam,
      vehicle_brand: step.identity.brand,
      vehicle_model: step.identity.model,
      vehicle_color: step.identity.color,
      vehicle_year: step.identity.year,
      engine_number: step.identity.engineNumber,
      seal_number: step.identity.sealNumber,
      vehicle_unidentified: step.identity.unidentifiedReason !== null,
      unidentified_reason: step.identity.unidentifiedReason,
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
      frozen_at: sale?.frozenAt ?? null,
      entered_at: step.enteredAt === null ? null : new Date(step.enteredAt),
      declared_entered_at: step.declaredEnteredAt === null ? null : new Date(step.declaredEnteredAt),
      origin_authority: step.originAuthority,
      custody_seq_head: 0,
      custody_hash_head: null,
      created_by: input.actorUserId ?? null,
      updated_by: input.actorUserId ?? null,
    },
  });
  await sale?.recordSale(process.id);
  await tx.legacyRecordMap.create({
    data: buildM01MapData({
      tenantId,
      sourceSystem: input.sourceSystem,
      sourceKey: step.sourceKey,
      targetId: process.id,
      importBatchId: input.importBatchId,
      actorUserId: input.actorUserId,
    }),
  });
  return process.id;
}

function jsonObject(value: Prisma.JsonValue): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}
