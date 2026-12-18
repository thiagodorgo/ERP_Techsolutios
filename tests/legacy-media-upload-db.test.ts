// B-GRV-MIGRACAO-MIDIA — o envio da virada no Postgres real, sob papel NOSUPERUSER NOBYPASSRLS (arnês
// `createEphemeralRole`) e RLS FORCE: isolamento entre organizações (CA-02), idempotência da reserva (CA-03) e o
// portão do manifesto (CA-08). O armazenamento é dublado em memória (nenhuma chamada à AWS). Dado só sintético.
import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { S3LegacyMediaMultipartGateway } from "../src/modules/legacy-import/media/legacy-media-multipart-upload.js";
import { PrismaLegacyMediaUploadRepository } from "../src/modules/legacy-import/legacy-media-upload.repository.js";
import { LegacyMediaUploadService } from "../src/modules/legacy-import/legacy-media-upload.service.js";
import { LegacyMediaUploadError } from "../src/modules/legacy-import/legacy-media-upload.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.LOG_LEVEL = "silent";
const connectionString = process.env.DATABASE_URL;

// Cliente S3 dublado em memória (mesmo dublê de tests/legacy-media-multipart-upload.test.ts).
class FakeMultipartS3 {
  readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  readonly objects = new Map<string, Buffer>();
  readonly calls: string[] = [];
  private counter = 0;

  putPart(uploadId: string, partNumber: number, bytes: Buffer) {
    this.uploads.get(uploadId)!.parts.set(partNumber, bytes);
    return { etag: `"${createHash("md5").update(bytes).digest("hex")}"`, checksum: createHash("sha256").update(bytes).digest("base64") };
  }

  async send(command: { constructor: { name: string }; input: Record<string, any> }): Promise<unknown> {
    const name = command.constructor.name;
    const input = command.input;
    this.calls.push(name);
    switch (name) {
      case "CreateMultipartUploadCommand": {
        const id = `mpu-db-${++this.counter}`;
        this.uploads.set(id, { key: input.Key, parts: new Map() });
        return { UploadId: id };
      }
      case "ListPartsCommand": {
        const upload = this.uploads.get(input.UploadId)!;
        return {
          Parts: [...upload.parts.entries()].map(([PartNumber, bytes]) => ({
            PartNumber, ETag: `"${createHash("md5").update(bytes).digest("hex")}"`,
            ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"), Size: bytes.length,
          })),
          IsTruncated: false,
        };
      }
      case "CompleteMultipartUploadCommand": {
        const upload = this.uploads.get(input.UploadId)!;
        this.objects.set(upload.key, Buffer.concat((input.MultipartUpload.Parts as Array<{ PartNumber: number }>).map((p) => upload.parts.get(p.PartNumber)!)));
        this.uploads.delete(input.UploadId);
        return {};
      }
      case "GetObjectCommand":
        return { Body: Readable.from([this.objects.get(input.Key)!]) };
      case "AbortMultipartUploadCommand":
        this.uploads.delete(input.UploadId);
        return {};
      default:
        throw new Error(`comando inesperado ${name}`);
    }
  }
}

function actorFor(tenantId: string, userId: string): AuthenticatedActor {
  return { tenantId, userId, roles: ["tenant_admin"], permissions: resolvePermissionsForRoles(["tenant_admin"]), explicitPermissions: false };
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function rejectsWith(promise: Promise<unknown>, statusCode: number, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof LegacyMediaUploadError, String(error));
    assert.equal(error.statusCode, statusCode);
    assert.equal(error.reason, reason);
    return true;
  });
}

