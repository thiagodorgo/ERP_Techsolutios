// B-GRV-MIGRACAO-MIDIA — porta multipart do envio da virada (CA-04, CA-05). Sem AWS real: o presign oficial roda com
// um S3Client local (assinar é cálculo local, não abre conexão) e o resto com um cliente S3 dublado em memória.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

process.env.LOG_LEVEL = "silent";

import { S3Client, UploadPartCommand } from "@aws-sdk/client-s3";

import { S3LegacyMediaMultipartGateway } from "../src/modules/legacy-import/media/legacy-media-multipart-upload.js";
import { InMemoryLegacyMediaUploadRepository } from "../src/modules/legacy-import/legacy-media-upload.repository.js";
import { LegacyMediaUploadService } from "../src/modules/legacy-import/legacy-media-upload.service.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

const BUCKET = "bucket-sintetico-virada";
const FIXED_NOW = new Date("2026-12-18T12:00:00.000Z");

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
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["legacy_import:media_upload"],
    explicitPermissions: false,
  };
}

function scene() {
  const s3 = new FakeMultipartS3();
  const repository = new InMemoryLegacyMediaUploadRepository(() => FIXED_NOW);
  const gateway = new S3LegacyMediaMultipartGateway({
    bucket: BUCKET,
    prefix: "virada",
    client: s3,
    presign: async (_client, command) => `https://example.invalid/${String(command.input.Key)}?parte=${String(command.input.PartNumber)}`,
    now: () => FIXED_NOW,
  });
  const logs: unknown[] = [];
  const service = new LegacyMediaUploadService(repository, gateway, { now: () => FIXED_NOW, log: (entry) => logs.push(entry) });
  return { s3, repository, gateway, service, logs };
}

test("presign usa UploadPartCommand da sessão com expiresIn 3600", async () => {
  // (a) o comando entregue ao presigner: só aquela parte, daquele envio, naquela chave, com validade de 1 hora.
  const calls: Array<{ command: UploadPartCommand; options: { expiresIn: number } }> = [];
  const gateway = new S3LegacyMediaMultipartGateway({
    bucket: BUCKET,
    prefix: "virada",
    client: new FakeMultipartS3(),
    presign: async (_client, command, options) => {
      calls.push({ command, options });
      return "https://example.invalid/assinada";
    },
    now: () => FIXED_NOW,
  });
  const checksum = createHash("sha256").update("parte-7").digest("base64");
  const signed = await gateway.presignPart({ storageKey: "org/envio", storageUploadId: "mpu-77", partNumber: 7, checksumSha256: checksum });
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.command instanceof UploadPartCommand, "o único comando assinado é UploadPart");
  assert.deepEqual(calls[0]!.command.input, { Bucket: BUCKET, Key: "virada/org/envio", UploadId: "mpu-77", PartNumber: 7, ChecksumSHA256: checksum });
  assert.equal(calls[0]!.options.expiresIn, 3600, "link de parte vale 1 hora (D-DONO-1812-RESPOSTAS-MANHA item 15)");
  assert.equal(signed.expiresAt.toISOString(), new Date(FIXED_NOW.getTime() + 3600 * 1000).toISOString());

  // (b) o presigner OFICIAL (import de raiz) sobre um S3Client local: a URL carrega a validade, a parte e o envio.
  const official = new S3LegacyMediaMultipartGateway({
    bucket: BUCKET,
    prefix: "virada",
    client: new S3Client({ region: "sa-east-1", credentials: { accessKeyId: "TESTKEYID", secretAccessKey: "test-secret-sintetico" } }),
    now: () => FIXED_NOW,
  });
  const real = await official.presignPart({ storageKey: "org/envio", storageUploadId: "mpu-77", partNumber: 7, checksumSha256: checksum });
  const url = new URL(real.url);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "3600");
  assert.equal(url.searchParams.get("partNumber"), "7");
  assert.equal(url.searchParams.get("uploadId"), "mpu-77");
  assert.match(url.pathname, /virada\/org\/envio$/);
});

