// B-GRV-VEICULO-CUSTODIA-VIRADA — arnês comum das suítes `b-grv-custodia-virada-db` e `-modelos-db`.
// Organização, usuário, lote-semente, processo de custódia, a entrada do runner pela porta de produção (M14 vazio +
// projeção do M02) e a leitura da cadeia assinada (eventos, head, cross-anchor e verifyChain). Dados sintéticos, sem
// pessoa real; instantes fixos, sem relógio.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../src/database/rls.js";
import { provisionYardChecklistTemplates } from "../../src/modules/checklists/yard-checklist.provisioning.js";
import { verifyChain } from "../../src/modules/impound/impound.hashchain.js";
import { PrismaImpoundRepository, RlsPrismaImpoundRepository } from "../../src/modules/impound/impound-prisma.repository.js";
import { LegacyImportBatchRunner } from "../../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_M02_TABLE_SPECS } from "../../src/modules/legacy-import/importers/m02.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../../src/modules/legacy-import/legacy-import-prisma.repository.js";

export const SOURCE_SYSTEM = "legacy-synthetic";
export const SNAPSHOT_DATE = "2026-12-01";

export type GrvTenant = {
  readonly tenantId: string;
  readonly userId: string;
  readonly seedBatchId: string;
};

const SPEC_BY_TABLE: ReadonlyMap<string, (typeof LEGACY_M02_TABLE_SPECS)[number]> = new Map(
  LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec]),
);

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

const M14_COLUMNS = compileLegacyColumnPlan(readInventory());
const M14_TABLES = (() => {
  const byTable = new Map<string, (typeof M14_COLUMNS)[number][]>();
  for (const column of M14_COLUMNS) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  return [...byTable.keys()].sort().map((name) => {
    const selected = byTable.get(name)!;
    const key =
      selected.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ??
      selected[0]!.column;
    return { name, keyColumns: [key], rows: [] as readonly Record<string, unknown>[] };
  });
})();
const M14_MANIFEST = Object.fromEntries(M14_TABLES.map((table) => [table.name, table.rows.length]));

/** Linha de vistoria mínima: todas as colunas vazias, chave, veículo, sentido E, data civil e hora (São Paulo). */
export function inspectionRow(
  table: string,
  key: string,
  vehicleSourceKey: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const spec = SPEC_BY_TABLE.get(table)!;
  return {
    ...Object.fromEntries(spec.columns.map((column) => [column, null])),
    [spec.keyColumn]: key,
    [spec.vehicleColumn]: vehicleSourceKey,
    [spec.directionColumn]: "E",
    [spec.dateColumn]: "2023-04-10",
    ...(spec.timeColumn === null ? {} : { [spec.timeColumn]: "14:30" }),
    ...overrides,
  };
}

/** Entrada do runner pela porta de produção: M14 vazio + a projeção do M02 por tabela. */
export function m02RunnerInput(tenantId: string, tables: readonly { name: string; rows: readonly Record<string, unknown>[] }[]) {
  return {
    tenantId,
    sourceSystem: SOURCE_SYSTEM,
    sourceSnapshot: "synthetic-grv-snapshot",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive" as const,
    columns: M14_COLUMNS,
    tables: M14_TABLES,
    manifest: M14_MANIFEST,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
    m02Projection: { snapshotDate: SNAPSHOT_DATE, tables },
  };
}

export function runnerFor(client: PrismaClient): { readonly repo: PrismaLegacyImportRepository; readonly runner: LegacyImportBatchRunner } {
  const repo = new PrismaLegacyImportRepository(client);
  return { repo, runner: new LegacyImportBatchRunner(repo) };
}

/** Organização sintética com usuário e lote-semente; `created` recebe o id para a limpeza do `after`. */
export async function createGrvTenant(admin: PrismaClient, tag: string, created: string[]): Promise<GrvTenant> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await admin.tenant.create({ data: { name: `Custodia GRV ${tag} ${suffix}`, slug: `grvcust-${tag}-${suffix}` } });
  created.push(tenant.id);
  const user = await withTenantRls(admin, tenant.id, (tx) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `grvcust-${tag}-${suffix}@example.test` } }),
  );
  const batch = await withTenantRls(admin, tenant.id, (tx) =>
    tx.legacyImportBatch.create({
      data: {
        tenant_id: tenant.id,
        source_snapshot: "synthetic-seed-snapshot",
        extractor_version: "extractor-v1",
        transformer_version: "transformer-v1",
        dictionary_version: "dictionary-v1",
        scope: "archive",
      },
    }),
  );
  return { tenantId: tenant.id, userId: user.id, seedBatchId: batch.id };
}

/** Lote novo da mesma organização: cada passada da migração é um lote próprio. */
export async function newImportBatch(admin: PrismaClient, tenant: GrvTenant): Promise<GrvTenant> {
  const batch = await withTenantRls(admin, tenant.tenantId, (tx) =>
    tx.legacyImportBatch.create({
      data: {
        tenant_id: tenant.tenantId,
        source_snapshot: "synthetic-next-pass-snapshot",
        extractor_version: "extractor-v1",
        transformer_version: "transformer-v1",
        dictionary_version: "dictionary-v1",
        scope: "archive",
      },
    }),
  );
  return { ...tenant, seedBatchId: batch.id };
}