if (!connectionString) {
  test("B-GRV-MIGRACAO-MIDIA · envio no Postgres exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = { admin: PrismaClient; role: EphemeralRole; tenantIds: string[] };
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> =>
    (harnessPromise ??= (async () => {
      const admin = createPrismaClient(connectionString);
      const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 5 }));
      return { admin, role, tenantIds: [] };
    })());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      if (h.tenantIds.length > 0) {
        await h.admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
          await tx.$executeRawUnsafe(`DELETE FROM legacy_media_uploads WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM legacy_import_batches WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, h.tenantIds);
        });
      }
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  async function seedOrg(h: Harness, tag: string) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await h.admin.tenant.create({ data: { name: `Envio ${tag}-${suffix}`, slug: `grv-midia-${tag}-${suffix}` } });
    h.tenantIds.push(tenant.id);
    const batchIds: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const batch = await withTenantRls(h.admin, tenant.id, (tx) =>
        tx.legacyImportBatch.create({
          data: {
            tenant_id: tenant.id,
            source_snapshot: "synthetic-cutover-snapshot",
            extractor_version: "extractor-v1",
            transformer_version: "transformer-v1",
            dictionary_version: "dictionary-v1",
            scope: "archive",
          },
        }),
      );
      batchIds.push(batch.id);
    }
    return { tenantId: tenant.id, actor: actorFor(tenant.id, randomUUID()), batchId: batchIds[0]!, otherBatchId: batchIds[1]! };
  }

  function serviceFor(h: Harness, s3 = new FakeMultipartS3()) {
    const gateway = new S3LegacyMediaMultipartGateway({
      bucket: "bucket-sintetico-db",
      prefix: "virada",
      client: s3,
      presign: async (_client, _command, options) => `https://example.invalid/part?X-Amz-Expires=${options.expiresIn}`,
    });
    return { s3, service: new LegacyMediaUploadService(new PrismaLegacyMediaUploadRepository(h.role.client), gateway, { log: () => undefined }) };
  }

  function reserveInput(batchId: string, bytes: Buffer, overrides: Partial<{ uploadId: string; clientActionId: string }> = {}) {
    return {
      uploadId: overrides.uploadId ?? randomUUID(),
      clientActionId: overrides.clientActionId ?? randomUUID(),
      importBatchId: batchId,
      expectedSizeBytes: bytes.length,
      expectedSha256: sha256Hex(bytes),
      contentType: "application/octet-stream",
    };
  }

  async function rawRows(h: Harness, tenantId: string) {
    return h.admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT upload_id::text, client_action_id::text, import_batch_id::text, status, storage_upload_id, expected_sha256,
              expected_size_bytes::text, completed_parts::text, updated_at::text, completed_at::text
         FROM legacy_media_uploads WHERE tenant_id = $1::uuid ORDER BY upload_id`,
      tenantId,
    );
  }

  async function sendToReady(svc: ReturnType<typeof serviceFor>, actor: AuthenticatedActor, input: ReturnType<typeof reserveInput>, bytes: Buffer) {
    const reserved = await svc.service.reserve(actor, input);
    const part = svc.s3.putPart(reserved.storageUploadId!, 1, bytes);
    return svc.service.complete(actor, input.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]);
  }

  test("envio de outra organização é invisível sob papel sem bypass", async () => {
    const h = await harness();
    const [posture] = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    const a = await seedOrg(h, "iso-a");
    const b = await seedOrg(h, "iso-b");
    const svc = serviceFor(h);
    const bytes = Buffer.from("dump-sintetico-da-organizacao-a");
    const input = reserveInput(a.batchId, bytes);
    const reserved = await svc.service.reserve(a.actor, input);
    assert.equal(reserved.status, "uploading");
    const before = await rawRows(h, a.tenantId);
    assert.equal(before.length, 1);

    // B não lê, não envia parte, não conclui, não cancela e não usa no portão o envio de A
    await rejectsWith(svc.service.status(b.actor, input.uploadId), 404, "upload_not_found");
    await rejectsWith(svc.service.presign(b.actor, input.uploadId, 1, createHash("sha256").update("x").digest("base64")), 404, "upload_not_found");
    await rejectsWith(svc.service.complete(b.actor, input.uploadId, [{ partNumber: 1, etag: '"x"', checksumSha256: createHash("sha256").update("x").digest("base64") }]), 404, "upload_not_found");
    await rejectsWith(svc.service.abort(b.actor, input.uploadId), 404, "upload_not_found");
    await rejectsWith(
      svc.service.assertManifestTransfersReady(b.actor, b.batchId, [{ kind: "media", uploadId: input.uploadId, sizeBytes: bytes.length, sha256: input.expectedSha256 }]),
      409,
      "transfer_not_ready",
    );
    // B reservando o mesmo upload_id: a PK é global, a linha de A é invisível, e a reserva de B não cria nada
    await rejectsWith(svc.service.reserve(b.actor, { ...reserveInput(b.batchId, bytes), uploadId: input.uploadId }), 409, "upload_action_conflict");
    // a varredura de abandono da organização B não alcança o envio de A, mesmo muito depois do prazo
    assert.equal(await svc.service.expireStale(b.tenantId, new Date(Date.now() + 30 * 24 * 3600 * 1000)), 0);

    // pelo papel sem bypass: sem contexto, 0 linha; sob B, 0 linha; sob A, 1 linha
    const [semContexto] = await h.role.client.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM legacy_media_uploads`);
    assert.equal(semContexto!.n, 0);
    assert.equal(await withTenantRls(h.role.client, b.tenantId, (tx) => tx.legacyMediaUpload.count()), 0);
    assert.equal(await withTenantRls(h.role.client, a.tenantId, (tx) => tx.legacyMediaUpload.count()), 1);
    // WITH CHECK: sob o contexto de B, gravar linha com o tenant de A é recusado
    await assert.rejects(
      withTenantRls(h.role.client, b.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO legacy_media_uploads (upload_id, tenant_id, client_action_id, import_batch_id, storage_key, expected_size_bytes, expected_sha256, content_type, expires_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'k', 1, $5, 'application/octet-stream', now())`,
          randomUUID(), a.tenantId, randomUUID(), a.batchId, "b".repeat(64),
        ),
      ),
    );
    // nada de A mudou; B não tem linha
    assert.deepEqual(await rawRows(h, a.tenantId), before);
    assert.deepEqual(await rawRows(h, b.tenantId), []);
  });

  test("reserva repetida devolve a mesma sessão e payload divergente dá 409", async () => {
    const h = await harness();
    const a = await seedOrg(h, "idem");
    const svc = serviceFor(h);
    const bytes = Buffer.from("midia-sintetica-idempotente");
    const input = reserveInput(a.batchId, bytes);

    const first = await svc.service.reserve(a.actor, input);
    const second = await svc.service.reserve(a.actor, input);
    assert.equal(second.uploadId, first.uploadId);
    assert.equal(second.storageUploadId, first.storageUploadId, "a mesma sessão multipart");
    assert.equal(svc.s3.calls.filter((name) => name === "CreateMultipartUploadCommand").length, 1, "um multipart só");

    const snapshot = await rawRows(h, a.tenantId);
    assert.equal(snapshot.length, 1);
    for (const divergent of [
      { ...input, expectedSha256: sha256Hex(Buffer.from("outro")) },
      { ...input, expectedSizeBytes: bytes.length + 1 },
      { ...input, contentType: "image/jpeg" },
      { ...input, importBatchId: a.otherBatchId },
      { ...input, clientActionId: randomUUID() },
    ]) {
      await rejectsWith(svc.service.reserve(a.actor, divergent), 409, "upload_action_conflict");
    }
    assert.deepEqual(await rawRows(h, a.tenantId), snapshot, "payload divergente não escreve nada");

    // corrida: duas reservas iguais de um envio novo dão uma linha e uma sessão; o multipart perdedor é abortado
    const raced = reserveInput(a.batchId, bytes);
    const [left, right] = await Promise.all([svc.service.reserve(a.actor, raced), svc.service.reserve(a.actor, raced)]);
    assert.equal(left.storageUploadId, right.storageUploadId);
    assert.equal(left.status, "uploading");
    const rows = (await rawRows(h, a.tenantId)).filter((row) => row.upload_id === raced.uploadId);
    assert.equal(rows.length, 1);
    const creates = svc.s3.calls.filter((name) => name === "CreateMultipartUploadCommand").length - 1;
    const aborts = svc.s3.calls.filter((name) => name === "AbortMultipartUploadCommand").length;
    assert.equal(aborts, creates - 1, "todo multipart perdedor da corrida é abortado");

    // replay depois de pronto: mesma linha, sem nova escrita
    const done = await sendToReady(svc, a.actor, reserveInput(a.batchId, bytes, { uploadId: randomUUID() }), bytes);
    assert.equal(done.status, "ready");
  });

  test("lote não segue com transferência faltando ou divergente", async () => {
    const h = await harness();
    const a = await seedOrg(h, "gate-a");
    const b = await seedOrg(h, "gate-b");
    const svc = serviceFor(h);
    const dump = Buffer.from("dump-sintetico-pronto");
    const media = Buffer.from("midia-sintetica-pronta");
    const dumpInput = reserveInput(a.batchId, dump);
    const mediaInput = reserveInput(a.batchId, media);
    await sendToReady(svc, a.actor, dumpInput, dump);
    await sendToReady(svc, a.actor, mediaInput, media);
    const pending = reserveInput(a.batchId, media);
    await svc.service.reserve(a.actor, pending);
    const otherBatch = reserveInput(a.otherBatchId, media);
    await sendToReady(svc, a.actor, otherBatch, media);
    const foreign = reserveInput(b.batchId, media);
    await sendToReady(svc, b.actor, foreign, media);

    const ok = (input: ReturnType<typeof reserveInput>, bytes: Buffer, kind: "database" | "media" = "media") =>
      ({ kind, uploadId: input.uploadId, sizeBytes: bytes.length, sha256: sha256Hex(bytes) });
    const okDump = ok(dumpInput, dump, "database");
    const okMedia = ok(mediaInput, media);
    const snapshotA = await rawRows(h, a.tenantId);
    const snapshotB = await rawRows(h, b.tenantId);

    assert.deepEqual(await svc.service.assertManifestTransfersReady(a.actor, a.batchId, [okDump, okMedia]), { ready: 2 });
    const cases: Array<[string, Array<ReturnType<typeof ok>>, string]> = [
      ["faltando", [okDump, { ...okMedia, uploadId: randomUUID() }], "transfer_not_ready"],
      ["ainda enviando", [okDump, ok(pending, media)], "transfer_not_ready"],
      ["de outro lote", [okDump, ok(otherBatch, media)], "transfer_not_ready"],
      ["de outra organização", [okDump, ok(foreign, media)], "transfer_not_ready"],
      ["SHA divergente", [okDump, { ...okMedia, sha256: sha256Hex(Buffer.from("trocado")) }], "transfer_mismatch"],
      ["tamanho divergente", [{ ...okDump, sizeBytes: dump.length + 1 }, okMedia], "transfer_mismatch"],
    ];
    for (const [label, transfers, reason] of cases) {
      await rejectsWith(svc.service.assertManifestTransfersReady(a.actor, a.batchId, transfers), 409, reason).catch((error: unknown) => {
        throw new Error(`${label}: ${(error as Error).message}`);
      });
    }
    assert.deepEqual(await rawRows(h, a.tenantId), snapshotA, "o portão não escreve nada");
    assert.deepEqual(await rawRows(h, b.tenantId), snapshotB, "o portão não escreve nada na outra organização");
  });
}
