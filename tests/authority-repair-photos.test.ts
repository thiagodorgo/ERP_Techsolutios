import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { configureAttachmentScannerForTests, resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import { AuthorityRepairPhotoService } from "../src/modules/authority/authority-repair-photo.service.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { InMemoryPresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { JPEG_BYTES, PDF_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

const sessionSecret = "authority-repair-photo-session-secret-32-bytes";
const logSecret = "authority-repair-photo-log-secret-32-bytes";

async function setup() {
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const otherCredentialId = randomUUID();
  const impoundRepository = new InMemoryImpoundRepository();
  const presentationRepository = new InMemoryPresentationRepository(impoundRepository);
  const impound = new ImpoundService(impoundRepository, undefined, undefined, undefined, presentationRepository);
  const presentations = new PresentationService(presentationRepository);
  const now = new Date();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, serviceOrderId: randomUUID(), vehiclePlate: "TST1A23", vehicleUnidentified: false,
    profileId: randomUUID(), status: "RELEASED_FOR_REPAIR", originAuthority: "Autoridade de teste",
    custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  impoundRepository.seedProcessForTests(process);
  await impound.saveInspection({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:inspect"] }, process.id, {});
  const releaseId = randomUUID();
  presentationRepository.registerForRepairReleaseForTests({
    id: releaseId, tenantId, processId: process.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
    repairDeadline: new Date("2026-12-10T12:00:00.000Z"),
  });
  const presentation = await presentations.create(
    { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] },
    process.id,
  );
  const service = new AuthorityRepairPhotoService({
    tenantId,
    credentials: { findById: async (candidateTenantId, candidateCredentialId) => candidateTenantId === tenantId && [credentialId, otherCredentialId].includes(candidateCredentialId) ? { status: "ACTIVE" } : undefined },
    approvals: { findLinkedRelease: async (candidateTenantId, candidateCredentialId, candidateProcessId) => candidateTenantId === tenantId && candidateCredentialId === credentialId && candidateProcessId === process.id ? { releaseId, alreadyApproved: true } : undefined },
    presentations: presentationRepository,
    impound,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret,
    sessionSecret,
    minLatencyMs: 0,
  });
  return {
    service, process, presentation,
    session: await signAuthoritySession({ credentialId }, { secret: sessionSecret }),
    otherSession: await signAuthoritySession({ credentialId: otherCredentialId }, { secret: sessionSecret }),
  };
}

test.afterEach(resetAttachmentScannerForTests);

test("autoridade só envia e lista fotos na reapresentação que originou", async () => {
  const { service, process, presentation, session, otherSession } = await setup();
  const upload = { position: "PHOTO_03", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };
  assert.equal((await service.upload({ authorization: `Bearer ${otherSession}`, processId: process.id, presentationId: presentation.id, upload, ip: "127.0.0.1" })).kind, "not_found");
  assert.equal((await service.upload({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, upload, ip: "127.0.0.1" })).kind, "created");

  const listed = await service.list({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, ip: "127.0.0.1" });
  assert.equal(listed.kind, "ok");
  if (listed.kind !== "ok") return;
  assert.equal(listed.photos.length, 1);
  assert.match(listed.photos[0].opaqueRef, /^[a-f0-9]{64}$/);
  assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(JSON.stringify(listed)), false);

  const downloaded = await service.download({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id,
    opaqueRef: listed.photos[0].opaqueRef, ip: "127.0.0.1",
  });
  assert.equal(downloaded.kind, "download");
  if (downloaded.kind === "download") {
    const bytes = Buffer.isBuffer(downloaded.file.body) ? downloaded.file.body : await streamToBuffer(downloaded.file.body);
    assert.deepEqual(bytes, JPEG_BYTES);
  }
  assert.equal((await service.download({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id,
    opaqueRef: "0".repeat(64), ip: "127.0.0.1",
  })).kind, "not_found");
});

test("autoridade recusa PDF de reparo sem criar referência pública", async () => {
  const { service, process, presentation, session } = await setup();
  const context = {
    authorization: `Bearer ${session}`,
    processId: process.id,
    presentationId: presentation.id,
    ip: "127.0.0.1",
  };

  await assert.rejects(
    () => service.upload({
      ...context,
      upload: { position: "PHOTO_04", file: uploadFile(PDF_BYTES, "reparo.pdf", "application/pdf") },
    }),
    (error: unknown) => error instanceof ImpoundError
      && error.statusCode === 415
      && error.reason === "unsupported_media_type",
  );

  const listed = await service.list(context);
  assert.equal(listed.kind, "ok");
  if (listed.kind === "ok") assert.deepEqual(listed.photos, []);
});

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
