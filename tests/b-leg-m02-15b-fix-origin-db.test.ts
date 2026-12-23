// B-LEG-M02-15b-fix (PR-1, R5/R6) — Arquivo 2 (Postgres 16, papel efêmero NOSUPERUSER NOBYPASSRLS): identidade e
// colocação da peça M02 em `historical_attachments` (UMA linha por origem, ZERO `attachments` do dossiê, UM objeto
// físico), porta única de escrita, reserva `pending` confirmada antes do objeto, reconciliador e conflito de objeto.
// Fixtures sintéticas (JPEG/PDF), sem dado de pessoa; sem relógio, sem skip, sem retry.

import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  lockHistoricalAttachmentByOrigin,
  resolveHistoricalAttachmentOrigin,
} from "../src/modules/legacy-archive/historical-attachment-origin.js";
import { PrismaLegacyMediaPersistence } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { applyLegacyM02Media } from "../src/modules/legacy-import/importers/m02-media.import.js";
import type { LegacyM02MediaPieceInput, LegacyM02MediaPrivateCopy } from "../src/modules/legacy-import/importers/m02-media.js";
import { HISTORICAL_ATTACHMENT_OBJECT_CONFLICT } from "../src/modules/legacy-import/media/ingest-error.js";
import { LegacyMediaIngestError, LegacyMediaIngestor, type LegacyMediaObjectStore } from "../src/modules/legacy-import/media/ingest.js";
import { legacyAttachmentObjectKey } from "../src/modules/legacy-import/media/legacy-media-object-key.js";
import { reconcilePendingLegacyObjects } from "../src/modules/legacy-import/media/pending-object-reconciler.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PDF = Buffer.from("%PDF-1.7\nsynthetic-m02-15b-fix");
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");
const jpeg = (tag: string): Buffer => Buffer.concat([JPEG, Buffer.from(`synthetic-${tag}`)]);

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

type FakeStore = LegacyMediaObjectStore & {
  readonly objects: Map<string, Buffer>;
  readonly calls: { storeVerified: number };
  hook?: (event: "before" | "after", input: { objectKey?: string }) => void;
};

