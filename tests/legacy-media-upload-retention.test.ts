// B-GRV-MIGRACAO-MIDIA — retenção da área de chegada (CA-09; §25 = B, decisoes-dono.md:726; item 16 do dono, 18/12).
// Nenhum caminho do módulo apaga objeto ou linha: abort e expiração só descartam PARTES de envio não concluído.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

process.env.LOG_LEVEL = "silent";

import { S3LegacyMediaMultipartGateway } from "../src/modules/legacy-import/media/legacy-media-multipart-upload.js";
import { InMemoryLegacyMediaUploadRepository } from "../src/modules/legacy-import/legacy-media-upload.repository.js";
import { LegacyMediaUploadService } from "../src/modules/legacy-import/legacy-media-upload.service.js";
import { LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS } from "../src/modules/legacy-import/legacy-media-upload.types.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { Readable } from "node:stream";

const MODULE_FILES = [
  "src/modules/legacy-import/legacy-media-upload.types.ts",
  "src/modules/legacy-import/legacy-media-upload.validators.ts",
  "src/modules/legacy-import/legacy-media-upload.repository.ts",
  "src/modules/legacy-import/legacy-media-upload.service.ts",
  "src/modules/legacy-import/legacy-media-upload.controller.ts",
  "src/modules/legacy-import/legacy-media-upload.routes.ts",
  "src/modules/legacy-import/media/legacy-media-multipart-upload.ts",
];

// Cliente S3 dublado em memória (mesmo dublê de tests/legacy-media-multipart-upload.test.ts).
class FakeMultipartS3 {
  readonly commands: Array<{ name: string; input: Record<string, any> }> = [];
  private readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  readonly objects = new Map<string, Buffer>();
  private counter = 0;
  failNext: string | null = null;

  putPart(uploadId: string, partNumber: number, bytes: Buffer): { etag: string; checksum: string } {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new Error("upload desconhecido");
    upload.parts.set(partNumber, bytes);
    return { etag: `"${createHash("md5").update(bytes).digest("hex")}"`, checksum: createHash("sha256").update(bytes).digest("base64") };
  }

  async send(command: { constructor: { name: string }; input: Record<string, any> }): Promise<unknown> {
    const name = command.constructor.name;
    this.commands.push({ name, input: command.input });
    if (this.failNext === name) {
      this.failNext = null;
      throw Object.assign(new Error(`falha sintética ${name} com segredo sk-SINTETICO`), { name: "InternalError", $metadata: { httpStatusCode: 500 } });
    }
    const input = command.input;
    switch (name) {
      case "CreateMultipartUploadCommand": {
        const id = `mpu-${++this.counter}-${randomUUID()}`;
        this.uploads.set(id, { key: input.Key, parts: new Map() });
        return { UploadId: id };
      }
      case "ListPartsCommand": {
        const upload = this.uploads.get(input.UploadId);
        if (!upload) throw Object.assign(new Error("NoSuchUpload"), { name: "NoSuchUpload", $metadata: { httpStatusCode: 404 } });
        return {
          Parts: [...upload.parts.entries()].map(([partNumber, bytes]) => ({
            PartNumber: partNumber,
            ETag: `"${createHash("md5").update(bytes).digest("hex")}"`,
            ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"),
            Size: bytes.length,
          })),
          IsTruncated: false,
        };
      }
      case "CompleteMultipartUploadCommand": {
        const upload = this.uploads.get(input.UploadId);
        if (!upload) throw Object.assign(new Error("NoSuchUpload"), { name: "NoSuchUpload", $metadata: { httpStatusCode: 404 } });
        const parts = input.MultipartUpload.Parts as Array<{ PartNumber: number }>;
        this.objects.set(upload.key, Buffer.concat(parts.map((part) => upload.parts.get(part.PartNumber) ?? Buffer.alloc(0))));
        this.uploads.delete(input.UploadId);
        return {};
      }
      case "GetObjectCommand": {
        const bytes = this.objects.get(input.Key);
        if (!bytes) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        return { Body: Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]) };
      }
      case "AbortMultipartUploadCommand": {
        if (!this.uploads.delete(input.UploadId)) {
          throw Object.assign(new Error("NoSuchUpload"), { name: "NoSuchUpload", $metadata: { httpStatusCode: 404 } });
        }
        return {};
      }
      default:
        throw new Error(`comando inesperado ${name}`);
    }
  }

  count(name: string): number {
    return this.commands.filter((command) => command.name === name).length;
  }
}

