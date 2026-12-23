import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FakeLegacyArchiveRepository, historicalAttachment, historicalRecord, memoryApprovalService, TENANT_A, USER_ADMIN } from "./legacy-archive-test-support.js";

const BYTES = Buffer.from("%PDF-1.7\nsynthetic");

test("B-LEG-M14-07 S1: download exige hash, tamanho e caminho tenant-scoped verificados", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const record = historicalRecord({ tenant_id: TENANT_A, source_table: "fotos", payload_schema_version: "fotos@1", payload: {} });
  const attachment = historicalAttachment({
    tenant_id: TENANT_A,
    historical_record_id: record.id,
    status: "stored",
    storage_provider: "s3",
    storage_key: `${TENANT_A}/legacy/file.pdf`,
    checksum_sha256: createHash("sha256").update(BYTES).digest("hex"),
    size_bytes: BigInt(BYTES.length),
    integrity_verified_at: new Date("2026-12-02T12:00:00.000Z"),
    content_check_approved_at: new Date("2026-12-02T12:00:00.000Z"),
  });
  repository.records = [record];
  repository.attachments = [attachment];
  const actor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: ["tenant_admin"], permissions: [] } as const;
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService(), async () => ({ body: BYTES, sizeBytes: BYTES.length }));
  const file = await service.downloadAttachment(actor, record.id, attachment.id, { screen: "media", sourceTable: "fotos" });
  assert.deepEqual(file.body, BYTES);

  repository.attachments[0] = historicalAttachment({ ...attachment, checksum_sha256: "0".repeat(64) });
  await assert.rejects(
    service.downloadAttachment(actor, record.id, attachment.id, { screen: "media", sourceTable: "fotos" }),
    (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 404,
  );
});

test("B-LEG-M14-07 S2: chave de outra organização recusa antes de ler um byte", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const record = historicalRecord({ tenant_id: TENANT_A, source_table: "fotos", payload_schema_version: "fotos@1", payload: {} });
  const attachment = historicalAttachment({
    tenant_id: TENANT_A,
    historical_record_id: record.id,
    status: "stored",
    storage_provider: "s3",
    storage_key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/legacy/file.pdf",
    checksum_sha256: createHash("sha256").update(BYTES).digest("hex"),
    size_bytes: BigInt(BYTES.length),
    integrity_verified_at: new Date(),
    content_check_approved_at: new Date(),
  });
  repository.records = [record];
  repository.attachments = [attachment];
  let reads = 0;
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService(), async () => { reads += 1; return { body: BYTES }; });
  const actor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: ["tenant_admin"], permissions: [] } as const;
  await assert.rejects(service.downloadAttachment(actor, record.id, attachment.id, { screen: "media", sourceTable: "fotos" }));
  assert.equal(reads, 0);
});
