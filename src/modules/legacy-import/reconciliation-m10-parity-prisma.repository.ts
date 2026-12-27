import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { setTenantRlsContext } from "../../database/rls.js";
import { buildM10ParitySnapshot } from "./reconciliation-m10-parity.service.js";
import { LegacyReconciliationHttpError } from "./reconciliation.service.js";
import {
  M10_PARITY_REPORT_VERSION, type M10ParityDimension, type M10ParityMap, type M10ParityInspectionMap,
  type M10ParityReport, type M10ParityRepository, type M10ParityTargets,
} from "./reconciliation.types.js";

const dimensions = ["map_integrity", "field_parity"] as const satisfies readonly M10ParityDimension[];
const targetModels = [
  "AuthorityUnit", "ProviderVehicle", "TowDriver", "AuthorityCredential", "WorkOrder", "FieldDispatchEvent",
  "Yard", "Supplier", "GeographicCode", "Party",
];
const reportConstraint = "legacy_reconciliation_results_batch_dimension_key";
const reportColumns = ["tenant_id", "import_batch_id", "report_version", "dimension"];
type Transaction = Prisma.TransactionClient;
type LeaseRow = { import_batch_id: string; live: boolean };

export class PrismaLegacyM10ParityRepository implements M10ParityRepository {
  constructor(
    private readonly client: PrismaClient,
    private readonly failAt?: (step: string) => Promise<void> | void,
  ) {}

  async generate(tenantId: string, batchId: string, actorId: string): Promise<M10ParityReport> {
    try {
      return await this.client.$transaction(async (tx) => {
        await setTenantRlsContext(tx, tenantId);
        const lockKey = `legacy_reconciliation:${tenantId}:${batchId}`;
        await acquireNamedLockExclusive(tx, lockKey);
        const batch = await tx.legacyImportBatch.findFirst({
          where: { tenant_id: tenantId, id: batchId },
          select: { state: true },
        });
        if (batch === null) throw new LegacyReconciliationHttpError(404, "legacy_import_batch_not_found");
        if (batch.state !== "done") throw new LegacyReconciliationHttpError(409, "batch_not_done");
        await this.failAt?.("after:batch");

        const [lease = null] = await tx.$queryRaw<LeaseRow[]>`
          SELECT import_batch_id, expires_at > clock_timestamp() AS live
          FROM legacy_import_tenant_leases
          WHERE tenant_id = ${tenantId}::uuid
          FOR UPDATE
        `;
        if (lease !== null && lease.live) throw new LegacyReconciliationHttpError(409, "legacy_import_load_in_progress");
        const sentinelToken = lease === null ? randomUUID() : null;
        if (sentinelToken !== null) {
          const sentinel = await this.insertLeaseSentinel(tx, tenantId, batchId, sentinelToken);
          if (!sentinel) throw new LegacyReconciliationHttpError(409, "legacy_import_load_in_progress");
        }
        await this.failAt?.("after:lease");

        const records = await tx.historicalRecord.findMany({
          where: { tenant_id: tenantId, import_batch_id: batchId },
          select: { id: true, source_system: true, source_table: true, source_key: true, payload: true, branch_id: true },
        });
        const systems = [...new Set(records.map(({ source_system }) => source_system))];
        const maps = await tx.legacyRecordMap.findMany({
          where: {
            tenant_id: tenantId,
            target_model: { in: targetModels },
            OR: [
              { import_batch_id: batchId },
              { source_system: { in: systems } },
              { source_table: "veiculos", target_model: "WorkOrder" },
            ],
          },
          select: { source_system: true, source_table: true, source_key: true, target_model: true, target_id: true, import_batch_id: true },
        });
        const inspectionMaps = await tx.legacyInspectionMap.findMany({
          where: { tenant_id: tenantId, source_system: { in: systems } },
          select: { source_system: true, source_table: true, source_key: true, run_id: true },
        });
        const targets = await readTargets(tx, tenantId, maps, inspectionMaps);
        const snapshot = buildM10ParitySnapshot({ batchId, records, maps, inspectionMaps, targets });
        const integritySha256 = createHash("sha256").update(canonicalJson(snapshot)).digest("hex");

        let generatedAt = new Date(0);
        for (const dimension of dimensions) {
          const values = {
            status: snapshot[dimension].status === "nothing_compared" ? "blocked" : snapshot[dimension].status,
            result: snapshot[dimension].result satisfies Prisma.InputJsonValue,
            integrity_sha256: integritySha256,
            generated_by: actorId,
          };
          const updated = await tx.legacyReconciliationResult.upsert({
            where: { tenant_id_import_batch_id_report_version_dimension: {
              tenant_id: tenantId, import_batch_id: batchId, report_version: M10_PARITY_REPORT_VERSION, dimension,
            } },
            create: { ...values, tenant_id: tenantId, import_batch_id: batchId, report_version: M10_PARITY_REPORT_VERSION, dimension },
            update: values,
            select: { updated_at: true },
          });
          if (updated.updated_at > generatedAt) generatedAt = updated.updated_at;
          if (dimension === "map_integrity") {
            await this.failAt?.("upsert:map_integrity");
          } else {
            await this.failAt?.("upsert:field_parity");
          }
        }
        if (sentinelToken !== null) {
          await this.deleteLeaseSentinel(tx, tenantId, sentinelToken);
        }
        return {
          reportVersion: M10_PARITY_REPORT_VERSION,
          status: { map_integrity: snapshot.map_integrity.status, field_parity: snapshot.field_parity.status },
          overallStatus: [snapshot.map_integrity.status, snapshot.field_parity.status].includes("blocked") ? "blocked"
            : [snapshot.map_integrity.status, snapshot.field_parity.status].includes("nothing_compared") ? "nothing_compared" : "ok",
          integritySha256,
          generatedAt: generatedAt.toISOString(),
        };
      }, { isolationLevel: "RepeatableRead" });
    } catch (error) {
      if (error instanceof LegacyReconciliationHttpError) throw error;
      if (isConcurrent(error)) throw new LegacyReconciliationHttpError(409, "reconciliation_concurrent");
      throw new LegacyReconciliationHttpError(500, "reconciliation_generation_failed");
    }
  }