function actor(tenantId: string): AuthenticatedActor {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["legacy_import:media_upload"], explicitPermissions: false };
}

function scene(start = new Date("2026-12-18T12:00:00.000Z")) {
  let now = start;
  const clock = () => now;
  const s3 = new FakeMultipartS3();
  const repository = new InMemoryLegacyMediaUploadRepository(clock);
  const gateway = new S3LegacyMediaMultipartGateway({ bucket: "bucket-sintetico", prefix: "", client: s3, presign: async () => "https://example.invalid/p", now: clock });
  const service = new LegacyMediaUploadService(repository, gateway, { now: clock, log: () => undefined });
  return { s3, repository, service, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

async function reserve(service: LegacyMediaUploadService, who: AuthenticatedActor, bytes: Buffer) {
  return service.reserve(who, {
    uploadId: randomUUID(), clientActionId: randomUUID(), importBatchId: randomUUID(),
    expectedSizeBytes: bytes.length, expectedSha256: createHash("sha256").update(bytes).digest("hex"), contentType: "application/octet-stream",
  });
}

test("abort e expiração nunca apagam objeto nem linha", async () => {
  const { s3, repository, service, advance } = scene();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const bytes = Buffer.from("objeto-sintetico");

  // (1) abort de sessão não final: AbortMultipartUpload e linha `aborted` (que fica).
  const open = await reserve(service, who, bytes);
  const aborted = await service.abort(who, open.uploadId);
  assert.equal(aborted.status, "aborted");
  assert.equal(s3.count("AbortMultipartUploadCommand"), 1);

  // (2) abort de `ready`: 409 upload_final e ZERO chamada à AWS; o objeto concluído segue lá.
  const done = await reserve(service, who, bytes);
  const part = s3.putPart(done.storageUploadId!, 1, bytes);
  await service.complete(who, done.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]);
  const callsBefore = s3.commands.length;
  await assert.rejects(service.abort(who, done.uploadId), { statusCode: 409, reason: "upload_final" });
  assert.equal(s3.commands.length, callsBefore, "abort de ready não chama a AWS");
  assert.equal((await repository.find(tenantId, done.uploadId))?.status, "ready");
  assert.equal(s3.objects.size, 1);

  // (3) envio parado além de 7 dias: varredura vira `expired`, aborta as partes, a linha fica.
  const stale = await reserve(service, who, bytes);
  s3.putPart(stale.storageUploadId!, 1, bytes);
  advance(LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS - 1);
  assert.equal(await service.expireStale(tenantId), 0, "antes do prazo nada expira");
  advance(1);
  assert.equal(await service.expireStale(tenantId), 1);
  assert.equal((await repository.find(tenantId, stale.uploadId))?.status, "expired");
  assert.equal(s3.count("AbortMultipartUploadCommand"), 2);
  // o envio concluído NÃO expira e o objeto continua
  assert.equal((await repository.find(tenantId, done.uploadId))?.status, "ready");
  assert.equal(s3.objects.size, 1);

  // (4) abandono no acesso: envio vencido não emite link novo
  const lazy = await reserve(service, who, bytes);
  advance(LEGACY_MEDIA_UPLOAD_ABANDON_AFTER_MS);
  await assert.rejects(
    service.presign(who, lazy.uploadId, 1, createHash("sha256").update("x").digest("base64")),
    { statusCode: 409, reason: "upload_expired" },
  );
  assert.equal((await repository.find(tenantId, lazy.uploadId))?.status, "expired");

  // nenhuma linha removida; nenhum DeleteObject chamado
  assert.equal(repository.countForTests(), 4);
  assert.equal(s3.count("DeleteObjectCommand"), 0);
  assert.equal(s3.count("DeleteObjectsCommand"), 0);
});

test("o módulo de envio não tem caminho de apagar objeto nem linha", () => {
  for (const file of MODULE_FILES) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /DeleteObject/, `${file}: DeleteObject`);
    assert.doesNotMatch(source, /\.delete(Many)?\(\s*\{/, `${file}: delete de linha`);
    assert.doesNotMatch(source, /LegacyRetentionService|retention\.service/, `${file}: serviço de retenção que apaga temporário`);
  }
});
