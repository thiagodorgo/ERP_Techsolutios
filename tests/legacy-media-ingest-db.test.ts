import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createUploadVerificationForTests } from "../src/modules/evidence/upload-gate.js";
import { LegacyMediaIngestError, LegacyMediaIngestor, type LegacyMediaObjectStore, type LegacyMediaPersistence } from "../src/modules/legacy-import/media/ingest.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test("B-LEG-M14-07 I1: base64 vira anexo privado com checksum e resposta só traz referência", async () => {
  const writes: Record<string, unknown>[] = [];
  const objects = fakeObjects();
  const persistence: LegacyMediaPersistence = {
    async storeAttachment(input) {
      writes.push(input);
      return { id: "attachment-safe-id" };
    },
  };
  const ingestor = new LegacyMediaIngestor(objects, persistence, async ({ buffer }) => ({
    checksumSha256: createHash("sha256").update(buffer).digest("hex"),
    sizeBytes: buffer.length,
    mimeType: "image/jpeg",
    integrityVerifiedAt: new Date("2026-12-02T12:00:00.000Z"),
    contentCheckApprovedAt: new Date("2026-12-02T12:00:00.000Z"),
    storageVerification: createUploadVerificationForTests(buffer, "image/jpeg"),
  }));

  const result = await ingestor.ingestBase64({
    tenantId: "11111111-1111-4111-8111-111111111111",
    importBatchId: "22222222-2222-4222-8222-222222222222",
    historicalRecordId: "33333333-3333-4333-8333-333333333333",
    sourceTable: "fotos",
    sourceColumn: "ft_assinatura",
    kind: "signature",
    base64: JPEG.toString("base64"),
    manifestRef: "manifest-item-1",
  });

  assert.deepEqual(result, { attachment_id: "attachment-safe-id", kind: "signature", availability: "disponivel" });
  assert.equal(writes[0]?.checksumSha256, createHash("sha256").update(JPEG).digest("hex"));
  assert.equal(writes[0]?.sizeBytes, 4n);
  assert.equal(JSON.stringify(result).includes(JPEG.toString("base64")), false);
});

test("B-LEG-M14-07 I2: base64 inválido é recusado antes de storage ou banco", async () => {
  let calls = 0;
  const objects = fakeObjects(() => { calls += 1; });
  const persistence: LegacyMediaPersistence = { async storeAttachment() { calls += 1; return { id: "never" }; } };
  const ingestor = new LegacyMediaIngestor(objects, persistence);
  await assert.rejects(
    ingestor.ingestBase64({
      tenantId: "11111111-1111-4111-8111-111111111111",
      importBatchId: "22222222-2222-4222-8222-222222222222",
      historicalRecordId: "33333333-3333-4333-8333-333333333333",
      sourceTable: "fotos",
      sourceColumn: "ft_assinatura",
      kind: "signature",
      base64: "%%%",
      manifestRef: "manifest-item-2",
    }),
    (error: unknown) => error instanceof LegacyMediaIngestError && error.reason === "base64_invalid",
  );
  assert.equal(calls, 0);
});

function fakeObjects(onCall?: () => void): LegacyMediaObjectStore {
  return {
    async storeVerified() { onCall?.(); return { storageProvider: "s3", storageKey: "tenant/batch/object" }; },
    async storeEncrypted({ plaintext }) {
      onCall?.();
      return {
        storageProvider: "s3",
        storageKey: "tenant/batch/encrypted",
        checksumSha256: createHash("sha256").update(plaintext).digest("hex"),
        sizeBytes: plaintext.length,
      };
    },
  };
}
