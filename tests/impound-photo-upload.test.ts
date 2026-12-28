import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  configureAttachmentScannerForTests,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { toInspectionPhotoDto } from "../src/modules/impound/impound.intake.dto.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { HTML_BYTES, JPEG_BYTES, PDF_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect"],
  };
}

async function setup() {
  resetImpoundRuntimeForTests();
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const service = createMemoryImpoundService();
  const currentActor = actor();
  const process = await service.create(currentActor, withVehicleType(currentActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1A23",
    // B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor.
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: randomUUID(),
  }));
  const inspection = await service.saveInspection(currentActor, process.id, {});
  return { service, currentActor, process, inspection };
}

test.afterEach(() => {
  resetAttachmentScannerForTests();
  resetImpoundRuntimeForTests();
});

test("upload verificado: JPEG válido persiste etapa/posição e DTO não expõe storage", async () => {
  const { service, currentActor, process } = await setup();
  const photo = await service.addInspectionPhoto(currentActor, process.id, {
    stage: "ENTRY",
    position: "FRONT",
    file: uploadFile(JPEG_BYTES, "entrada.jpg", "image/jpeg"),
  });

  assert.equal(photo.stage, "ENTRY");
  assert.equal(photo.position, "FRONT");
  const dto = toInspectionPhotoDto(photo, process.id) as Record<string, unknown>;
  assert.equal(dto.downloadPath, `/api/v1/impound-processes/${process.id}/inspection/photos/${photo.id}/download`);
  for (const forbidden of ["fileUrl", "storageKey", "storageProvider", "checksumSha256", "tenantId", "tenant_id"]) {
    assert.equal(forbidden in dto, false, `DTO não pode expor ${forbidden}`);
  }
});

