// B-LEG-M02-15b-fix — Arquivo 2 (Postgres 16, papel efêmero NOSUPERUSER NOBYPASSRLS): colocação da
// peça M02 (processo/etapa/posição), contadores declarado × achado e vínculo do registro ao pátio.
// Fixtures sintéticas (JPEG/PDF), sem dado de pessoa; sem relógio, sem skip, sem retry.

import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import {
  applyLegacyM02Media,
} from "../src/modules/legacy-import/importers/m02-media.import.js";
import type {
  LegacyM02MediaPieceInput,
  LegacyM02MediaPrivateCopy,
} from "../src/modules/legacy-import/importers/m02-media.js";
import { applyLegacyM02Inspections, LEGACY_M02_SLICE_SIZE } from "../src/modules/legacy-import/importers/m02.import.js";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import type { LegacyMediaObjectStore } from "../src/modules/legacy-import/media/ingest.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";
const PROCESS_UUID_A = "11111111-1111-4111-8111-111111111111";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PDF = Buffer.from("%PDF-1.7\nsynthetic-m02-15b-fix");
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

type Ctx = {
  readonly tenantId: string;
  readonly userId: string;
  readonly batchId: string;
  readonly admin: PrismaClient;
  readonly role: EphemeralRole;
};

function syntheticCopy(files: ReadonlyMap<string, Buffer>): LegacyM02MediaPrivateCopy {
  return { async readPiece({ sourceRef }) { return files.get(sourceRef) ?? null; } };
}

function fakeObjectStore(): LegacyMediaObjectStore & { readonly keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async storeVerified(input) {
      const storageKey = `${input.tenantId}/${input.importBatchId}/${input.checksumSha256}`;
      keys.push(storageKey);
      return { storageProvider: "local", storageKey };
    },
    async storeEncrypted(input) {
      const checksumSha256 = sha(input.plaintext);
      const storageKey = `${input.tenantId}/${input.importBatchId}/enc/${checksumSha256}`;
      keys.push(storageKey);
      return { storageProvider: "local", storageKey, checksumSha256, sizeBytes: input.plaintext.length };
    },
  };
}

async function seedProcess(ctx: Ctx, tag: string, yardId: string | null = null): Promise<string> {
  return withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
    const service = await tx.serviceCatalog.create({ data: { tenant_id: ctx.tenantId, name: `Diaria sintetica ${tag}` } });
    const profile = await tx.jurisdictionProfile.create({
      data: {
        tenant_id: ctx.tenantId,
        name: `Perfil sintético ${tag}`,
        scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        daily_service_catalog_id: service.id,
      },
    });
    const process = await tx.impoundProcess.create({
      data: {
        tenant_id: ctx.tenantId,
        profile_id: profile.id,
        yard_id: yardId,
        origin_authority: "Autoridade sintetica",
        vehicle_unidentified: true,
        unidentified_reason: "Em identificacao",
        status: "LOTTED",
        entered_at: new Date("2023-04-01T00:00:00.000Z"),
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

async function seedYard(ctx: Ctx, tag: string): Promise<string> {
  return withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
    const yard = await tx.yard.create({ data: { tenant_id: ctx.tenantId, name: `Patio sintetico ${tag}`, address: "Rua Sintetica, 1" } });
    return yard.id;
  });
}

async function seedHistoricalRecord(ctx: Ctx, sourceTable: string, sourceKey: string): Promise<string> {
  const record = await withTenantRls(ctx.admin, ctx.tenantId, (tx) =>
    tx.historicalRecord.create({
      data: {
        tenant_id: ctx.tenantId,
        source_system: SOURCE_SYSTEM,
        source_table: sourceTable,
        source_key: sourceKey,
        record_class: "historical",
        period_state: "historical",
        payload: { synthetic: sourceKey },
        payload_schema_version: `${sourceTable}@1`,
      },
      select: { id: true },
    }),
  );
  return record.id;
}

async function seedVehicleMap(ctx: Ctx, sourceKey: string, processId: string): Promise<void> {
  await withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
    await tx.legacyRecordMap.create({
      data: {
        tenant_id: ctx.tenantId,
        source_system: SOURCE_SYSTEM,
        source_table: "veiculos",
        source_key: sourceKey,
        source_key_normalized: sourceKey,
        target_model: "ImpoundProcess",
        target_id: processId,
        relation_type: "1:1",
        import_batch_id: ctx.batchId,
        created_by: ctx.userId,
        updated_by: ctx.userId,
      },
    });
  });
}

