import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { applyLegacyM02Media } from "../src/modules/legacy-import/importers/m02-media.import.js";
import type { LegacyM02MediaPieceInput } from "../src/modules/legacy-import/importers/m02-media.js";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const DATABASE_URL = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const spec = LEGACY_M02_TABLE_SPECS.find((item) => item.name === "vistoriacarro")!;
const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line): LegacyColumnInventoryRow => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const byTable = new Map<string, typeof columns>();
for (const column of columns) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
const emptyTables = [...byTable.keys()].sort().map((name) => ({
  name,
  keyColumns: [byTable.get(name)!.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? byTable.get(name)![0]!.column],
  rows: [] as readonly Record<string, unknown>[],
}));
const manifest = Object.fromEntries(emptyTables.map((table) => [table.name, 0]));

function validRow(key: string, extras: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    ...Object.fromEntries(spec.columns.map((column) => [column, null])),
    [spec.keyColumn]: key,
    [spec.vehicleColumn]: "100",
    [spec.directionColumn]: "E",
    [spec.dateColumn]: "2023-04-10",
    [spec.timeColumn!]: "14:30",
    vi_obs: `SINTETICO-${key}`,
    ...extras,
  };
}

type Ctx = {
  tenantId: string;
  batchId: string;
  processId: string;
  admin: PrismaClient;
  role: EphemeralRole;
  runner: LegacyImportBatchRunner;
};

function runnerInput(ctx: Ctx, rows: readonly Record<string, unknown>[], existingBatchId?: string) {
  return {
    tenantId: ctx.tenantId,
    sourceSystem: SOURCE_SYSTEM,
    sourceSnapshot: "synthetic-m10-04a",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive" as const,
    columns,
    tables: emptyTables,
    manifest,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
    m02Projection: { snapshotDate: "2026-12-01", tables: [{ name: "vistoriacarro", rows }] },
    ...(existingBatchId ? { existingBatchId } : {}),
  };
}

function mediaInput(ctx: Ctx, pieces: readonly LegacyM02MediaPieceInput[], files: ReadonlyMap<string, Buffer>) {
  const stored: string[] = [];
  return {
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: ctx.batchId,
    pieces,
    copy: { async readPiece({ sourceRef }: { sourceRef: string }) { return files.get(sourceRef) ?? null; } },
    objects: {
      stored,
      async storeVerified(input: { tenantId: string; importBatchId: string; checksumSha256: string; objectKey: string }) {
        const storageKey = input.objectKey;
        stored.push(storageKey);
        return { storageProvider: "local" as const, storageKey };
      },
      async storeEncrypted(input: { tenantId: string; importBatchId: string; plaintext: Buffer }) {
        const checksumSha256 = sha(input.plaintext);
        const storageKey = `${input.tenantId}/${input.importBatchId}/${checksumSha256}`;
        stored.push(storageKey);
        return { storageProvider: "local" as const, storageKey, checksumSha256, sizeBytes: input.plaintext.length };
      },
    },
  };
}

