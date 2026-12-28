import assert from "node:assert/strict";
import test from "node:test";

import { env } from "../src/config/env.js";
import { AttachmentError } from "../src/modules/attachments/attachment.types.js";
import { verifyAuthorityMobileRemovalPhoto } from "../src/modules/authority/authority-mobile-removal-photo.js";
import {
  resetEvidenceScannerForTests,
  setEvidenceScannerForTests,
} from "../src/modules/evidence/evidence-scanner.factory.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { assertUploadVerification } from "../src/modules/evidence/upload-gate.js";
import { JPEG_BYTES, PDF_BYTES, PNG_BYTES } from "./helpers/upload-fixtures.js";

const scope = {
  tenantId: "tenant-1",
  removalRequestId: "request-1",
  photoClientActionId: "photo-1",
};
const storageMimeTypes = env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES;

test.beforeEach(() => {
  env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = "image/jpeg,image/png,application/pdf";
  setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
});

test.afterEach(() => {
  env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = storageMimeTypes;
  resetEvidenceScannerForTests();
});

for (const [mimeType, buffer] of [["image/jpeg", JPEG_BYTES], ["image/png", PNG_BYTES]] as const) {
  test(`CA-14: aceita ${mimeType} confirmado pelos bytes e devolve marca do gate`, async () => {
    const verification = await verifyAuthorityMobileRemovalPhoto({ scope, file: { buffer, mimeType } });
    const facts = assertUploadVerification(verification, buffer);
    assert.equal(facts.mimeType, mimeType);
    assert.equal(facts.sizeBytes, buffer.length);
  });
}

test("CA-14: recusa PNG declarado como JPEG", async () => {
  await assert.rejects(
    () => verifyAuthorityMobileRemovalPhoto({ scope, file: { buffer: PNG_BYTES, mimeType: "image/jpeg" } }),
    { name: "AttachmentError", statusCode: 415, reason: "content_type_mismatch" },
  );
});

test("CA-14: recusa PDF válido mesmo quando o armazenamento o permite", async () => {
  await assert.rejects(
    () => verifyAuthorityMobileRemovalPhoto({ scope, file: { buffer: PDF_BYTES, mimeType: "application/pdf" } }),
    { name: "AttachmentError", statusCode: 415, reason: "unsupported_media_type" },
  );
});

test("CA-14: respeita a restrição de tipos do armazenamento", async () => {
  env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = "image/jpeg,application/pdf";
  await assert.rejects(
    () => verifyAuthorityMobileRemovalPhoto({ scope, file: { buffer: PNG_BYTES, mimeType: "image/png" } }),
    { name: "AttachmentError", statusCode: 415, reason: "unsupported_media_type" },
  );
});

test("CA-14: mapeia scanner indisponível para o erro de anexo", async () => {
  setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "failed" }));
  await assert.rejects(
    () => verifyAuthorityMobileRemovalPhoto({ scope, file: { buffer: JPEG_BYTES, mimeType: "image/jpeg" } }),
    (error: unknown) => error instanceof AttachmentError && error.statusCode === 503 && error.reason === "scan_unavailable",
  );
});

test("C-42: a rota HTTP de fotos exige sessão antes de interpretar o multipart", async () => {
  const { buildMobileHarness } = await import("./b-app-autoridade-a-harness.js");
  const { closeServer, getBaseUrl } = await import("./helpers/auth-identity-fixture.js");
  const { composeRuntimeApps } = await import("../src/runtime-apps.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { portalApp } = composeRuntimeApps(
    new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())),
    buildMobileHarness().deps,
  );
  const server = portalApp.listen(0);
  try {
    const url = await getBaseUrl(server);
    const response = await fetch(
      `${url}/portal/v1/authority-mobile/removals/9c303d55-fdd0-47a3-a94f-f98873e40548/photos`,
      { method: "POST", headers: { "content-type": "multipart/form-data" }, body: "corpo sem boundary" },
    );
    assert.deepEqual([response.status, await response.json()], [401, { error: { code: "SESSION_INVALID" } }]);
  } finally {
    await closeServer(server);
  }
});