test("conclusão com hash divergente vira failed e nunca ready", async () => {
  const { s3, service, repository, logs } = scene();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const bytes = Buffer.from("conteudo-sintetico-da-virada");
  const declaredWrong = createHash("sha256").update("outro conteudo").digest("hex");
  const reserved = await service.reserve(who, {
    uploadId: randomUUID(), clientActionId: randomUUID(), importBatchId: randomUUID(),
    expectedSizeBytes: bytes.length, expectedSha256: declaredWrong, contentType: "application/octet-stream",
  });
  assert.equal(reserved.status, "uploading");
  const part = s3.putPart(reserved.storageUploadId!, 1, bytes);
  await assert.rejects(
    service.complete(who, reserved.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]),
    { statusCode: 409, reason: "sha256_mismatch" },
  );
  const failed = await repository.find(tenantId, reserved.uploadId);
  assert.equal(failed?.status, "failed", "hash divergente = failed");
  assert.equal(failed?.completedAt, null);
  assert.equal(s3.count("CompleteMultipartUploadCommand"), 1);
  // replay: estado final, sem segunda conclusão
  await assert.rejects(service.complete(who, reserved.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]), { statusCode: 409, reason: "upload_final" });
  assert.equal(s3.count("CompleteMultipartUploadCommand"), 1);
  assert.equal(s3.objects.size, 1, "o objeto recebido não é apagado (§25 = B)");

  // tamanho divergente com hash certo também vira failed
  const right = await service.reserve(who, {
    uploadId: randomUUID(), clientActionId: randomUUID(), importBatchId: randomUUID(),
    expectedSizeBytes: bytes.length + 1, expectedSha256: createHash("sha256").update(bytes).digest("hex"), contentType: "application/octet-stream",
  });
  const p2 = s3.putPart(right.storageUploadId!, 1, bytes);
  await assert.rejects(service.complete(who, right.uploadId, [{ partNumber: 1, etag: p2.etag, checksumSha256: p2.checksum }]), { statusCode: 409, reason: "size_mismatch" });
  assert.equal((await repository.find(tenantId, right.uploadId))?.status, "failed");

  // controle positivo: hash e tamanho certos → ready; replay devolve o mesmo, sem 2ª conclusão nem 2ª leitura
  const good = await service.reserve(who, {
    uploadId: randomUUID(), clientActionId: randomUUID(), importBatchId: randomUUID(),
    expectedSizeBytes: bytes.length, expectedSha256: createHash("sha256").update(bytes).digest("hex"), contentType: "application/octet-stream",
  });
  const p3 = s3.putPart(good.storageUploadId!, 1, bytes);
  const ready = await service.complete(who, good.uploadId, [{ partNumber: 1, etag: p3.etag, checksumSha256: p3.checksum }]);
  assert.equal(ready.status, "ready");
  assert.ok(ready.completedAt);
  const completes = s3.count("CompleteMultipartUploadCommand");
  const reads = s3.count("GetObjectCommand");
  const replay = await service.complete(who, good.uploadId, [{ partNumber: 1, etag: p3.etag, checksumSha256: p3.checksum }]);
  assert.deepEqual(replay, ready);
  assert.equal(s3.count("CompleteMultipartUploadCommand"), completes);
  assert.equal(s3.count("GetObjectCommand"), reads);
  // o log só traz a allowlist
  for (const entry of logs) {
    assert.deepEqual(Object.keys(entry as object).filter((key) => !["action", "status", "part_count", "size_bytes", "reason", "upload_id"].includes(key)), []);
  }
});

test("falha da AWS na conclusão volta a uploading, nunca ready, e não vaza a mensagem do SDK", async () => {
  const { s3, service, repository } = scene();
  const tenantId = randomUUID();
  const who = actor(tenantId);
  const bytes = Buffer.from("parte-unica");
  const row = await service.reserve(who, {
    uploadId: randomUUID(), clientActionId: randomUUID(), importBatchId: randomUUID(),
    expectedSizeBytes: bytes.length, expectedSha256: createHash("sha256").update(bytes).digest("hex"), contentType: "application/octet-stream",
  });
  const part = s3.putPart(row.storageUploadId!, 1, bytes);
  s3.failNext = "CompleteMultipartUploadCommand";
  await assert.rejects(service.complete(who, row.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]), (error: any) => {
    assert.equal(error.reason, "storage_unavailable");
    assert.doesNotMatch(String(error.message), /SINTETICO|falha sintética/);
    return true;
  });
  assert.equal((await repository.find(tenantId, row.uploadId))?.status, "uploading", "retomável");
  const ready = await service.complete(who, row.uploadId, [{ partNumber: 1, etag: part.etag, checksumSha256: part.checksum }]);
  assert.equal(ready.status, "ready");
});
