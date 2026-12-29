// B-LEG-M02-15b — Arquivo 2 (Postgres 16, papel efêmero NOSUPERUSER NOBYPASSRLS): T-08 replay/conflito
// de hash + status de verificação em persistência real + plug da assinatura pendente da 15a; T-09 três
// organizações sem travessia de storage/Attachment/HistoricalAttachment e custódia tenant-first.
// Fixtures sintéticas (JPEG/PDF), sem dado de pessoa; sem relógio, sem skip, sem retry. A verificação
// de conteúdo roda offline no scanner noop de desenvolvimento (NODE_ENV default).

import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  applyLegacyM02Media,
  isServableLegacyM02Media,
  LEGACY_M02_MEDIA_SLICE_SIZE,
} from "../src/modules/legacy-import/importers/m02-media.import.js";
import type {
  LegacyM02MediaPieceInput,
  LegacyM02MediaPrivateCopy,
} from "../src/modules/legacy-import/importers/m02-media.js";
import {
  LegacyMediaIngestError,
  LegacyMediaIngestor,
  type LegacyMediaObjectStore,
} from "../src/modules/legacy-import/media/ingest.js";
import { isLegacyAttachmentObjectKey } from "../src/modules/legacy-import/media/legacy-media-object-key.js";
import { PrismaLegacyMediaPersistence } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const SOURCE_SYSTEM = "legacy-synthetic";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PDF = Buffer.from("%PDF-1.7\nsynthetic-m02-15b");
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

type Ctx = {
  readonly tenantId: string;
  readonly userId: string;
  readonly batchId: string;
  readonly admin: PrismaClient;
  readonly role: EphemeralRole;
};

/** Cópia privada sintética do M14: referência opaca → bytes; null = arquivo ausente. */
function syntheticCopy(files: ReadonlyMap<string, Buffer>): LegacyM02MediaPrivateCopy {
  return { async readPiece({ sourceRef }) { return files.get(sourceRef) ?? null; } };
}

