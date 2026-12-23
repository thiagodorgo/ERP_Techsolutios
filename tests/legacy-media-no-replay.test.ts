import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { LegacyMediaIngestor, type LegacyMediaObjectStore, type LegacyMediaPersistence } from "../src/modules/legacy-import/media/ingest.js";

test("B-LEG-M14-07 N1: arquivar webhook usa somente cofre cifrado e persistência histórica, sem replay", async () => {
  const calls: string[] = [];
  const objects: LegacyMediaObjectStore = {
    async storeVerified() { throw new Error("não é o caminho do webhook"); },
    async storeEncrypted({ plaintext }) {
      calls.push("encrypted-store");
      return {
        storageProvider: "s3",
        storageKey: "tenant/batch/encrypted-object",
        checksumSha256: createHash("sha256").update(plaintext).digest("hex"),
        sizeBytes: plaintext.length,
      };
    },
  };
  const persistence: LegacyMediaPersistence = {
    async storeAttachment(input) {
      calls.push(`attachment:${input.kind}`);
      return { id: "webhook-attachment" };
    },
  };
  const result = await new LegacyMediaIngestor(objects, persistence).archiveWebhookBody({
    tenantId: "11111111-1111-4111-8111-111111111111",
    importBatchId: "22222222-2222-4222-8222-222222222222",
    historicalRecordId: "33333333-3333-4333-8333-333333333333",
    body: "{\"event\":\"synthetic\"}",
    manifestRef: "manifest-webhook-1",
  });
  assert.deepEqual(calls, ["encrypted-store", "attachment:webhook_body"]);
  assert.deepEqual(result, { attachment_id: "webhook-attachment", kind: "webhook_body", availability: "disponivel" });
});