  private async insertLeaseSentinel(tx: Transaction, tenantId: string, batchId: string, token: string) {
    const inserted = await tx.$queryRaw<{ inserted: number }[]>`
      INSERT INTO legacy_import_tenant_leases
        (tenant_id, import_batch_id, owner_token, generation, acquired_at, heartbeat_at, expires_at, updated_at)
      SELECT ${tenantId}::uuid, ${batchId}::uuid, ${token}::uuid, 1, t - make_interval(secs => 1), t - make_interval(secs => 1), t, t
      FROM (SELECT clock_timestamp() AS t) n
      ON CONFLICT (tenant_id) DO NOTHING
      RETURNING 1 AS inserted
    `;
    return inserted.length === 1;
  }

  private async deleteLeaseSentinel(tx: Transaction, tenantId: string, token: string) {
    const deleted = await tx.$executeRaw`
      DELETE FROM legacy_import_tenant_leases
      WHERE tenant_id = ${tenantId}::uuid AND owner_token = ${token}::uuid
    `;
    if (deleted !== 1) throw new LegacyReconciliationHttpError(500, "reconciliation_generation_failed");
  }
}

async function readTargets(tx: Transaction, tenantId: string, maps: readonly M10ParityMap[],
  inspections: readonly M10ParityInspectionMap[]): Promise<M10ParityTargets> {
  type Row = { id: string } & Record<string, unknown>;
  const targets = new Map<string, Map<string, Row>>();
  const idsByModel = new Map<string, Set<string>>();
  for (const { target_model, target_id } of maps) {
    if (!idsByModel.has(target_model)) idsByModel.set(target_model, new Set());
    idsByModel.get(target_model)!.add(target_id);
  }
  idsByModel.set("ChecklistRun", new Set(inspections.flatMap(({ run_id }) => run_id ? [run_id] : [])));

  async function load(model: string, query: (ids: string[]) => Promise<Row[]>) {
    const ids = [...(idsByModel.get(model) ?? [])];
    if (ids.length === 0) return;
    const found = new Map<string, Row>();
    for (let offset = 0; offset < ids.length; offset += 5000) {
      for (const row of await query(ids.slice(offset, offset + 5000))) found.set(row.id, row);
    }
    targets.set(model, found);
  }

  const tenantWhere = (ids: string[]) => ({ tenant_id: tenantId, id: { in: ids } });
  await load("AuthorityUnit", (ids) => tx.authorityUnit.findMany({
    where: tenantWhere(ids), select: { id: true, name: true, is_active: true, parent_unit_id: true, default_yard_id: true },
  }));
  await load("AuthorityCredential", (ids) => tx.authorityCredential.findMany({
    where: tenantWhere(ids),
    select: { id: true, agent_name: true, authority_unit_id: true, registration_number: true, functional_card: true, status: true },
  }));
  await load("TowDriver", (ids) => tx.towDriver.findMany({
    where: tenantWhere(ids), select: { id: true, branch_id: true, supplier_id: true, is_active: true, user_id: true, usual_vehicle_id: true },
  }));
  const vehicles = idsByModel.get("ProviderVehicle") ?? new Set<string>();
  for (const driver of targets.get("TowDriver")?.values() ?? []) {
    if (typeof driver.usual_vehicle_id === "string") vehicles.add(driver.usual_vehicle_id);
  }
  idsByModel.set("ProviderVehicle", vehicles);
  await load("ProviderVehicle", (ids) => tx.providerVehicle.findMany({
    where: tenantWhere(ids), select: { id: true, branch_id: true, supplier_id: true, plate: true, kind: true, is_active: true, authorized_until: true },
  }));
  await load("WorkOrder", async (ids) => {
    const rows = await tx.workOrder.findMany({
      where: tenantWhere(ids),
      select: {
        id: true, status: true, removal_requested_at: true, occurrence_type: true, service_address: true,
        service_city: true, service_latitude: true, service_longitude: true, tow_km_to_delivery: true, authority_unit_id: true,
      },
    });
    return rows.map((row) => ({
      ...row,
      service_latitude: row.service_latitude?.toFixed() ?? null,
      service_longitude: row.service_longitude?.toFixed() ?? null,
      tow_km_to_delivery: row.tow_km_to_delivery?.toFixed() ?? null,
    }));
  });
  await load("FieldDispatchEvent", async (ids) => {
    const rows = await tx.fieldDispatchEvent.findMany({
      where: tenantWhere(ids),
      select: { id: true, metadata: true, dispatch: { select: { operator_user_id: true } } },
    });
    return rows.map(({ id, metadata, dispatch }) => {
      const fields = (metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)) ? metadata : {};
      return {
        id, operator_user_id: dispatch.operator_user_id,
        latitude: fields.latitude, longitude: fields.longitude, latitude_atual: fields.latitude_atual,
        longitude_atual: fields.longitude_atual, km_ate_chegada: fields.km_ate_chegada,
      };
    });
  });
  await load("Yard", (ids) => tx.yard.findMany({ where: tenantWhere(ids), select: { id: true } }));
  await load("Supplier", (ids) => tx.supplier.findMany({ where: tenantWhere(ids), select: { id: true } }));
  await load("Party", (ids) => tx.party.findMany({ where: tenantWhere(ids), select: { id: true } }));
  await load("ChecklistRun", (ids) => tx.checklistRun.findMany({ where: tenantWhere(ids), select: { id: true } }));
  await load("GeographicCode", (ids) => tx.geographicCode.findMany({
    where: { id: { in: ids }, OR: [{ tenant_id: tenantId }, { tenant_id: null }] },
    select: { id: true, name: true },
  }));
  return targets;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const properties = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${properties.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function isConcurrent(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as {
    code?: string; constraint?: string; cause?: unknown;
    meta?: {
      code?: string; target?: string | string[];
      driverAdapterError?: { cause?: { originalCode?: string; constraint?: { fields?: string[]; index?: string } } };
    };
  };
  const driver = failure.meta?.driverAdapterError?.cause;
  const codes = [failure.code, failure.meta?.code, driver?.originalCode];
  if (codes.some((code) => code === "P2034" || code === "40001" || code === "40P01")) return true;
  if (codes.some((code) => code === "P2002" || code === "23505")) {
    const targets = [failure.constraint, failure.meta?.target, driver?.constraint?.index, driver?.constraint?.fields];
    return targets.some((target) => target === reportConstraint ||
      (Array.isArray(target) && target.length === reportColumns.length && reportColumns.every((column) => target.includes(column))));
  }
  return failure.cause !== undefined && failure.cause !== error && isConcurrent(failure.cause);
}