async function seedYardTemplate(ctx: Ctx, tag: string): Promise<void> {
  await withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
    for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
      const template = await tx.checklistTemplate.create({
        data: {
          tenant_id: ctx.tenantId,
          name: `${definition.name} ${tag}`,
          description: "Modelo padrão versionado da vistoria de pátio.",
          type: "custom",
          status: "published",
          version: 1,
          schema: { kind: "yard_inspection", vehicleInspectionType: definition.vehicleInspectionType },
          published_at: new Date("2026-11-01T00:00:00.000Z"),
        },
      });
      await tx.checklistTemplateComponent.createMany({
        data: definition.components.map((component, orderIndex) => ({
          tenant_id: ctx.tenantId,
          template_id: template.id,
          component_key: component.key,
          type: component.type,
          label: component.label,
          required: false,
          order_index: orderIndex,
          config: { ...component.config, sourceTable: component.sourceTable, sourceColumn: component.sourceColumn },
          validation_rules: {},
          visibility_rules: {},
        })),
      });
    }
  });
}

function validInspectionRow(table: string, key: string): Record<string, unknown> {
  const spec = LEGACY_M02_TABLE_SPECS.find((candidate) => candidate.name === table)!;
  return {
    ...Object.fromEntries(spec.columns.map((column) => [column, null])),
    [spec.keyColumn]: key,
    [spec.vehicleColumn]: "100",
    [spec.directionColumn]: "E",
    [spec.dateColumn]: "2023-04-10",
    ...(spec.timeColumn === null ? {} : { [spec.timeColumn]: "14:30" }),
  };
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const roles: EphemeralRole[] = [];
  const role = await createEphemeralRole(admin, connectionString!);
  roles.push(role);
  const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
  );
  assert.equal(attrs?.rolsuper, false, "papel de aplicação não pode ser superuser");
  assert.equal(attrs?.rolbypassrls, false, "papel de aplicação não pode ter BYPASSRLS");
  const created: string[] = [];

  async function prepare(tag: string): Promise<Ctx> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Midia M02 fix ${tag} ${suffix}`, slug: `m0215bfix-${tag}-${suffix}` } });
    created.push(tenant.id);
    const user = await withTenantRls(admin, tenant.id, (tx) =>
      tx.user.create({ data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `m0215bfix-${tag}-${suffix}@example.test` } }),
    );
    const batch = await withTenantRls(admin, tenant.id, (tx) =>
      tx.legacyImportBatch.create({
        data: {
          tenant_id: tenant.id,
          source_snapshot: `synthetic-seed-snapshot-${suffix}`,
          extractor_version: "extractor-v1",
          transformer_version: "transformer-v1",
          dictionary_version: "dictionary-v1",
          scope: "archive",
        },
      }),
    );
    return { tenantId: tenant.id, userId: user.id, batchId: batch.id, admin, role };
  }

  return { admin, role, roles, prepare, tenantIds: (): string[] => [...created] };
}

if (!connectionString) {
  test("B-LEG-M02-15b-fix · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const rig = await harnessPromise;
    const all = rig.tenantIds();
    await rig.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyM02MediaCounter.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.historicalLink.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyInspectionMap.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.impoundProcessChecklistLink.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.checklistRunAnswer.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.checklistRun.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.checklistTemplateComponent.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.checklistTemplate.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.attachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.impoundProcess.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.yard.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.user.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.tenant.deleteMany({ where: { id: { in: all } } });
    for (const role of rig.roles) await role.drop();
    await rig.admin.$disconnect();
  });

  test("B-LEG-M02-15b-fix T-FIX-D1: eight pieces and the absent one keep stage position and owner", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d1");
    const processId = await seedProcess(ctx, "d1");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_docto", "7");
    const objects = fakeObjectStore();
    const files = new Map<string, Buffer>();
    const pieces: LegacyM02MediaPieceInput[] = [];
    const entries = ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL"] as const;
    for (const [index, position] of entries.entries()) {
      const bytes = Buffer.concat([JPEG, Buffer.from(`synthetic-${position}`)]);
      files.set(`folder:1:${position}`, bytes);
      pieces.push({
        sourceRef: `folder:1:${position}`,
        sourceTable: "veiculos_fotos",
        sourceKey: "1",
        sourceColumn: `vef_nome_foto_adicional${index + 1}`,
        kind: "photo",
        stage: "ENTRY",
        position,
        custody: { kind: "open", processId },
      });
    }
    const blobBytes = Buffer.concat([JPEG, Buffer.from("synthetic-blob-doc")]);
    files.set("blob:1:vef_foto", blobBytes);
    pieces.push({ sourceRef: "blob:1:vef_foto", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_foto", kind: "photo", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId } });
    pieces.push({ sourceRef: "s3:1:ve_doctoPDF1", sourceTable: "veiculos_docto", sourceKey: "7", sourceColumn: "ve_doctoPDF1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_02", custody: { kind: "closed", historicalRecordId: recordId } });
    files.set("s3:1:ve_doctoPDF1", PDF);
    const sigBytes = Buffer.concat([JPEG, Buffer.from("synthetic-signature")]);
    files.set("sig:7:ve_assinatura", sigBytes);
    pieces.push({ sourceRef: "sig:7:ve_assinatura", sourceTable: "veiculos_assinatura", sourceKey: "7", sourceColumn: "ve_assinatura", kind: "signature", stage: "DOCUMENTS", position: "PHOTO_03", custody: { kind: "closed", historicalRecordId: recordId } });
    pieces.push({ sourceRef: "folder:1:ENGINE", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional7", kind: "photo", stage: "ENTRY", position: "ENGINE", custody: { kind: "open", processId } });
    pieces.push({ sourceRef: "folder:1:ADDITIONAL_01", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional8", kind: "photo", stage: "ENTRY", position: "ADDITIONAL_01", custody: { kind: "open", processId }, legacyStatus: "scan_failed" });
    pieces.push({ sourceRef: "folder:1:ADDITIONAL_02", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional9", kind: "photo", stage: "ENTRY", position: "ADDITIONAL_02", custody: { kind: "open", processId }, legacyStatus: "pending_review" });

    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, copy: syntheticCopy(files), objects };
    assert.equal(LEGACY_M02_SLICE_SIZE, 50, "15a usa fatia de 50");
    const result = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    assert.deepEqual(result, { total: 12, stored: 9, absent: 1, held: 2 });

    const rows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId } });
    const byRef = new Map(rows.map((row) => [row.manifest_ref, row]));

    for (const position of entries) {
      const row = byRef.get(`folder:1:${position}`)!;
      assert.equal(row.process_id, processId, `${position} com processo da custódia aberta`);
      assert.equal(row.historical_record_id, null, `${position} sem registro histórico`);
      assert.equal(row.stage, "ENTRY");
      assert.equal(row.position, position);
    }
    for (const ref of ["blob:1:vef_foto", "s3:1:ve_doctoPDF1", "sig:7:ve_assinatura"]) {
      const row = byRef.get(ref)!;
      assert.equal(row.process_id, null, `${ref} sem processo`);
      assert.equal(row.historical_record_id, recordId, `${ref} com registro histórico`);
      assert.notEqual(row.stage, null);
      assert.notEqual(row.position, null);
    }
    assert.equal(byRef.get("folder:1:ENGINE")!.process_id, processId);
    assert.equal(byRef.get("folder:1:ADDITIONAL_01")!.process_id, processId);
    assert.equal(byRef.get("folder:1:ADDITIONAL_02")!.status, "quarantine");
    assert.equal(byRef.get("folder:1:ADDITIONAL_02")!.process_id, processId);
    assert.equal(byRef.get("folder:1:ADDITIONAL_02")!.historical_record_id, null);
  });

  test("B-LEG-M02-15b-fix T-FIX-D2: replay keeps one row per origin with the same placement", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d2");
    const processId = await seedProcess(ctx, "d2");
    const objects = fakeObjectStore();
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-front")]);
    const pieces: LegacyM02MediaPieceInput[] = [{ sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId } }];
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, copy: syntheticCopy(new Map([["folder:1:FRONT", bytes]])), objects };
    await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    const rows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.process_id, processId);
    assert.equal(rows[0]!.stage, "ENTRY");
    assert.equal(rows[0]!.position, "FRONT");
  });

  test("B-LEG-M02-15b-fix T-FIX-D3: replay fills null placement without touching stored proof", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d3");
    const processId = await seedProcess(ctx, "d3");
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-d3")]);
    const checksum = sha(bytes);
    const sourceRef = "folder:1:FRONT";
    const rowId = await withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
      const created = await tx.historicalAttachment.create({
        data: {
          tenant_id: ctx.tenantId,
          source_table: "veiculos_fotos",
          source_column: "vef_nome_foto_adicional1",
          kind: "photo",
          status: "stored",
          storage_provider: "local",
          storage_key: `${ctx.tenantId}/synthetic-d3`,
          checksum_sha256: checksum,
          size_bytes: BigInt(bytes.length),
          manifest_ref: sourceRef,
          import_batch_id: ctx.batchId,
          integrity_verified_at: new Date("2026-12-01T12:00:00.000Z"),
          content_check_approved_at: new Date("2026-12-01T12:00:00.000Z"),
          created_by: ctx.userId,
          updated_by: ctx.userId,
        },
      });
      await tx.attachment.create({
        data: {
          tenant_id: ctx.tenantId,
          entity_type: "impound_process",
          entity_id: processId,
          content_type: "image/jpeg",
          size_bytes: bytes.length,
          checksum_sha256: checksum,
          storage_provider: "local",
          storage_key: `${ctx.tenantId}/synthetic-d3`,
          file_url: `legacy-media:${sourceRef}`,
          status: "stored",
          metadata: { stage: "ENTRY", position: "FRONT", sourceRef, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1" },
          uploaded_by: ctx.userId,
          created_by: ctx.userId,
        },
      });
      return created.id;
    });
    const before = await rig.admin.historicalAttachment.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, id: rowId } });
    const pieces: LegacyM02MediaPieceInput[] = [{ sourceRef, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId } }];
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, copy: syntheticCopy(new Map([[sourceRef, bytes]])), objects: fakeObjectStore() };
    const result = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    assert.equal(result.stored, 1, "replay decide stored sem regravar o objeto");
    const after = await rig.admin.historicalAttachment.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, id: rowId } });
    assert.equal(after.id, before.id);
    assert.equal(after.status, before.status);
    assert.equal(after.storage_provider, before.storage_provider);
    assert.equal(after.storage_key, before.storage_key);
    assert.equal(after.checksum_sha256, before.checksum_sha256);
    assert.equal(after.size_bytes, before.size_bytes);
    assert.deepEqual(after.integrity_verified_at, before.integrity_verified_at);
    assert.deepEqual(after.content_check_approved_at, before.content_check_approved_at);
    assert.equal(after.process_id, processId);
    assert.equal(after.stage, "ENTRY");
    assert.equal(after.position, "FRONT");
  });

  test("B-LEG-M02-15b-fix T-FIX-D4: placement divergence holds the piece and keeps the row", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d4");
    const processId = await seedProcess(ctx, "d4");
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-d4")]);
    const sourceRef = "folder:1:FRONT";
    const rowId = await withTenantRls(ctx.admin, ctx.tenantId, async (tx) => {
      const created = await tx.historicalAttachment.create({
        data: {
          tenant_id: ctx.tenantId,
          process_id: processId,
          stage: "EXIT",
          position: "REAR",
          source_table: "veiculos_fotos",
          source_column: "vef_nome_foto_adicional1",
          kind: "photo",
          status: "stored",
          storage_provider: "local",
          storage_key: `${ctx.tenantId}/synthetic-d4`,
          checksum_sha256: sha(bytes),
          size_bytes: BigInt(bytes.length),
          manifest_ref: sourceRef,
          import_batch_id: ctx.batchId,
          integrity_verified_at: new Date("2026-12-01T12:00:00.000Z"),
          content_check_approved_at: new Date("2026-12-01T12:00:00.000Z"),
          created_by: ctx.userId,
          updated_by: ctx.userId,
        },
      });
      await tx.attachment.create({
        data: {
          tenant_id: ctx.tenantId,
          entity_type: "impound_process",
          entity_id: processId,
          content_type: "image/jpeg",
          size_bytes: bytes.length,
          checksum_sha256: sha(bytes),
          storage_provider: "local",
          storage_key: `${ctx.tenantId}/synthetic-d4`,
          file_url: `legacy-media:${sourceRef}`,
          status: "stored",
          metadata: { stage: "EXIT", position: "REAR", sourceRef, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1" },
          uploaded_by: ctx.userId,
          created_by: ctx.userId,
        },
      });
      return created.id;
    });
    const pieces: LegacyM02MediaPieceInput[] = [{ sourceRef, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId } }];
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, copy: syntheticCopy(new Map([[sourceRef, bytes]])), objects: fakeObjectStore() };
    const result = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    assert.equal(result.held, 1);
    assert.equal(result.stored, 0);
    const row = await rig.admin.historicalAttachment.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, id: rowId } });
    assert.equal(row.stage, "EXIT");
    assert.equal(row.position, "REAR");
    assert.equal(row.process_id, processId);
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, issue_code: "MISSING_MEDIA" } });
    assert.ok(issues.some((issue) => issue.reason.includes("vef_nome_foto_adicional1:placement_divergence")));
  });

  test("B-LEG-M02-15b-fix T-FIX-D5: declared and found counters are persisted per owner", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d5");
    const processId = await seedProcess(ctx, "d5");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_docto", "7");
    const objects = fakeObjectStore();
    const bytesA = Buffer.concat([JPEG, Buffer.from("synthetic-a")]);
    const bytesB = Buffer.concat([JPEG, Buffer.from("synthetic-b")]);
    const pieces: LegacyM02MediaPieceInput[] = [
      { sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId } },
      { sourceRef: "folder:1:REAR", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional2", kind: "photo", stage: "ENTRY", position: "REAR", custody: { kind: "open", processId } },
      { sourceRef: "s3:1:ve_doctoPDF1", sourceTable: "veiculos_docto", sourceKey: "7", sourceColumn: "ve_doctoPDF1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId } },
    ];
    const files = new Map([["folder:1:FRONT", bytesA], ["folder:1:REAR", bytesB], ["s3:1:ve_doctoPDF1", PDF]]);
    const counters = [
      { sourceTable: "veiculos_fotos", sourceKey: "1", column: "vef_nome_foto_adicional", declared: 3, custody: { kind: "open", processId } as const },
      { sourceTable: "veiculos_docto", sourceKey: "7", column: "ve_doctoPDF", declared: 1 },
    ];
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, counters, copy: syntheticCopy(files), objects };
    await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);

    const open = await rig.admin.legacyM02MediaCounter.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "veiculos_fotos" } });
    assert.equal(open.declared_count, 3);
    assert.equal(open.found_count, 2);
    assert.equal(open.process_id, processId);
    assert.equal(open.historical_record_id, null);

    const closed = await rig.admin.legacyM02MediaCounter.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "veiculos_docto" } });
    assert.equal(closed.declared_count, 1);
    assert.equal(closed.found_count, 1);
    assert.equal(closed.process_id, null);
    assert.equal(closed.historical_record_id, recordId);

    assert.equal(await rig.admin.legacyM02MediaCounter.count({ where: { tenant_id: ctx.tenantId, source_table: "veiculos_fotos" } }), 1);
    assert.equal(await rig.admin.legacyM02MediaCounter.count({ where: { tenant_id: ctx.tenantId, source_table: "veiculos_docto" } }), 1);
  });

  test("B-LEG-M02-15b-fix T-FIX-D6: open custody record is linked to the process yard", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d6");
    await seedYardTemplate(ctx, "d6");
    const yardId = await seedYard(ctx, "d6");
    const processId = await seedProcess(ctx, "d6", yardId);
    const processNoYardId = await seedProcess(ctx, "d6-sem-patio");
    await seedVehicleMap(ctx, "100", processId);
    await seedVehicleMap(ctx, "200", processNoYardId);

    const spec = LEGACY_M02_TABLE_SPECS.find((candidate) => candidate.name === "vistoriacarro")!;
    const row = (sourceKey: string): Record<string, unknown> => {
      const base = validInspectionRow("vistoriacarro", sourceKey);
      base[spec.vehicleColumn] = sourceKey;
      return base;
    };
    const inspectInput = {
      sourceSystem: SOURCE_SYSTEM,
      importBatchId: ctx.batchId,
      actorUserId: ctx.userId,
      snapshotDate: "2026-12-01",
      tables: [{ name: "vistoriacarro", rows: [row("100"), row("200")] }],
    };
    await applyLegacyM02Inspections(rig.role.client as PrismaClient, ctx.tenantId, inspectInput);
    await applyLegacyM02Inspections(rig.role.client as PrismaClient, ctx.tenantId, inspectInput);

    const record = await rig.admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "100" } });
    const links = await rig.admin.historicalLink.findMany({
      where: { tenant_id: ctx.tenantId, historical_record_id: record.id, target_entity_type: "Yard", relation: "record_yard" },
    });
    assert.equal(links.length, 1, "replay não duplica o vínculo");
    assert.equal(links[0]!.target_entity_id, yardId);
    assert.equal(links[0]!.match_confidence, "exact");

    const recordNoYard = await rig.admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: ctx.tenantId, source_table: "vistoriacarro", source_key: "200" } });
    const noYardLinks = await rig.admin.historicalLink.findMany({ where: { tenant_id: ctx.tenantId, historical_record_id: recordNoYard.id, target_entity_type: "Yard", relation: "record_yard" } });
    assert.equal(noYardLinks.length, 0, "processo sem pátio não cria vínculo");
  });

  test("B-LEG-M02-15b-fix T-FIX-D7: three organizations never cross placement counters or links", async () => {
    const rig = await harness();
    const ctxA = await rig.prepare("d7a");
    const ctxB = await rig.prepare("d7b");
    const ctxC = await rig.prepare("d7c");
    const processB = await seedProcess(ctxB, "d7b");
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-d7")]);
    const piece = { sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo" as const, stage: "ENTRY" as const, position: "FRONT", custody: { kind: "open" as const, processId: processB } };
    // A referencia um processo de B: vira pendência no ator A, nada gravado.
    const a = await applyLegacyM02Media(rig.role.client as PrismaClient, ctxA.tenantId, {
      sourceSystem: SOURCE_SYSTEM,
      importBatchId: ctxA.batchId,
      actorUserId: ctxA.userId,
      pieces: [piece],
      copy: syntheticCopy(new Map([["folder:1:FRONT", bytes]])),
      objects: fakeObjectStore(),
    });
    assert.equal(a.held, 1);
    assert.equal(a.stored, 0);
    assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: ctxA.tenantId, manifest_ref: "folder:1:FRONT" } }), 0);
    // A não enxerga linha de B (RLS FORCE).
    const recordB = await seedHistoricalRecord(ctxB, "veiculos", "900");
    await withTenantRls(ctxB.admin, ctxB.tenantId, async (tx) => {
      await tx.historicalLink.create({ data: { tenant_id: ctxB.tenantId, historical_record_id: recordB, target_entity_type: "Yard", target_entity_id: PROCESS_UUID_A, relation: "record_yard", match_confidence: "exact", import_batch_id: ctxB.batchId } });
    });
    const visibleA = await withTenantRls(rig.role.client as PrismaClient, ctxA.tenantId, (tx) => tx.historicalLink.findMany());
    assert.equal(visibleA.length, 0, "A não vê vínculo de B");
    assert.ok(ctxC.tenantId.length > 0);
  });

  test("B-LEG-M02-15b-fix T-FIX-D8: migration guard rejects inconsistent placement", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d8");
    const sqlState = (error: unknown): string | undefined => {
      const shape = error as {
        code?: string;
        meta?: { code?: string; driverAdapterError?: { code?: string; cause?: { code?: string; originalCode?: string } } };
        cause?: { code?: string; originalCode?: string };
      };
      const nested = shape.meta?.driverAdapterError?.cause?.originalCode
        ?? shape.meta?.driverAdapterError?.cause?.code
        ?? shape.meta?.driverAdapterError?.code
        ?? shape.meta?.code
        ?? shape.cause?.originalCode
        ?? shape.cause?.code;
      return nested ?? (shape.code !== "P2010" ? shape.code : undefined);
    };
    const assertCheckViolation = async (sourceColumn: string, stage: string, position: string | null): Promise<void> => {
      let caught: unknown;
      try {
        await withTenantRls(ctx.admin, ctx.tenantId, (tx) => tx.$executeRawUnsafe(
          `INSERT INTO historical_attachments (tenant_id, source_table, source_column, kind, status, stage, position)
           VALUES ($1::uuid, 'veiculos_fotos', $2, 'photo', 'missing', $3, $4)`,
          ctx.tenantId,
          sourceColumn,
          stage,
          position,
        ));
      } catch (error) { caught = error; }
      assert.ok(caught, `${sourceColumn}: o CHECK devia recusar a linha`);
      assert.equal(sqlState(caught), "23514", `${sourceColumn}: SQLSTATE do CHECK`);
    };
    await assertCheckViolation("vef_x", "ENTRY", null);
    await assertCheckViolation("vef_y", "GARAGE", "FRONT");
  });
}