function piece(ctx: Ctx, ref: string, overrides: Partial<LegacyM02MediaPieceInput> = {}): LegacyM02MediaPieceInput {
  return { sourceRef: ref, sourceTable: "veiculos_fotos", sourceKey: "vehicle-1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId: ctx.processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null }, ...overrides };
}

if (!DATABASE_URL) throw new Error("B-LEG-M10-04a exige DATABASE_URL no job backend-postgres");
{
  const admin = createPrismaClient(DATABASE_URL);
  const rolePromise = createEphemeralRole(admin, DATABASE_URL);
  const tenants: string[] = [];
  const roles: EphemeralRole[] = [];

  async function prepare(tag: string): Promise<Ctx> {
    const role = await rolePromise;
    if (!roles.includes(role)) roles.push(role);
    const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
    );
    assert.equal(attrs?.rolsuper, false);
    assert.equal(attrs?.rolbypassrls, false);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `M10 04a ${tag} ${suffix}`, slug: `m1004a-${tag}-${suffix}` } });
    tenants.push(tenant.id);
    await withTenantRls(admin, tenant.id, (tx) => tx.user.create({ data: { tenant_id: tenant.id, name: `Sintetico ${tag}`, email: `m1004a-${tag}-${suffix}@example.test` } }));
    const template = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "CAR")!;
    await withTenantRls(admin, tenant.id, async (tx) => {
      const row = await tx.checklistTemplate.create({ data: {
        tenant_id: tenant.id, name: template.name, type: "custom", status: "published", version: 1,
        schema: { kind: "yard_inspection", vehicleInspectionType: "CAR" }, published_at: new Date("2026-11-01T00:00:00.000Z"),
      } });
      await tx.checklistTemplateComponent.createMany({ data: template.components.map((component, orderIndex) => ({
        tenant_id: tenant.id, template_id: row.id, component_key: component.key, type: component.type,
        label: component.label, required: false, order_index: orderIndex,
        config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
        validation_rules: {}, visibility_rules: {},
      })) });
    });
    const batch = await withTenantRls(admin, tenant.id, (tx) => tx.legacyImportBatch.create({ data: {
      tenant_id: tenant.id, source_snapshot: "synthetic-seed-snapshot", extractor_version: "extractor-v1",
      transformer_version: "transformer-v1", dictionary_version: "dictionary-v1", scope: "archive",
    } }));
    const processId = await withTenantRls(admin, tenant.id, async (tx) => {
      const service = await tx.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Diaria sintetica" } });
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: "Perfil sintetico", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id,
      } });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade sintetica",
        vehicle_unidentified: true, unidentified_reason: "Em identificacao", status: "LOTTED",
        entered_at: new Date("2023-04-01T00:00:00.000Z"), custody_seq_head: 0,
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
        regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
      } });
      return process.id;
    });
    const repo = new PrismaLegacyImportRepository(role.client as PrismaClient);
    await repo.putRecordMap(tenant.id, { sourceSystem: SOURCE_SYSTEM, sourceTable: "veiculos", sourceKey: "100", targetModel: "ImpoundProcess", targetId: processId, relationType: "1:1", importBatchId: batch.id });
    return { tenantId: tenant.id, batchId: batch.id, processId, admin, role, runner: new LegacyImportBatchRunner(repo) };
  }

  after(async () => {
    if (tenants.length) {
      await admin.impoundProcessChecklistLink.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.checklistRunAnswer.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.legacyInspectionMap.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.checklistRun.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.attachment.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.checklistTemplateComponent.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.checklistTemplate.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.user.deleteMany({ where: { tenant_id: { in: tenants } } });
      await admin.tenant.deleteMany({ where: { id: { in: tenants } } });
    }
    for (const role of roles) await role.drop();
    await admin.$disconnect();
  });

  test("T04A-05: runner e importador de mídia reconciliam recibos separados", async () => {
    const ctx = await prepare("t05");
    const batch = await ctx.runner.run(runnerInput(ctx, [validRow("1")]));
    assert.equal(batch.state, "done");
    assert.deepEqual((batch.checkpoint as Record<string, unknown>).m02, { total: 1, projected: 1, held: 0 });
    const record = await admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" } });
    const map = await admin.legacyInspectionMap.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "1" } });
    assert.equal(map.historical_record_id, record.id);
    assert.ok(map.run_id);
    const answer = await admin.checklistRunAnswer.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, run_id: map.run_id! } });
    assert.equal(answer.value, "SINTETICO-1");
    const bytes = Buffer.concat([JPEG, Buffer.from("valid-t05")]);
    const media = mediaInput(ctx, [piece(ctx, "t05-photo")], new Map([["t05-photo", bytes]]));
    const receipt = await applyLegacyM02Media(ctx.role.client as PrismaClient, ctx.tenantId, media);
    assert.deepEqual(receipt, { total: 1, stored: 1, absent: 0, held: 0 });
    const manifestRow = await admin.historicalAttachment.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, manifest_ref: "t05-photo" } });
    assert.equal(manifestRow.checksum_sha256, sha(bytes));
    assert.equal((batch.checkpoint as Record<string, unknown>).m02 !== undefined, true);

    const divergent = await prepare("t05-divergent");
    const changedRead = (divergent.role.client as PrismaClient).$extends({ query: { historicalRecord: {
      async findMany({ args, query }) {
        const result = await query(args);
        return result.map((record) => record.source_key === "1" ? { ...record, payload: { ...(record.payload as Record<string, unknown>), vi_obs: "ALTERADO" } } : record);
      },
    } } }) as unknown as PrismaClient;
    const divergentRunner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(changedRead));
    await assert.rejects(() => divergentRunner.run(runnerInput(divergent, [validRow("1")])), /legacy_m02_reconciliation_mismatch/);
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: divergent.tenantId, source_table: "vistoriacarro" } }), 0);
  });

  test("T04A-06: divergência na segunda fatia desfaz só suas escritas", async () => {
    const ctx = await prepare("t06");
    const modifiedClient = (ctx.role.client as PrismaClient).$extends({ query: { historicalRecord: {
      async findMany({ args, query }) {
        const result = await query(args);
        return result.map((record) => record.source_key === "51" ? { ...record, payload: { ...(record.payload as Record<string, unknown>), vi_obs: "CORROMPIDO" } } : record);
      },
    } } }) as unknown as PrismaClient;
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(modifiedClient));
    const rows = Array.from({ length: 51 }, (_, index) => validRow(String(index + 1)));
    await assert.rejects(() => runner.run(runnerInput(ctx, rows)), /legacy_m02_reconciliation_mismatch/);
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro" } }), 50);
    assert.equal(await admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro" } }), 50);
    assert.equal(await admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }), 50);
    const batch = await admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_snapshot: "synthetic-m10-04a" } });
    assert.equal((batch.checkpoint as Record<string, unknown>).m02, undefined);
  });

  test("T04A-07: papel sem bypass não lê a organização B no contexto A", async () => {
    const a = await prepare("t07a");
    const b = await prepare("t07b");
    await b.runner.run(runnerInput(b, [validRow("1")]));
    const visible = await withTenantRls(a.role.client as PrismaClient, a.tenantId, (tx) => tx.historicalRecord.findMany({ where: { tenant_id: b.tenantId } }));
    assert.equal(visible.length, 0);
    const maps = await withTenantRls(a.role.client as PrismaClient, a.tenantId, (tx) => tx.legacyInspectionMap.findMany({ where: { tenant_id: b.tenantId } }));
    assert.equal(maps.length, 0);
    const attempted = await withTenantRls(a.role.client as PrismaClient, a.tenantId, (tx) => tx.historicalRecord.updateMany({
      where: { tenant_id: b.tenantId, source_table: "vistoriacarro", source_key: "1" },
      data: { payload_schema_version: "FORBIDDEN" },
    }));
    assert.equal(attempted.count, 0);
    const bRecord = await admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: b.tenantId, source_table: "vistoriacarro", source_key: "1" } });
    assert.equal(bRecord.payload_schema_version, "vistoriacarro@1");
    const outside = await a.runner.run({ ...runnerInput(a, []), existingBatchId: b.batchId }).then(() => "accepted", (error: Error) => error.message);
    const unknown = await a.runner.run({ ...runnerInput(a, []), existingBatchId: randomUUID() }).then(() => "accepted", (error: Error) => error.message);
    assert.equal(outside, unknown);
    assert.match(outside, /legacy_import_batch_not_found/);
  });

  test("T04A-08: replay das duas portas não duplica run, mapa, anexo nem contador", async () => {
    const ctx = await prepare("t08");
    const first = await ctx.runner.run(runnerInput(ctx, [validRow("1")]));
    const media = mediaInput(ctx, [piece(ctx, "t08-photo")], new Map([["t08-photo", Buffer.concat([JPEG, Buffer.from("replay")])]]));
    await applyLegacyM02Media(ctx.role.client as PrismaClient, ctx.tenantId, media);
    const counts = async () => ({
      runs: await admin.checklistRun.count({ where: { tenant_id: ctx.tenantId } }),
      maps: await admin.legacyInspectionMap.count({ where: { tenant_id: ctx.tenantId } }),
      attachments: await admin.historicalAttachment.count({ where: { tenant_id: ctx.tenantId } }),
    });
    const before = await counts();
    const second = await ctx.runner.run(runnerInput(ctx, [validRow("1")], first.id));
    await applyLegacyM02Media(ctx.role.client as PrismaClient, ctx.tenantId, media);
    assert.deepEqual(await counts(), before);
    assert.equal(second.rows_read, first.rows_read);
    assert.equal(second.rows_written, first.rows_written);
    assert.equal(second.rows_held, first.rows_held);
  });

  test("T04A-09: reconciliação não muda tabelas financeiras", async () => {
    const ctx = await prepare("t09");
    const census = async () => ({
      title: await admin.financialTitle.count({ where: { tenant_id: ctx.tenantId } }),
      charge: await admin.processCharge.count({ where: { tenant_id: ctx.tenantId } }),
      cloud: await admin.cloudUsageEvent.count({ where: { tenant_id: ctx.tenantId } }),
    });
    const before = await census();
    await ctx.runner.run(runnerInput(ctx, [validRow("1")]));
    assert.deepEqual(await census(), before);
  });

  test("T04A-10: só a peça verificada vira anexo aberto", async () => {
    const ctx = await prepare("t10");
    const good = Buffer.concat([JPEG, Buffer.from("good")]);
    const all = [
      piece(ctx, "stored", { sourceColumn: "vef_nome_foto_docto1" }), piece(ctx, "missing", { sourceColumn: "vef_nome_foto_docto2" }), piece(ctx, "corrupt", { legacyStatus: "corrupt", sourceColumn: "vef_nome_foto_docto3" }),
      piece(ctx, "hash-mismatch", { declaredSha256: "0".repeat(64), sourceColumn: "vef_nome_foto_docto4" }),
      piece(ctx, "quarantine", { legacyStatus: "pending_review", sourceColumn: "vef_nome_foto_docto5" }),
      piece(ctx, "scan-failed", { legacyStatus: "scan_failed", sourceColumn: "vef_nome_foto_docto6" }),
    ];
    const media = mediaInput(ctx, all, new Map(all.filter((item) => item.sourceRef !== "missing").map((item) => [item.sourceRef, item.sourceRef === "stored" ? good : Buffer.concat([JPEG, Buffer.from(item.sourceRef)])])));
    const receipt = await applyLegacyM02Media(ctx.role.client as PrismaClient, ctx.tenantId, media);
    assert.deepEqual(receipt, { total: 6, stored: 1, absent: 1, held: 4 });
    const manifest = await admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId } });
    assert.equal(manifest.length, 6);
    assert.equal(manifest.filter((item) => item.status === "stored").length, 1);
    assert.equal(manifest.filter((item) => item.storage_key !== null).length, 1);
    assert.deepEqual(Object.fromEntries(manifest.map((item) => [item.manifest_ref, item.status])), {
      stored: "stored", missing: "missing", corrupt: "scan_failed", "hash-mismatch": "scan_failed",
      quarantine: "quarantine", "scan-failed": "scan_failed",
    });
    assert.ok(manifest.every((item) => item.source_table === "veiculos_fotos"));
    assert.deepEqual(manifest.map((item) => item.source_column).sort(), [
      "vef_nome_foto_docto1", "vef_nome_foto_docto2", "vef_nome_foto_docto3",
      "vef_nome_foto_docto4", "vef_nome_foto_docto5", "vef_nome_foto_docto6",
    ]);
  });
}
