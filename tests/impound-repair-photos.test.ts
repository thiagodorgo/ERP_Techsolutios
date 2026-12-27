import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { presentationAct } from "./helpers/presentation-proof.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { configureAttachmentScannerForTests, resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { InMemoryPresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, PDF_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:inspect"] };
}

async function setup() {
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const impoundRepository = new InMemoryImpoundRepository();
  const presentationRepository = new InMemoryPresentationRepository(impoundRepository);
  const impound = new ImpoundService(impoundRepository, undefined, undefined, undefined, presentationRepository);
  const presentations = new PresentationService(presentationRepository, undefined, impoundRepository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const currentActor = actor();
  const now = new Date();
  const row: ImpoundProcess = {
    id: randomUUID(), tenantId: currentActor.tenantId, vehiclePlate: "TST1A23", vehicleUnidentified: false,
    profileId: randomUUID(), status: "RELEASED_FOR_REPAIR", originAuthority: "Autoridade de teste",
    custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  impoundRepository.seedProcessForTests(row);
  await impound.saveInspection(currentActor, row.id, {});
  presentationRepository.registerForRepairReleaseForTests({
    id: randomUUID(), tenantId: row.tenantId, processId: row.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
    repairDeadline: new Date("2026-12-10T12:00:00.000Z"),
  });
  const presentation = await presentations.create(currentActor, row.id);
  return { impound, presentations, currentActor, row, presentation };
}

test.afterEach(resetAttachmentScannerForTests);

test("foto de reparo exige obrigação aberta e fica vinculada à reapresentação", async () => {
  const { impound, currentActor, row, presentation } = await setup();

  await assert.rejects(
    () => impound.addInspectionPhoto(currentActor, row.id, {
      stage: "REPAIRS", position: "PHOTO_01", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "repair_presentation_required",
  );

  const photo = await impound.addInspectionPhoto(currentActor, row.id, {
    stage: "REPAIRS", position: "PHOTO_01", presentationId: presentation.id,
    file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg"),
  });
  assert.equal(photo.presentationId, presentation.id);
  assert.deepEqual(await impound.listRepairPhotos(currentActor, row.id, presentation.id), [photo]);
});

test("foto de reparo recusa obrigação encerrada e associação de outra organização", async () => {
  const { impound, presentations, currentActor, row, presentation } = await setup();
  await presentations.complete(currentActor, row.id, presentation.id, await presentationAct(currentActor.tenantId, presentation.id));

  await assert.rejects(
    () => impound.addInspectionPhoto(currentActor, row.id, {
      stage: "REPAIRS", position: "PHOTO_02", presentationId: presentation.id,
      file: uploadFile(JPEG_BYTES, "depois.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.reason === "repair_presentation_closed",
  );

  const outsider = actor();
  await assert.rejects(
    () => impound.listRepairPhotos(outsider, row.id, presentation.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
  );
});

test("REPAIRS recusa PDF sem persistir foto", async () => {
  const { impound, currentActor, row, presentation } = await setup();
  assert.deepEqual(await impound.listRepairPhotos(currentActor, row.id, presentation.id), []);

  await assert.rejects(
    () => impound.addInspectionPhoto(currentActor, row.id, {
      stage: "REPAIRS",
      position: "PHOTO_01",
      presentationId: presentation.id,
      file: uploadFile(PDF_BYTES, "reparo.pdf", "application/pdf"),
    }),
    (error: unknown) => error instanceof ImpoundError
      && error.statusCode === 415
      && error.reason === "unsupported_media_type",
  );

  assert.deepEqual(await impound.listRepairPhotos(currentActor, row.id, presentation.id), []);
});