test("upload verificado: HTML renomeado como JPG é rejeitado antes de persistir", async () => {
  const { service, currentActor, process, inspection } = await setup();
  await assert.rejects(
    () => service.addInspectionPhoto(currentActor, process.id, {
      stage: "ENTRY",
      position: "FRONT",
      file: uploadFile(HTML_BYTES, "foto.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 415 && error.reason === "content_unrecognized",
  );
  assert.equal((await getMemoryImpoundRepositoryForTests().listInspectionPhotos(currentActor.tenantId, inspection.id)).length, 0);
});

test("upload verificado: scanner infectado rejeita e não persiste", async () => {
  const { service, currentActor, process, inspection } = await setup();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "infected", reason: "fixture" }));
  await assert.rejects(
    () => service.addInspectionPhoto(currentActor, process.id, {
      stage: "ENTRY",
      position: "FRONT",
      file: uploadFile(JPEG_BYTES, "entrada.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 422 && error.reason === "evidence_rejected",
  );
  assert.equal((await getMemoryImpoundRepositoryForTests().listInspectionPhotos(currentActor.tenantId, inspection.id)).length, 0);
});

test("R669-S2: PDF não substitui imagem obrigatória de entrada nem ativa a custódia", async () => {
  const { service, currentActor, process, inspection } = await setup();
  const repository = getMemoryImpoundRepositoryForTests();
  repository.setProfileRequiredSetsForTests(currentActor.tenantId, process.profileId, ["FRONT"]);
  await service.transition(currentActor, process.id, { to: "RECEPTION" });
  await service.saveInspection(currentActor, process.id, {
    bodywork_state: "Bom", paint_state: "Boa", tires_state: "Bons",
    internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
  });
  await assert.rejects(
    () => service.addInspectionPhoto(currentActor, process.id, {
      entityType: "impound_intake_inspection", entityId: inspection.id,
      stage: "ENTRY", position: "FRONT", file: uploadFile(PDF_BYTES, "documento.pdf", "application/pdf"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 415,
    "documento não é foto da frente do veículo",
  );
  assert.deepEqual((await repository.getIntakeState(currentActor.tenantId, process.id))?.storedSets, []);
  await assert.rejects(() => service.completeInspection(currentActor, process.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 409);
  await assert.rejects(() => service.transition(currentActor, process.id, { to: "ACTIVE_CUSTODY" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 409);
  await service.addInspectionPhoto(currentActor, process.id, {
    entityType: "impound_intake_inspection", entityId: inspection.id,
    stage: "ENTRY", position: "FRONT", file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
  });
  await service.completeInspection(currentActor, process.id);
  await service.confirmReceptionDocuments({ ...currentActor, permissions: [...currentActor.permissions, "impound:transition"] }, process.id, { paper: ["trv"], version: 0 });
  assert.equal((await service.transition(currentActor, process.id, { to: "ACTIVE_CUSTODY" })).status, "ACTIVE_CUSTODY");
});

test("etapa/posição: combinação inválida é recusada e foto de DOCUMENTS não satisfaz conjunto de ENTRY", async () => {
  const { service, currentActor, process } = await setup();
  await assert.rejects(
    () => service.addInspectionPhoto(currentActor, process.id, {
      stage: "DOCUMENTS",
      position: "FRONT",
      file: uploadFile(JPEG_BYTES, "documento.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "invalid_photo_position",
  );

  const repository = getMemoryImpoundRepositoryForTests();
  repository.setProfileRequiredSetsForTests(currentActor.tenantId, process.profileId, ["FRONT"]);
  await service.addInspectionPhoto(currentActor, process.id, {
    stage: "DOCUMENTS",
    position: "PHOTO_01",
    file: uploadFile(JPEG_BYTES, "documento.jpg", "image/jpeg"),
  });

  // Prova direta da separação por etapa: foto de DOCUMENTS NÃO entra em storedSets (só ENTRY conta para os
  // conjuntos obrigatórios). Sem este assert, remover o filtro stage === "ENTRY" no repositório deixava o teste verde.
  const stateAfterDocuments = await repository.getIntakeState(currentActor.tenantId, process.id);
  assert.deepEqual(stateAfterDocuments?.storedSets, []);
  assert.deepEqual(stateAfterDocuments?.profileRequiredSets, ["FRONT"]);

  const view = await service.getInspection(currentActor, process.id);
  assert.equal(view.complete, false);
  assert.deepEqual(view.photos.map((photo) => [photo.stage, photo.position]), [["DOCUMENTS", "PHOTO_01"]]);

  // Caso positivo: uma foto ENTRY na posição exigida ENTRA em storedSets e satisfaz o conjunto.
  await service.addInspectionPhoto(currentActor, process.id, {
    stage: "ENTRY",
    position: "FRONT",
    file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
  });
  const stateAfterEntry = await repository.getIntakeState(currentActor.tenantId, process.id);
  assert.deepEqual(stateAfterEntry?.storedSets, ["FRONT"]);
});

test("DOCUMENTS continua aceitando PDF", async () => {
  const { service, currentActor, process } = await setup();
  const photo = await service.addInspectionPhoto(currentActor, process.id, {
    stage: "DOCUMENTS",
    position: "PHOTO_01",
    file: uploadFile(PDF_BYTES, "documento.pdf", "application/pdf"),
  });

  assert.equal(photo.stage, "DOCUMENTS");
  assert.equal(photo.position, "PHOTO_01");
  const download = await service.getInspectionPhotoDownload(currentActor, process.id, photo.id);
  const bytes = Buffer.isBuffer(download.body) ? download.body : await streamToBuffer(download.body);
  assert.deepEqual(bytes, PDF_BYTES);
});

test("download autenticado respeita organização e devolve os mesmos bytes", async () => {
  const { service, currentActor, process } = await setup();
  const photo = await service.addInspectionPhoto(currentActor, process.id, {
    stage: "ENTRY",
    position: "FRONT",
    file: uploadFile(JPEG_BYTES, "entrada.jpg", "image/jpeg"),
  });
  const ownDownload = await service.getInspectionPhotoDownload(currentActor, process.id, photo.id);
  const downloaded = Buffer.isBuffer(ownDownload.body) ? ownDownload.body : await streamToBuffer(ownDownload.body);
  assert.deepEqual(downloaded, JPEG_BYTES);

  await assert.rejects(
    () => service.getInspectionPhotoDownload(actor(), process.id, photo.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404 && error.reason === "not_found",
  );
});

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