/** As 4 cópias correntes de pátio pela porta real de provisionamento (a mesma do módulo ligado). */
export async function provisionCurrentYardTemplates(admin: PrismaClient, tenant: GrvTenant) {
  return withTenantRls(admin, tenant.tenantId, (tx) =>
    provisionYardChecklistTemplates(tx, { tenantId: tenant.tenantId, actorUserId: tenant.userId, trigger: "seed" }),
  );
}

/** Processo de custódia sintético (um pátio = um processo aqui): o mesmo molde das suítes 15a/15b. */
export async function seedImpoundProcess(admin: PrismaClient, tenantId: string, tag: string): Promise<string> {
  return withTenantRls(admin, tenantId, async (tx) => {
    const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria sintetica ${tag}` } });
    const profile = await tx.jurisdictionProfile.create({
      data: {
        tenant_id: tenantId,
        name: `Perfil sintético ${tag}`,
        scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        daily_service_catalog_id: service.id,
      },
    });
    const process = await tx.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        profile_id: profile.id,
        origin_authority: "Autoridade sintetica",
        vehicle_unidentified: true,
        unidentified_reason: "Em identificacao",
        status: "LOTTED",
        entered_at: new Date("2019-01-01T00:00:00.000Z"),
        custody_seq_head: 0,
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_daily_service_catalog_id: service.id,
        regime_release_requirements: [],
      },
    });
    return process.id;
  });
}

/** Evento datado do legado gravado pela porta real da cadeia assinada (o mesmo escritor do importador). */
export async function seedLegacyCustodyEvent(
  admin: PrismaClient,
  tenantId: string,
  input: {
    readonly processId: string;
    readonly episodeSourceKey: string;
    readonly vehicleSourceKey: string;
    readonly legacyEventType: "ENTRY" | "EXIT";
    readonly occurredAt: string;
  },
): Promise<void> {
  await withTenantRls(admin, tenantId, (tx) =>
    new PrismaImpoundRepository(tx).appendLegacyImportEventOnce({
      tenantId,
      processId: input.processId,
      sourceSystem: SOURCE_SYSTEM,
      episodeSourceKey: input.episodeSourceKey,
      vehicleSourceKey: input.vehicleSourceKey,
      legacyEventType: input.legacyEventType,
      occurredAt: new Date(input.occurredAt),
      actorId: null,
    }),
  );
}

export type ChainState = {
  readonly events: readonly { readonly id: string; readonly seq: number; readonly hash: string; readonly type: string; readonly payload: unknown; readonly occurredAt: string }[];
  readonly headSeq: number;
  readonly headHash: string | null;
  readonly anchors: readonly { readonly seq: number; readonly hash: string }[];
  readonly valid: boolean;
};

/** Estado da cadeia do processo: eventos, âncora do agregado, cross-anchor em audit_logs e o verifyChain real. */
export async function readChain(admin: PrismaClient, tenantId: string, processId: string): Promise<ChainState> {
  const snapshot = await new RlsPrismaImpoundRepository(admin).readChainSnapshot(tenantId, processId);
  assert.ok(snapshot, "o processo existe");
  const verdict = verifyChain({ tenantId, processId, events: snapshot.events, head: snapshot.head, crossAnchors: snapshot.crossAnchors });
  return {
    events: snapshot.events.map((event) => ({
      id: event.id,
      seq: event.seq,
      hash: event.hash,
      type: event.type,
      payload: event.payload,
      occurredAt: new Date(event.occurredAt).toISOString(),
    })),
    headSeq: snapshot.head.seq,
    headHash: snapshot.head.hash,
    anchors: snapshot.crossAnchors.map((anchor) => ({ seq: anchor.seq, hash: anchor.hash })),
    valid: verdict.valid,
  };
}

/**
 * Limpeza das organizações sintéticas. `custody_events` é append-only por gatilho: a manutenção usa
 * `session_replication_role = replica` (só superusuário), o mesmo caminho das suítes de leilão.
 */
const CLEANUP_TABLES = [
  "audit_logs",
  "cloud_usage_events",
  "impound_process_checklist_links",
  "legacy_inspection_maps",
  "checklist_run_answers",
  "checklist_runs",
  "historical_attachments",
  "attachments",
  "legacy_import_issues",
  "legacy_record_maps",
  "historical_records",
  "custody_events",
  "impound_processes",
  "jurisdiction_profiles",
  "service_catalog",
  "checklist_applicability_rules",
  "checklist_template_components",
  "checklist_templates",
  "legacy_import_batches",
  "users",
] as const;

export async function cleanupGrvTenants(admin: PrismaClient, all: readonly string[]): Promise<void> {
  const ids = [...all];
  if (ids.length === 0) return;
  await admin.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      for (const table of CLEANUP_TABLES) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenant_id" = ANY($1::uuid[])`, ids);
      }
      await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE "id" = ANY($1::uuid[])`, ids);
    },
    { timeout: 120_000 },
  );
}