/** Armazenamento sintético com a semântica do adaptador real: cria só se ausente; existente com outros bytes = conflito. */
function fakeObjectStore(seed: ReadonlyMap<string, Buffer> = new Map()): FakeStore {
  const objects = new Map<string, Buffer>(seed);
  const calls = { storeVerified: 0 };
  const store: FakeStore = {
    objects,
    calls,
    async storeVerified(input) {
      calls.storeVerified += 1;
      const key = input.objectKey ?? `${input.tenantId}/${input.importBatchId}/${input.checksumSha256}`;
      store.hook?.("before", { objectKey: key });
      const existing = objects.get(key);
      if (existing !== undefined) {
        if (!existing.equals(input.buffer)) throw new LegacyMediaIngestError(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT);
      } else {
        objects.set(key, Buffer.from(input.buffer));
      }
      store.hook?.("after", { objectKey: key });
      return { storageProvider: "local", storageKey: key };
    },
    async storeEncrypted(input) {
      const checksumSha256 = sha(input.plaintext);
      const storageKey = `${input.tenantId}/${input.importBatchId}/enc/${checksumSha256}`;
      objects.set(storageKey, input.plaintext);
      return { storageProvider: "local", storageKey, checksumSha256, sizeBytes: input.plaintext.length };
    },
  };
  return store;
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

  async function newBatch(tenantId: string, suffix: string = randomUUID().replaceAll("-", "").slice(0, 10)): Promise<string> {
    const batch = await withTenantRls(admin, tenantId, (tx) =>
      tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId,
          source_snapshot: `synthetic-seed-snapshot-${suffix}`,
          extractor_version: "extractor-v1",
          transformer_version: "transformer-v1",
          dictionary_version: "dictionary-v1",
          scope: "archive",
        },
      }),
    );
    return batch.id;
  }

  async function prepare(tag: string): Promise<Ctx> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Origem M02 ${tag} ${suffix}`, slug: `m0215orig-${tag}-${suffix}` } });
    created.push(tenant.id);
    const user = await withTenantRls(admin, tenant.id, (tx) =>
      tx.user.create({ data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `m0215orig-${tag}-${suffix}@example.test` } }),
    );
    return { tenantId: tenant.id, userId: user.id, batchId: await newBatch(tenant.id, suffix), admin, role };
  }

  return { admin, role, roles, prepare, newBatch, tenantIds: (): string[] => [...created] };
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

const apply = (rig: Harness, ctx: Ctx, pieces: LegacyM02MediaPieceInput[], files: ReadonlyMap<string, Buffer>, objects: LegacyMediaObjectStore, batchId = ctx.batchId) =>
  applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, {
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: batchId,
    actorUserId: ctx.userId,
    pieces,
    copy: syntheticCopy(files),
    objects,
  });

/** A passada da 15a (assinatura pendente) pela MESMA porta única que `m02.import.ts` usa. */
async function simulate15a(rig: Harness, ctx: Ctx, recordId: string, table: string, column: string, processId?: string | null) {
  return withTenantRls(rig.role.client as PrismaClient, ctx.tenantId, async (tx) => {
    const origin = await resolveHistoricalAttachmentOrigin(tx, ctx.tenantId, { historicalRecordId: recordId, sourceTable: table, sourceColumn: column, kind: "legacy_base64" });
    return lockHistoricalAttachmentByOrigin(tx, origin, {
      historicalRecordId: recordId,
      processId,
      stage: null,
      position: null,
      status: "pending_ingestion",
      kind: "legacy_base64",
      manifestRef: null,
      importBatchId: ctx.batchId,
      actorUserId: ctx.userId,
      contentType: null,
    });
  });
}

const photoPiece = (ref: string, key: string, column: string, position: string, processId: string, extra: Partial<LegacyM02MediaPieceInput> = {}): LegacyM02MediaPieceInput => ({
  sourceRef: ref, sourceTable: "veiculos_fotos", sourceKey: key, sourceColumn: column, kind: "photo", stage: "ENTRY", position, custody: { kind: "open", processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null }, ...extra,
});

const rowsOf = (rig: Harness, ctx: Ctx, where: Record<string, unknown> = {}) => rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, ...where }, orderBy: { source_column: "asc" } });
const eight = (row: { status: string; storage_provider: string | null; storage_key: string | null; checksum_sha256: string | null; size_bytes: bigint | null; integrity_verified_at: Date | null; content_check_approved_at: Date | null; kind: string }) =>
  JSON.stringify({
    status: row.status, kind: row.kind, provider: row.storage_provider, key: row.storage_key, sha: row.checksum_sha256,
    size: row.size_bytes?.toString() ?? null, integrity: row.integrity_verified_at?.getTime() ?? null, content: row.content_check_approved_at?.getTime() ?? null,
  });

if (!connectionString) {
  test("B-LEG-M02-15b-fix · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const rig = await harnessPromise;
    const all = rig.tenantIds();
    await rig.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS m0215_fail_stored ON historical_attachments`);
    await rig.admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS m0215_fail_stored()`);
    await rig.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.attachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.impoundProcess.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.user.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.tenant.deleteMany({ where: { id: { in: all } } });
    for (const role of rig.roles) await role.drop();
    await rig.admin.$disconnect();
  });

  test("T-FIX-D1: eight pieces and the absent one keep stage position and owner", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("fixd1");
    const processId = await seedProcess(ctx, "fixd1");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_docto", "7");
    const objects = fakeObjectStore();
    const files = new Map<string, Buffer>();
    const pieces: LegacyM02MediaPieceInput[] = [];
    const entries = ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL"] as const;
    for (const [index, position] of entries.entries()) {
      files.set(`folder:1:${position}`, jpeg(position));
      pieces.push(photoPiece(`folder:1:${position}`, "1", `vef_nome_foto_adicional${index + 1}`, position, processId));
    }
    files.set("blob:1:vef_foto", jpeg("blob-doc"));
    pieces.push({ sourceRef: "blob:1:vef_foto", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_foto", kind: "photo", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } });
    files.set("s3:1:ve_doctoPDF1", PDF);
    pieces.push({ sourceRef: "s3:1:ve_doctoPDF1", sourceTable: "veiculos_docto", sourceKey: "7", sourceColumn: "ve_doctoPDF1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_02", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } });
    files.set("sig:7:ve_assinatura", jpeg("signature"));
    pieces.push({ sourceRef: "sig:7:ve_assinatura", sourceTable: "veiculos_assinatura", sourceKey: "7", sourceColumn: "ve_assinatura", kind: "signature", stage: "DOCUMENTS", position: "PHOTO_03", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } });
    files.set("folder:1:ADDITIONAL_01", jpeg("add1"));
    files.set("folder:1:ADDITIONAL_02", jpeg("add2"));
    pieces.push(photoPiece("folder:1:ENGINE", "1", "vef_nome_foto_adicional7", "ENGINE", processId));
    pieces.push(photoPiece("folder:1:ADDITIONAL_01", "1", "vef_nome_foto_adicional8", "ADDITIONAL_01", processId, { legacyStatus: "scan_failed" }));
    pieces.push(photoPiece("folder:1:ADDITIONAL_02", "1", "vef_nome_foto_adicional9", "ADDITIONAL_02", processId, { legacyStatus: "pending_review" }));

    const result = await apply(rig, ctx, pieces, files, objects);
    assert.deepEqual(result, { total: 12, stored: 9, absent: 1, held: 2 });
    const byRef = new Map((await rowsOf(rig, ctx)).map((row) => [row.manifest_ref, row]));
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
    assert.equal(byRef.get("folder:1:ENGINE")!.process_id, processId, "a peça ausente também fica com dono e posição");
    assert.equal(byRef.get("folder:1:ENGINE")!.status, "missing");
    assert.equal(byRef.get("folder:1:ADDITIONAL_01")!.process_id, processId);
    assert.equal(byRef.get("folder:1:ADDITIONAL_02")!.status, "quarantine");
    assert.equal(byRef.get("folder:1:ADDITIONAL_02")!.process_id, processId);
    assert.equal(await rig.admin.attachment.count({ where: { tenant_id: ctx.tenantId } }), 0, "o dossiê não recebe nenhuma peça");
  });

  test("T-FIX-D2: replay keeps one row per origin with the same placement", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("fixd2");
    const processId = await seedProcess(ctx, "fixd2");
    const objects = fakeObjectStore();
    const files = new Map([["folder:1:FRONT", jpeg("front")]]);
    const pieces = [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)];
    await apply(rig, ctx, pieces, files, objects);
    const first = await rowsOf(rig, ctx);
    await apply(rig, ctx, pieces, files, objects);
    await apply(rig, ctx, pieces, files, objects, await rig.newBatch(ctx.tenantId));
    const after = await rowsOf(rig, ctx);
    assert.equal(after.length, 1, "nenhuma duplicata");
    assert.equal(after[0]!.id, first[0]!.id);
    assert.deepEqual({ p: after[0]!.process_id, s: after[0]!.stage, o: after[0]!.position }, { p: processId, s: "ENTRY", o: "FRONT" });
    assert.equal(objects.objects.size, 1, "um objeto físico");
  });

  test("T-FIX-D3: replay fills null placement without touching stored proof", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("fixd3");
    const processId = await seedProcess(ctx, "fixd3");
    const objects = fakeObjectStore();
    const files = new Map([["folder:1:FRONT", jpeg("front")]]);
    const pieces = [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)];
    await apply(rig, ctx, pieces, files, objects);
    const [before] = await rowsOf(rig, ctx);
    await rig.admin.$executeRawUnsafe(`UPDATE historical_attachments SET process_id = NULL, stage = NULL, position = NULL WHERE id = $1::uuid`, before!.id);
    await apply(rig, ctx, pieces, files, objects, await rig.newBatch(ctx.tenantId));
    const [after] = await rowsOf(rig, ctx);
    assert.deepEqual({ p: after!.process_id, s: after!.stage, o: after!.position }, { p: processId, s: "ENTRY", o: "FRONT" }, "colocação preenchida");
    assert.equal(eight(after!), eight(before!), "provas de armazenamento idênticas");
  });

  test("T-FIX-D4 / T-R5-D9: placement divergence holds the piece and keeps the row", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("fixd4");
    const processId = await seedProcess(ctx, "fixd4a");
    const otherProcess = await seedProcess(ctx, "fixd4b");
    const objects = fakeObjectStore();
    const files = new Map([["folder:1:FRONT", jpeg("front")]]);
    await apply(rig, ctx, [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)], files, objects);
    const [before] = await rowsOf(rig, ctx);
    const variants: Array<{ label: string; piece: LegacyM02MediaPieceInput }> = [
      { label: "posição", piece: photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "REAR", processId) },
      { label: "processo", piece: photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", otherProcess) },
      { label: "etapa", piece: photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId, { stage: "DOCUMENTS", position: "PHOTO_01" }) },
    ];
    for (const variant of variants) {
      const batch = await rig.newBatch(ctx.tenantId);
      const result = await apply(rig, ctx, [variant.piece], files, objects, batch);
      assert.equal(result.held, 1, `${variant.label}: peça retida`);
      assert.equal(result.stored, 0, `${variant.label}: nada armazenado`);
      const [row] = await rowsOf(rig, ctx);
      assert.equal(eight(row!), eight(before!), `${variant.label}: linha idêntica`);
      assert.equal(row!.process_id, before!.process_id);
      assert.equal(row!.stage, before!.stage);
      assert.equal(row!.position, before!.position);
      const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, import_batch_id: batch } });
      assert.ok(issues.some((issue) => issue.reason.includes("placement_divergence")), `${variant.label}: pendência placement_divergence (${issues.map((i) => i.reason).join("|")})`);
    }
    assert.equal((await rowsOf(rig, ctx)).length, 1);
  });

  test("T-FIX-D8: placement and role checks reject inconsistent rows (by constraint name)", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("fixd8");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_docto", "8");
    const insert = (column: string, stage: string | null, position: string | null) =>
      rig.admin.$executeRawUnsafe(
        `INSERT INTO historical_attachments (tenant_id, historical_record_id, source_system, source_table, source_key, source_column, piece_role, kind, status, stage, position)
         VALUES ($1::uuid, $2::uuid, $3, 'veiculos_docto', '8', $4, 'photo', 'photo', 'missing', $5, $6)`,
        ctx.tenantId, recordId, SOURCE_SYSTEM, column, stage, position,
      );
    await assert.rejects(insert("d8a", "ENTRY", null), /historical_attachments_placement_chk/);
    await assert.rejects(insert("d8b", "OUTRA", "1"), /historical_attachments_stage_chk/);
    await insert("d8c", "ENTRY", "1");
  });

  test("T-R5-D1: cross-pass replay keeps one row per origin column and role", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d1");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_assinatura", "9");
    const objects = fakeObjectStore();
    const sig = jpeg("sig");
    const piece = (ref: string): LegacyM02MediaPieceInput => ({ sourceRef: ref, sourceTable: "veiculos_assinatura", sourceKey: "9", sourceColumn: "ve_assinatura", kind: "signature", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } });
    const pending = await simulate15a(rig, ctx, recordId, "veiculos_assinatura", "ve_assinatura");
    await apply(rig, ctx, [piece("sig:9:a")], new Map([["sig:9:a", sig]]), objects);
    const [stored] = await rowsOf(rig, ctx);
    assert.equal(stored!.id, pending.id, "a 15b completa a linha pendente da 15a");
    assert.equal(stored!.status, "stored");
    await simulate15a(rig, ctx, recordId, "veiculos_assinatura", "ve_assinatura");
    await apply(rig, ctx, [piece("sig:9:b")], new Map([["sig:9:b", sig]]), objects, await rig.newBatch(ctx.tenantId));
    const rows = await rowsOf(rig, ctx);
    assert.equal(rows.length, 1, "1 linha por (origem, coluna, papel)");
    assert.equal(rows[0]!.status, "stored");
    assert.equal(rows[0]!.checksum_sha256, stored!.checksum_sha256);
    assert.equal(rows[0]!.storage_key, stored!.storage_key);
    assert.equal(rows[0]!.integrity_verified_at?.getTime(), stored!.integrity_verified_at?.getTime(), "prova de integridade intacta");
    assert.equal(objects.objects.size, 1);
  });

  test("T-R5-D2: concurrent origin writes converge without unique violation", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d2");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_assinatura", "9");
    const run = async (hold: number) =>
      withTenantRls(rig.role.client as PrismaClient, ctx.tenantId, async (tx) => {
        const origin = await resolveHistoricalAttachmentOrigin(tx, ctx.tenantId, { historicalRecordId: recordId, sourceTable: "veiculos_assinatura", sourceColumn: "ve_assinatura", kind: "legacy_base64" });
        const locked = await lockHistoricalAttachmentByOrigin(tx, origin, { historicalRecordId: recordId, stage: null, position: null, status: "pending_ingestion", kind: "legacy_base64", manifestRef: null, importBatchId: ctx.batchId, actorUserId: ctx.userId, contentType: null });
        await new Promise((resolve) => setTimeout(resolve, hold));
        return locked;
      });
    const first = run(2000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = run(0);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.outcome, "created");
    assert.equal(b.outcome, "existing", "a segunda espera a primeira e vê a linha (replay), sem 23505");
    assert.equal(a.id, b.id);
    assert.equal((await rowsOf(rig, ctx)).length, 1);
  });

  test("T-R5-D3: legitimate neighbours and other organizations never collide", async () => {
    const rig = await harness();
    const a = await rig.prepare("d3a");
    const b = await rig.prepare("d3b");
    const recA = await seedHistoricalRecord(a, "veiculos_docto", "7");
    const recA2 = await seedHistoricalRecord(a, "veiculos_docto", "8");
    const recB = await seedHistoricalRecord(b, "veiculos_docto", "7");
    const lock = (ctx: Ctx, recordId: string, column: string, kind: string) =>
      withTenantRls(rig.role.client as PrismaClient, ctx.tenantId, async (tx) => {
        const origin = await resolveHistoricalAttachmentOrigin(tx, ctx.tenantId, { historicalRecordId: recordId, sourceTable: "veiculos_docto", sourceColumn: column, kind });
        return lockHistoricalAttachmentByOrigin(tx, origin, { historicalRecordId: recordId, stage: null, position: null, status: "missing", kind, manifestRef: null, importBatchId: ctx.batchId, actorUserId: ctx.userId, contentType: null });
      });
    const ids = new Set([
      (await lock(a, recA, "ve_doctoPDF1", "pdf")).id,
      (await lock(a, recA, "ve_doctoPDF2", "pdf")).id,
      (await lock(a, recA, "ve_doctoPDF1", "photo")).id,
      (await lock(a, recA2, "ve_doctoPDF1", "pdf")).id,
      (await lock(b, recB, "ve_doctoPDF1", "pdf")).id,
    ]);
    assert.equal(ids.size, 5, "5 linhas distintas (outra coluna, outro papel, outra chave, outra organização)");
    const visibleA = await withTenantRls(rig.role.client as PrismaClient, a.tenantId, (tx) => tx.historicalAttachment.count());
    assert.equal(visibleA, 4, "A não vê a linha de B");
    await assert.rejects(
      withTenantRls(rig.role.client as PrismaClient, a.tenantId, async (tx) => {
        const origin = await resolveHistoricalAttachmentOrigin(tx, a.tenantId, { historicalRecordId: recA, sourceTable: "veiculos_docto", sourceColumn: "ve_doctoPDF9", kind: "pdf" });
        return lockHistoricalAttachmentByOrigin(tx, { ...origin, tenantId: b.tenantId }, { historicalRecordId: recA, stage: null, position: null, status: "missing", kind: "pdf", manifestRef: null, importBatchId: null, actorUserId: null, contentType: null });
      }),
    );
  });

  test("T-R5-D4: open custody signature completes the pending row", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d4");
    const processId = await seedProcess(ctx, "d4");
    const recordId = await seedHistoricalRecord(ctx, "vistoriacarro", "V1");
    const pending = await simulate15a(rig, ctx, recordId, "vistoriacarro", "vi_assinatura");
    const objects = fakeObjectStore();
    const piece: LegacyM02MediaPieceInput = { sourceRef: "sig:V1", sourceTable: "vistoriacarro", sourceKey: "V1", sourceColumn: "vi_assinatura", kind: "signature", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "open", processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } };
    await apply(rig, ctx, [piece], new Map([["sig:V1", jpeg("sig-open")]]), objects);
    const rows = await rowsOf(rig, ctx);
    assert.equal(rows.length, 1, "1 linha");
    assert.equal(rows[0]!.id, pending.id, "mesmo id da pendente da 15a");
    assert.equal(rows[0]!.status, "stored");
    assert.equal(rows[0]!.process_id, processId);
    assert.equal(rows[0]!.historical_record_id, recordId);
    assert.equal(rows[0]!.piece_role, "signature");
  });

  test("T-R5-D5 / T-R6-D1: failed write leaves a recoverable pending row, no false stored, one object", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d5");
    const processId = await seedProcess(ctx, "d5");
    const bytes = jpeg("front");
    const files = new Map([["folder:1:FRONT", bytes]]);
    const pieces = [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)];
    const expectedKey = legacyAttachmentObjectKey({ tenantId: ctx.tenantId, sourceSystem: SOURCE_SYSTEM, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", pieceRole: "photo" });

    // (a) falha DEPOIS de gravar o objeto e ANTES de marcar `stored` (o adaptador grava e lança).
    const flaky = fakeObjectStore();
    flaky.hook = (event) => { if (event === "after") throw new Error("queda injetada depois do objeto"); };
    await assert.rejects(apply(rig, ctx, pieces, files, flaky), /queda injetada/);
    const [pending] = await rowsOf(rig, ctx);
    assert.equal(pending!.status, "pending_ingestion", "sem `stored` falso");
    assert.equal(pending!.storage_key, expectedKey, "chave de identidade reservada");
    assert.equal(pending!.checksum_sha256, sha(bytes), "hash esperado reservado");
    assert.equal(pending!.size_bytes, BigInt(bytes.length));
    assert.equal(flaky.objects.size, 1, "no máximo um objeto");
    assert.equal(await rig.admin.attachment.count({ where: { tenant_id: ctx.tenantId } }), 0);

    // replay por OUTRO lote: 1 linha stored, mesma chave e mesmo hash, ainda 1 objeto.
    const honest = fakeObjectStore(flaky.objects);
    await apply(rig, ctx, pieces, files, honest, await rig.newBatch(ctx.tenantId));
    const rows = await rowsOf(rig, ctx);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, "stored");
    assert.equal(rows[0]!.storage_key, expectedKey);
    assert.equal(rows[0]!.checksum_sha256, sha(bytes));
    assert.equal(honest.objects.size, 1, "objeto físico = 1");

    // (b) falha DEPOIS do objeto, ANTES do COMMIT de `stored`: gatilho do Postgres do teste lança no UPDATE para `stored`.
    const ctx2 = await rig.prepare("d5b");
    const process2 = await seedProcess(ctx2, "d5b");
    const pieces2 = [photoPiece("folder:2:FRONT", "2", "vef_nome_foto_adicional1", "FRONT", process2)];
    const files2 = new Map([["folder:2:FRONT", jpeg("front2")]]);
    await rig.admin.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION m0215_fail_stored() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'gatilho do teste: falha ao marcar stored' USING ERRCODE = 'P0001'; END $$`);
    await rig.admin.$executeRawUnsafe(
      `CREATE TRIGGER m0215_fail_stored BEFORE UPDATE ON historical_attachments FOR EACH ROW
         WHEN (NEW.status = 'stored' AND OLD.status IS DISTINCT FROM 'stored' AND NEW.tenant_id = '${ctx2.tenantId}'::uuid)
         EXECUTE FUNCTION m0215_fail_stored()`,
    );
    const store2 = fakeObjectStore();
    try {
      await assert.rejects(apply(rig, ctx2, pieces2, files2, store2), /gatilho do teste|stored/);
    } finally {
      await rig.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS m0215_fail_stored ON historical_attachments`);
    }
    const [stuck] = await rowsOf(rig, ctx2);
    assert.equal(stuck!.status, "pending_ingestion", "o rollback da fase C deixa a reserva pendente");
    assert.equal(store2.objects.size, 1);
    await apply(rig, ctx2, pieces2, files2, store2, await rig.newBatch(ctx2.tenantId));
    const [done] = await rowsOf(rig, ctx2);
    assert.equal(done!.status, "stored");
    assert.equal(store2.objects.size, 1, "nenhum segundo objeto");
  });

  test("T-R5-D6: open custody photo exists once in archive dossier and storage", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d6");
    const processId = await seedProcess(ctx, "d6");
    const objects = fakeObjectStore();
    const bytes = jpeg("front");
    const piece = (ref: string) => photoPiece(ref, "1", "vef_nome_foto_adicional1", "FRONT", processId);
    await apply(rig, ctx, [piece("folder:1:FRONT")], new Map([["folder:1:FRONT", bytes]]), objects);
    const keysFirst = [...objects.objects.keys()];
    await apply(rig, ctx, [piece("folder:1:NEW-REF")], new Map([["folder:1:NEW-REF", bytes]]), objects, await rig.newBatch(ctx.tenantId));
    assert.equal((await rowsOf(rig, ctx)).length, 1, "hist = 1");
    assert.equal(await rig.admin.attachment.count({ where: { tenant_id: ctx.tenantId, entity_type: "impound_process", entity_id: processId } }), 0, "0 attachments do processo");
    assert.deepEqual([...objects.objects.keys()], keysFirst, "as chaves do armazenamento são as da 1ª passada");
  });

  test("T-R5-D7: closed signature finalized as photo keeps one row", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d7");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_assinatura", "9");
    await simulate15a(rig, ctx, recordId, "veiculos_assinatura", "ve_assinatura");
    const objects = fakeObjectStore();
    const ingestor = new LegacyMediaIngestor(objects, new PrismaLegacyMediaPersistence(rig.role.client as PrismaClient));
    const sig = jpeg("sig-photo");
    await ingestor.ingestPendingSignature({ tenantId: ctx.tenantId, importBatchId: ctx.batchId, historicalRecordId: recordId, sourceTable: "veiculos_assinatura", sourceColumn: "ve_assinatura", kind: "photo", base64: sig.toString("base64"), manifestRef: "sig:9", actorUserId: ctx.userId });
    const rows = await rowsOf(rig, ctx);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, "photo");
    assert.equal(rows[0]!.piece_role, "signature");
    assert.equal(rows[0]!.status, "stored");
  });

  test("T-R5-D8: source system mismatch fails closed", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d8");
    const processId = await seedProcess(ctx, "d8");
    await seedHistoricalRecord(ctx, "veiculos_fotos", "1");
    const objects = fakeObjectStore();
    const result = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, {
      sourceSystem: "outro-sistema", importBatchId: ctx.batchId, actorUserId: ctx.userId,
      pieces: [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)],
      copy: syntheticCopy(new Map([["folder:1:FRONT", jpeg("front")]])), objects,
    });
    assert.equal(result.held, 1);
    assert.equal(result.stored, 0);
    assert.equal((await rowsOf(rig, ctx)).length, 0, "0 linha");
    assert.equal(objects.objects.size, 0, "0 objeto");
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, import_batch_id: ctx.batchId } });
    assert.ok(issues.some((issue) => issue.reason.includes("source_system_mismatch")), `pendência de sistema: ${issues.map((i) => i.reason).join("|")}`);
  });

  test("T-R5-D10: non stored replay never downgrades stored", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("d10");
    const processId = await seedProcess(ctx, "d10");
    const objects = fakeObjectStore();
    const piece = photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId);
    await apply(rig, ctx, [piece], new Map([["folder:1:FRONT", jpeg("front")]]), objects);
    const [before] = await rowsOf(rig, ctx);
    const batch = await rig.newBatch(ctx.tenantId);
    const result = await apply(rig, ctx, [piece], new Map(), objects, batch);
    assert.deepEqual(result, { total: 1, stored: 0, absent: 0, held: 1 });
    const [after] = await rowsOf(rig, ctx);
    assert.equal(after!.status, "stored");
    assert.equal(eight(after!), eight(before!), "provas idênticas");
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, import_batch_id: batch } });
    assert.ok(issues.some((issue) => issue.reason.includes("stored_preserved")), "desfecho stored_preserved");
  });

  test("T-R6-D2: pending reconciler finishes a valid object without replay and refuses the rest", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("r6d2");
    const processId = await seedProcess(ctx, "r6d2");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_assinatura", "9");
    const bytes = jpeg("front");
    const pieces = [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId)];
    const flaky = fakeObjectStore();
    flaky.hook = (event) => { if (event === "after") throw new Error("queda injetada"); };
    await assert.rejects(apply(rig, ctx, pieces, new Map([["folder:1:FRONT", bytes]]), flaky), /queda injetada/);
    const sigPending = await simulate15a(rig, ctx, recordId, "veiculos_assinatura", "ve_assinatura");
    const store = { readObject: async ({ objectKey }: { objectKey: string }) => flaky.objects.get(objectKey) ?? null };

    const report = await reconcilePendingLegacyObjects(rig.role.client as PrismaClient, ctx.tenantId, store, { olderThanMs: 0, limit: 10, storageProvider: "local" });
    assert.equal(report.examined, 1, "só a pendente com chave e hash");
    assert.equal(report.stored, 1);
    const rows = await rowsOf(rig, ctx);
    assert.equal(rows.find((row) => row.source_column === "vef_nome_foto_adicional1")!.status, "stored");
    assert.equal(rows.find((row) => row.id === sigPending.id)!.status, "pending_ingestion", "a pendente sem hash segue pendente");
    const again = await reconcilePendingLegacyObjects(rig.role.client as PrismaClient, ctx.tenantId, store, { olderThanMs: 0, limit: 10, storageProvider: "local" });
    assert.equal(again.examined, 0, "idempotente");

    const ctx2 = await rig.prepare("r6d2b");
    const process2 = await seedProcess(ctx2, "r6d2b");
    const pieces2 = [photoPiece("folder:2:A", "2", "vef_nome_foto_adicional1", "FRONT", process2), photoPiece("folder:2:B", "2", "vef_nome_foto_adicional2", "REAR", process2)];
    const files2 = new Map([["folder:2:A", jpeg("a")], ["folder:2:B", jpeg("b")]]);
    const flaky2 = fakeObjectStore();
    flaky2.hook = (event) => { if (event === "after") throw new Error("queda injetada"); };
    await assert.rejects(apply(rig, ctx2, pieces2, files2, flaky2), /queda injetada/);
    const reserved = await rowsOf(rig, ctx2);
    assert.equal(reserved.length, 2, "as reservas foram confirmadas antes de qualquer objeto");
    const keyB = reserved.find((row) => row.source_column === "vef_nome_foto_adicional2")!.storage_key!;
    const store2 = { readObject: async ({ objectKey }: { objectKey: string }) => (objectKey === keyB ? Buffer.from("outros bytes") : null) };
    const report2 = await reconcilePendingLegacyObjects(rig.role.client as PrismaClient, ctx2.tenantId, store2, { olderThanMs: 0, limit: 10, storageProvider: "local" });
    assert.equal(report2.objectAbsent, 1, "objeto ausente");
    assert.equal(report2.objectDiverges, 1, "objeto com outros bytes");
    assert.equal(report2.stored, 0);
    for (const row of await rowsOf(rig, ctx2)) assert.equal(row.status, "pending_ingestion");
  });

  test("T-R6-D3: same origin with different bytes cannot replace the object or the expected hash", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("r6d3");
    const processId = await seedProcess(ctx, "r6d3");
    const objects = fakeObjectStore();
    const piece = photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", processId);
    const original = jpeg("original");
    await apply(rig, ctx, [piece], new Map([["folder:1:FRONT", original]]), objects);
    const [before] = await rowsOf(rig, ctx);
    const keyBefore = [...objects.objects.keys()];
    const batch = await rig.newBatch(ctx.tenantId);
    const result = await apply(rig, ctx, [piece], new Map([["folder:1:FRONT", jpeg("outros-bytes")]]), objects, batch);
    assert.equal(result.held, 1, "divergência retém a peça");
    const [after] = await rowsOf(rig, ctx);
    assert.equal(eight(after!), eight(before!), "linha intacta");
    assert.deepEqual([...objects.objects.keys()], keyBefore);
    assert.ok(objects.objects.get(keyBefore[0]!)!.equals(original), "objeto não foi substituído");

    const ctx2 = await rig.prepare("r6d3b");
    const process2 = await seedProcess(ctx2, "r6d3b");
    const key = legacyAttachmentObjectKey({ tenantId: ctx2.tenantId, sourceSystem: SOURCE_SYSTEM, sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", pieceRole: "photo" });
    const squatted = fakeObjectStore(new Map([[key, Buffer.from("lixo")]]));
    const result2 = await apply(rig, ctx2, [photoPiece("folder:1:FRONT", "1", "vef_nome_foto_adicional1", "FRONT", process2)], new Map([["folder:1:FRONT", jpeg("front")]]), squatted);
    assert.equal(result2.held, 1);
    assert.equal(result2.stored, 0);
    const [pending] = await rowsOf(rig, ctx2);
    assert.equal(pending!.status, "pending_ingestion", "nunca `stored` por conflito de objeto");
    assert.ok(squatted.objects.get(key)!.equals(Buffer.from("lixo")), "o objeto existente não foi reescrito");
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx2.tenantId, import_batch_id: ctx2.batchId } });
    assert.ok(issues.some((issue) => issue.reason.includes("object_conflict")));
  });
}