/** Object store sintético tenant-scoped: a chave carrega o tenant, para provar a não-travessia. */
function fakeObjectStore(): LegacyMediaObjectStore & { readonly keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async storeVerified(input) {
      const storageKey = input.objectKey ?? `${input.tenantId}/${input.importBatchId}/${input.checksumSha256}`;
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

async function seedProcess(ctx: Ctx, tag: string): Promise<string> {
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

  async function prepare(tag: string): Promise<Ctx> {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await admin.tenant.create({ data: { name: `Midia M02 ${tag} ${suffix}`, slug: `m0215b-${tag}-${suffix}` } });
    created.push(tenant.id);
    const user = await withTenantRls(admin, tenant.id, (tx) =>
      tx.user.create({ data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `m0215b-${tag}-${suffix}@example.test` } }),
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
    return { tenantId: tenant.id, userId: user.id, batchId: batch.id, admin, role };
  }

  return { admin, role, roles, prepare, tenantIds: (): string[] => [...created] };
}

if (!connectionString) {
  test("B-LEG-M02-15b · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  test("M02-M14 DB: foto sem patio fica em espera sem objeto ou vinculo, inclusive no replay", async () => {
    const ctx = await (await harness()).prepare("m14-sem-patio");
    const processId = await seedProcess(ctx, "sem-patio");
    const historicalRecordId = await seedHistoricalRecord(ctx, "veiculos_fotos", "126");
    const sourceRef = "piece-1";
    const objects = fakeObjectStore();
    const input = {
      sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, requireProvenYard: true as const,
      pieces: [{
        sourceRef, sourceTable: "veiculos_fotos", sourceKey: "125", sourceColumn: "vef_foto",
        kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId },
        eventAt: "2019-01-01T12:00:00.000Z",
        episode: { sourceKey: "passagem-1", vehicleSourceKey: "125", enteredAt: null, exitedAt: null },
      }, {
        sourceRef: "piece-2", sourceTable: "veiculos_fotos", sourceKey: "126", sourceColumn: "vef_foto",
        kind: "photo", stage: "ENTRY", position: "REAR", custody: { kind: "closed", historicalRecordId },
        eventAt: "2019-01-01T12:00:00.000Z",
        episode: { sourceKey: "passagem-2", vehicleSourceKey: "126", enteredAt: null, exitedAt: null },
      }] satisfies LegacyM02MediaPieceInput[],
      copy: syntheticCopy(new Map([[sourceRef, JPEG], ["piece-2", JPEG]])),
      objects,
    };
    for (const pass of [1, 2]) {
      assert.deepEqual(await applyLegacyM02Media(ctx.admin, ctx.tenantId, input),
        { total: 2, held: 2, absent: 0, stored: 0 }, `passada ${pass}`);
    }
    assert.deepEqual(objects.keys, []);
    const where = { tenant_id: ctx.tenantId, source_table: "veiculos_fotos" };
    assert.equal(await ctx.admin.historicalAttachment.count({ where }), 0);
    assert.equal(await ctx.admin.historicalRecord.count({ where: { ...where, id: historicalRecordId } }), 1);
    assert.equal(await ctx.admin.legacyImportIssue.count({ where: { ...where, issue_code: "ORPHAN_PARENT" } }), 2);
  });

  after(async () => {
    if (!harnessPromise) return;
    const rig = await harnessPromise;
    const all = rig.tenantIds();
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

  test("B-LEG-M02-15b T-08: repetir a mesma origem+hash não duplica; status de verificação gravado em persistência real", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("t08replay");
    const processId = await seedProcess(ctx, "t08replay");
    const objects = fakeObjectStore();
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-front")]);
    const files = new Map([["folder:1:FRONT", bytes]]);
    const pieces: LegacyM02MediaPieceInput[] = [{
      sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1",
      kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
    }];
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces, copy: syntheticCopy(files), objects };
    assert.equal(LEGACY_M02_MEDIA_SLICE_SIZE, 50);
    const first = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    assert.equal(first.stored, 1);
    const second = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, input);
    assert.equal(second.stored, 1, "replay converge para o mesmo estado");
    const manifestRows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });
    assert.equal(manifestRows.length, 1, "repetir não duplica o manifesto");
    const attachments = await rig.admin.attachment.findMany({ where: { tenant_id: ctx.tenantId, entity_type: "impound_process", entity_id: processId } });
    assert.equal(attachments.length, 0, "a peça do legado não entra no dossiê (Attachment): só em historical_attachments");
    const row = manifestRows[0]!;
    assert.equal(row.status, "stored");
    assert.equal(row.checksum_sha256, sha(bytes));
    assert.ok(row.integrity_verified_at instanceof Date);
    assert.ok(row.content_check_approved_at instanceof Date);
    assert.equal(isServableLegacyM02Media({ status: row.status, integrityVerifiedAt: row.integrity_verified_at, contentCheckApprovedAt: row.content_check_approved_at }), true);
    assert.equal(isServableLegacyM02Media({ status: row.status, integrityVerifiedAt: null, contentCheckApprovedAt: row.content_check_approved_at }), false, "M05: stored sem prova de integridade nao e servivel");
    assert.equal(isServableLegacyM02Media({ status: row.status, integrityVerifiedAt: row.integrity_verified_at, contentCheckApprovedAt: null }), false, "M05: stored sem prova de conteudo nao e servivel");
  });

  test("B-LEG-M02-15b T-08: origem igual com hash divergente vira pendência e a origem gravada fica intacta (M06)", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("t08conflict");
    const processId = await seedProcess(ctx, "t08conflict");
    const objects = fakeObjectStore();
    const bytesA = Buffer.concat([JPEG, Buffer.from("synthetic-A")]);
    const bytesB = Buffer.concat([JPEG, Buffer.from("synthetic-B")]);
    const piece: LegacyM02MediaPieceInput = {
      sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1",
      kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
    };
    const base = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces: [piece], objects };
    await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map([["folder:1:FRONT", bytesA]])) });
    const conflict = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map([["folder:1:FRONT", bytesB]])) });
    assert.equal(conflict.held, 1);
    assert.equal(conflict.stored, 0);
    const row = await rig.admin.historicalAttachment.findFirst({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });
    assert.equal(row?.checksum_sha256, sha(bytesA), "a origem gravada permanece intacta");
    assert.equal(row?.status, "stored");
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, issue_code: "MISSING_MEDIA" } });
    assert.ok(issues.some((issue) => issue.reason.includes("hash_divergence")));
  });

  test("B-LEG-M02-15b T-08: plug da assinatura pendente atualiza a linha no lugar (1 por coluna); replay mantém 1; hash divergente falha fechado", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("t08sig");
    const recordId = await seedHistoricalRecord(ctx, "veiculos_assinatura", "9");
    await withTenantRls(rig.admin, ctx.tenantId, (tx) =>
      tx.historicalAttachment.create({
        data: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_system: SOURCE_SYSTEM, source_table: "veiculos_assinatura", source_key: "9", source_column: "ve_assinatura", piece_role: "signature", kind: "legacy_base64", status: "pending_ingestion" },
      }),
    );
    const objects = fakeObjectStore();
    const persistence = new PrismaLegacyMediaPersistence(rig.role.client as PrismaClient);
    const ingestor = new LegacyMediaIngestor(objects, persistence);
    const sigBytes = Buffer.concat([JPEG, Buffer.from("synthetic-signature")]);
    const ingestInput = {
      tenantId: ctx.tenantId, importBatchId: ctx.batchId, historicalRecordId: recordId,
      sourceTable: "veiculos_assinatura", sourceColumn: "ve_assinatura", kind: "signature" as const,
      base64: sigBytes.toString("base64"), manifestRef: "sig:9:ve_assinatura", actorUserId: ctx.userId,
    };
    const first = await ingestor.ingestPendingSignature(ingestInput);
    assert.equal(first.availability, "disponivel");
    const rows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_table: "veiculos_assinatura", source_column: "ve_assinatura" } });
    assert.equal(rows.length, 1, "uma linha por coluna");
    assert.equal(rows[0]!.status, "stored");
    assert.equal(rows[0]!.kind, "signature");
    assert.equal(rows[0]!.manifest_ref, "sig:9:ve_assinatura");
    assert.equal(rows[0]!.checksum_sha256, sha(sigBytes));
    assert.ok(rows[0]!.integrity_verified_at instanceof Date);
    const replay = await ingestor.ingestPendingSignature(ingestInput);
    assert.equal(replay.attachment_id, first.attachment_id);
    assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_table: "veiculos_assinatura", source_column: "ve_assinatura" } }), 1);
    const otherBase64 = Buffer.concat([JPEG, Buffer.from("synthetic-signature-OTHER")]).toString("base64");
    // T-08c (C2-01): a recusa é LegacyMediaIngestError (reexportada por media/ingest.js), não Error puro.
    await assert.rejects(ingestor.ingestPendingSignature({ ...ingestInput, base64: otherBase64 }), (error: unknown) => {
      assert.ok(error instanceof LegacyMediaIngestError, "T-08c: a recusa tem de ser LegacyMediaIngestError");
      assert.equal(error.reason, "source_record_changed");
      assert.equal(error.message, "legacy_media_ingest_failed:source_record_changed");
      return true;
    });
    const intact = await rig.admin.historicalAttachment.findFirst({ where: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_column: "ve_assinatura" } });
    assert.equal(intact?.checksum_sha256, sha(sigBytes));
    assert.equal(intact?.status, "stored");
  });

  test("B-LEG-M02-15b T-09: 3 organizações sem travessia de storage/Attachment/HistoricalAttachment; custódia tenant-first", async () => {
    const rig = await harness();
    const tenantA = await rig.prepare("t09a");
    const tenantB = await rig.prepare("t09b");
    const tenantC = await rig.prepare("t09c");
    const processA = await seedProcess(tenantA, "t09a");
    const recordA = await seedHistoricalRecord(tenantA, "veiculos_docto", "7");
    const objects = fakeObjectStore();
    const files = new Map([["folder:1:FRONT", Buffer.concat([JPEG, Buffer.from("synthetic-front")])], ["s3:1:ve_doctoPDF1", PDF]]);
    const pieces: LegacyM02MediaPieceInput[] = [
      { sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId: processA }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } },
      { sourceRef: "s3:1:ve_doctoPDF1", sourceTable: "veiculos_docto", sourceKey: "7", sourceColumn: "ve_doctoPDF1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordA }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } },
    ];
    const applied = await applyLegacyM02Media(rig.role.client as PrismaClient, tenantA.tenantId, { sourceSystem: SOURCE_SYSTEM, importBatchId: tenantA.batchId, actorUserId: tenantA.userId, pieces, copy: syntheticCopy(files), objects });
    assert.equal(applied.stored, 2);
    assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: tenantA.tenantId } }), 2);
    assert.equal(await rig.admin.attachment.count({ where: { tenant_id: tenantA.tenantId } }), 0, "nenhum Attachment do dossiê");
    for (const other of [tenantB, tenantC]) {
      assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: other.tenantId } }), 0);
      assert.equal(await rig.admin.attachment.count({ where: { tenant_id: other.tenantId } }), 0);
    }
    assert.ok(objects.keys.length >= 2);
    assert.ok(objects.keys.every((key) => key.startsWith(`${tenantA.tenantId}/`)), "storage é tenant-scoped");
    assert.ok(objects.keys.every((key) => isLegacyAttachmentObjectKey(key)), "toda chave é a chave de identidade da peça (R6)");
    assert.equal(new Set(objects.keys).size, 2, "uma chave por peça");
    const refs = ["folder:1:FRONT", "s3:1:ve_doctoPDF1"];
    const crossing = await withTenantRls(rig.role.client as PrismaClient, tenantB.tenantId, (tx) => tx.historicalAttachment.findMany({ where: { manifest_ref: { in: refs } } }));
    assert.equal(crossing.length, 0, "RLS não deixa B ler o manifesto de A");
    const crossingAtt = await withTenantRls(rig.role.client as PrismaClient, tenantB.tenantId, (tx) => tx.attachment.findMany({ where: { entity_id: processA } }));
    assert.equal(crossingAtt.length, 0, "RLS não deixa B ler o Attachment de A");
    const orphan = await applyLegacyM02Media(rig.role.client as PrismaClient, tenantB.tenantId, {
      sourceSystem: SOURCE_SYSTEM, importBatchId: tenantB.batchId, actorUserId: tenantB.userId,
      pieces: [{ sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId: processA }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null } }],
      copy: syntheticCopy(files), objects,
    });
    assert.equal(orphan.held, 1);
    assert.equal(orphan.stored, 0);
    assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: tenantB.tenantId } }), 0);
    assert.ok(await rig.admin.legacyImportIssue.count({ where: { tenant_id: tenantB.tenantId, issue_code: "ORPHAN_PARENT" } }) >= 1);
  });

  // Emenda 5 (VOLTA do #826): mídia `stored` nunca rebaixa por replay (R1–R5). "Igual campo a campo" = os 8
  // campos lidos pelo cliente administrador antes e depois, `updated_at` incluído (prova que não houve escrita).
  type ManifestRow = NonNullable<Awaited<ReturnType<PrismaClient["historicalAttachment"]["findFirst"]>>>;
  const eightFields = (row: ManifestRow) => ({
    status: row.status,
    storage_provider: row.storage_provider,
    storage_key: row.storage_key,
    checksum_sha256: row.checksum_sha256,
    size_bytes: row.size_bytes,
    integrity_verified_at: row.integrity_verified_at,
    content_check_approved_at: row.content_check_approved_at,
    updated_at: row.updated_at,
  });
  const photoPiece = (processId: string): LegacyM02MediaPieceInput => ({
    sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1",
    kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
  });
  const signaturePiece = (recordId: string): LegacyM02MediaPieceInput => ({
    sourceRef: "sig:9:ve_assinatura", sourceTable: "veiculos_assinatura", sourceKey: "9", sourceColumn: "ve_assinatura",
    kind: "signature", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
  });
  const seedPendingSignature = (rig: Harness, ctx: Ctx, recordId: string) =>
    withTenantRls(rig.admin, ctx.tenantId, (tx) =>
      tx.historicalAttachment.create({
        data: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_system: SOURCE_SYSTEM, source_table: "veiculos_assinatura", source_key: "9", source_column: "ve_assinatura", piece_role: "signature", kind: "legacy_base64", status: "pending_ingestion" },
      }),
    );
  const signatureRows = (rig: Harness, ctx: Ctx, recordId: string) =>
    rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, historical_record_id: recordId, source_table: "veiculos_assinatura", source_column: "ve_assinatura" } });

  test("B-LEG-M02-15b T-10 (REV-C2): replay com origem ausente preserva a mídia stored, as referências e as provas", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("t10");
    const processId = await seedProcess(ctx, "t10");
    const objects = fakeObjectStore();
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-t10")]);
    const base = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces: [photoPiece(processId)], objects };
    const first = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map([["folder:1:FRONT", bytes]])) });
    assert.equal(first.stored, 1);
    const before = await rig.admin.historicalAttachment.findFirst({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });
    assert.ok(before !== null);
    assert.equal(before.status, "stored");
    const attBefore = await rig.admin.attachment.findMany({ where: { tenant_id: ctx.tenantId, entity_type: "impound_process", entity_id: processId } });
    assert.equal(attBefore.length, 0, "a peça aberta não grava no dossiê");

    const second = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map()) });

    assert.deepEqual(second, { total: 1, stored: 0, absent: 0, held: 1 }, "a mídia preservada conta como retida (held), nunca como ausente");
    const rows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });
    assert.equal(rows.length, 1, "não nasce segunda linha");
    const afterRow = rows[0]!;
    assert.equal(afterRow.id, before.id);
    assert.deepEqual(eightFields(afterRow), eightFields(before), "a linha stored fica igual campo a campo (updated_at incluído)");
    assert.equal(isServableLegacyM02Media({ status: afterRow.status, integrityVerifiedAt: afterRow.integrity_verified_at, contentCheckApprovedAt: afterRow.content_check_approved_at }), true);
    const attAfter = await rig.admin.attachment.findMany({ where: { tenant_id: ctx.tenantId, entity_type: "impound_process", entity_id: processId } });
    assert.equal(attAfter.length, 0, "continua sem Attachment depois do replay");
    assert.equal(afterRow.process_id, processId, "o dono da custódia aberta fica na própria linha");
    const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, import_batch_id: ctx.batchId, issue_code: "MISSING_MEDIA" } });
    assert.equal(issues.length, 1, "uma pendência por origem (R4)");
    const reasons = issues[0]!.reason.split(";");
    assert.ok(reasons.includes("vef_nome_foto_adicional1:stored_preserved:origin_absent"), `pendência de R3 ausente: ${issues[0]!.reason}`);
    assert.ok(reasons.includes("vef_nome_foto_adicional1:absent"), `o motivo do plano não pode sumir (R4): ${issues[0]!.reason}`);
    assert.equal(issues[0]!.severity, "review");
  });

  test("B-LEG-M02-15b T-11: replay que reclassifica a origem não rebaixa mídia stored", async () => {
    const rig = await harness();
    const subcases = [
      { tag: "scan", change: { legacyStatus: "scan_failed" as const }, cause: "scan_failed" },
      { tag: "review", change: { legacyStatus: "pending_review" as const }, cause: "quarantine" },
      { tag: "corrupt", change: { legacyStatus: "corrupt" as const }, cause: "scan_failed" },
      { tag: "declared", change: { declaredSha256: "0".repeat(64) }, cause: "scan_failed" },
    ];
    for (const subcase of subcases) {
      const ctx = await rig.prepare(`t11${subcase.tag}`);
      const recordId = await seedHistoricalRecord(ctx, "veiculos_docto", "7");
      const objects = fakeObjectStore();
      const piece: LegacyM02MediaPieceInput = {
        sourceRef: "s3:1:ve_doctoPDF1", sourceTable: "veiculos_docto", sourceKey: "7", sourceColumn: "ve_doctoPDF1",
        kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_01", custody: { kind: "closed", historicalRecordId: recordId }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
      };
      const base = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, objects, copy: syntheticCopy(new Map([["s3:1:ve_doctoPDF1", PDF]])) };
      const first = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, pieces: [piece] });
      assert.equal(first.stored, 1, subcase.tag);
      const before = await rig.admin.historicalAttachment.findFirst({ where: { tenant_id: ctx.tenantId, manifest_ref: "s3:1:ve_doctoPDF1" } });
      assert.ok(before !== null, subcase.tag);
      assert.equal(before.status, "stored", subcase.tag);

      const second = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, pieces: [{ ...piece, ...subcase.change }] });

      assert.deepEqual(second, { total: 1, stored: 0, absent: 0, held: 1 }, subcase.tag);
      const rows = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, manifest_ref: "s3:1:ve_doctoPDF1" } });
      assert.equal(rows.length, 1, subcase.tag);
      assert.deepEqual(eightFields(rows[0]!), eightFields(before), `${subcase.tag}: a linha stored fica igual campo a campo`);
      const issues = await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctx.tenantId, import_batch_id: ctx.batchId, issue_code: "MISSING_MEDIA" } });
      assert.equal(issues.length, 1, subcase.tag);
      assert.ok(issues[0]!.reason.split(";").includes(`ve_doctoPDF1:stored_preserved:${subcase.cause}`), `${subcase.tag}: ${issues[0]!.reason}`);
    }
  });

  test("B-LEG-M02-15b T-12: assinatura — stored não rebaixa por replay sem origem; pendente sem origem fica em 1 linha por coluna", async () => {
    const rig = await harness();

    // (a) linha pending_ingestion da 15a → stored pelo executor → replay ausente: 1 linha, stored, igual campo a campo.
    const ctxA = await rig.prepare("t12a");
    const recordA = await seedHistoricalRecord(ctxA, "veiculos_assinatura", "9");
    await seedPendingSignature(rig, ctxA, recordA);
    const objectsA = fakeObjectStore();
    const sigBytes = Buffer.concat([JPEG, Buffer.from("synthetic-t12")]);
    const baseA = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctxA.batchId, actorUserId: ctxA.userId, pieces: [signaturePiece(recordA)], objects: objectsA };
    const firstA = await applyLegacyM02Media(rig.role.client as PrismaClient, ctxA.tenantId, { ...baseA, copy: syntheticCopy(new Map([["sig:9:ve_assinatura", sigBytes]])) });
    assert.equal(firstA.stored, 1);
    const rowsA1 = await signatureRows(rig, ctxA, recordA);
    assert.equal(rowsA1.length, 1);
    assert.equal(rowsA1[0]!.status, "stored");
    const replayA = await applyLegacyM02Media(rig.role.client as PrismaClient, ctxA.tenantId, { ...baseA, copy: syntheticCopy(new Map()) });
    assert.deepEqual(replayA, { total: 1, stored: 0, absent: 0, held: 1 });
    const rowsA2 = await signatureRows(rig, ctxA, recordA);
    assert.equal(rowsA2.length, 1, "(a) uma linha por coluna");
    assert.equal(rowsA2[0]!.id, rowsA1[0]!.id);
    assert.deepEqual(eightFields(rowsA2[0]!), eightFields(rowsA1[0]!), "(a) a assinatura stored fica igual campo a campo");

    // (b) linha pending_ingestion + origem ausente já na 1ª passada: 1 linha na coluna, missing, sem chave.
    const ctxB = await rig.prepare("t12b");
    const recordB = await seedHistoricalRecord(ctxB, "veiculos_assinatura", "9");
    const pending = await seedPendingSignature(rig, ctxB, recordB);
    const firstB = await applyLegacyM02Media(rig.role.client as PrismaClient, ctxB.tenantId, {
      sourceSystem: SOURCE_SYSTEM, importBatchId: ctxB.batchId, actorUserId: ctxB.userId, pieces: [signaturePiece(recordB)], objects: fakeObjectStore(), copy: syntheticCopy(new Map()),
    });
    assert.deepEqual(firstB, { total: 1, stored: 0, absent: 1, held: 0 });
    const rowsB = await signatureRows(rig, ctxB, recordB);
    assert.equal(rowsB.length, 1, "(b) uma linha por coluna");
    assert.equal(rowsB[0]!.id, pending.id, "(b) a linha pendente da 15a é atualizada no lugar");
    assert.equal(rowsB[0]!.status, "missing");
    assert.equal(rowsB[0]!.storage_key, null);
    assert.equal(rowsB[0]!.storage_provider, null);
  });

  test("B-LEG-M02-15b T-14: ausente e depois presente sobe para stored em 1 linha; ausente de novo preserva", async () => {
    const rig = await harness();
    const ctx = await rig.prepare("t14");
    const processId = await seedProcess(ctx, "t14");
    const objects = fakeObjectStore();
    const bytes = Buffer.concat([JPEG, Buffer.from("synthetic-t14")]);
    const base = { sourceSystem: SOURCE_SYSTEM, importBatchId: ctx.batchId, actorUserId: ctx.userId, pieces: [photoPiece(processId)], objects };
    const rowsOf = () => rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId, manifest_ref: "folder:1:FRONT" } });

    const pass1 = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map()) });
    assert.deepEqual(pass1, { total: 1, stored: 0, absent: 1, held: 0 });
    const rows1 = await rowsOf();
    assert.equal(rows1.length, 1);
    assert.equal(rows1[0]!.status, "missing");

    const pass2 = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map([["folder:1:FRONT", bytes]])) });
    assert.equal(pass2.stored, 1);
    const rows2 = await rowsOf();
    assert.equal(rows2.length, 1, "a subida não cria segunda linha");
    assert.equal(rows2[0]!.id, rows1[0]!.id, "a MESMA linha sobe para stored");
    assert.equal(rows2[0]!.status, "stored");
    assert.equal(rows2[0]!.checksum_sha256, sha(bytes));
    assert.ok(rows2[0]!.integrity_verified_at instanceof Date);
    assert.ok(rows2[0]!.content_check_approved_at instanceof Date);

    const pass3 = await applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, { ...base, copy: syntheticCopy(new Map()) });
    assert.deepEqual(pass3, { total: 1, stored: 0, absent: 0, held: 1 });
    const rows3 = await rowsOf();
    assert.equal(rows3.length, 1);
    assert.deepEqual(eightFields(rows3[0]!), eightFields(rows2[0]!), "ausente de novo: a linha stored fica igual à da 2ª passada");
  });
}