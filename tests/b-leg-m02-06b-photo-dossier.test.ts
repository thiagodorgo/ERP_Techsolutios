import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  configureAttachmentScannerForTests,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { toInspectionViewDto } from "../src/modules/impound/impound.intake.dto.js";
import { IMPOUND_PERMISSIONS } from "../src/modules/impound/impound.routes.js";
import {
  createMemoryImpoundService,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

test.afterEach(() => {
  resetAttachmentScannerForTests();
  resetImpoundRuntimeForTests();
});

test("B-LEG-M02-06b: contrato entrega quatro etapas, posições nomeadas e orientação em PT-BR", async () => {
  const { service, currentActor, process } = await setup();
  const dto = toInspectionViewDto(await service.getInspection(currentActor, process.id));

  assert.deepEqual(dto.stages.map((stage) => stage.code), ["ENTRY", "EXIT", "DOCUMENTS", "REPAIRS"]);
  assert.equal(dto.stages.find((stage) => stage.code === "ENTRY")?.label, "Entrada");
  assert.equal(dto.positions.find((position) => position.code === "FRONT")?.label, "Frente do veículo");
  assert.match(dto.positions.find((position) => position.code === "FRONT")?.howTo ?? "", /veículo/i);
  assert.equal(dto.positions.find((position) => position.code === "RELEASE_DOCUMENT")?.recommended, true);
});

test("B-LEG-M02-06b: imagem repetida em posições diferentes é sinalizada sem expor hash", async () => {
  const { service, currentActor, process } = await setup();
  for (const position of ["FRONT", "REAR"] as const) {
    await service.addInspectionPhoto(currentActor, process.id, {
      stage: "ENTRY",
      position,
      file: uploadFile(JPEG_BYTES, `${position}.jpg`, "image/jpeg"),
    });
  }

  const dto = toInspectionViewDto(await service.getInspection(currentActor, process.id));
  assert.equal(dto.photos.length, 2);
  assert.ok(dto.photos.every((photo) => photo.duplicate === true));
  for (const photo of dto.photos) {
    assert.equal("checksum" in photo, false);
    assert.equal("checksumSha256" in photo, false);
    assert.equal("storageKey" in photo, false);
  }
});

test("B-LEG-M02-06b: serviço exige impound:inspect mesmo quando o ator tem a chave da tela", async () => {
  const { service, currentActor, process } = await setup();
  const fieldAgent: ImpoundActorContext = {
    ...currentActor,
    permissions: ["impound:read", "screen:patios:processo:fotos"],
  };
  await assert.rejects(
    () => service.addInspectionPhoto(fieldAgent, process.id, {
      stage: "ENTRY",
      position: "FRONT",
      file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 403 && error.reason === "forbidden",
  );
});

test("B-LEG-M02-06b: rotas usam as chaves canônicas de escrita e invalidação", () => {
  assert.equal(IMPOUND_PERMISSIONS.photosScreen, "screen:patios:processo:fotos");
  assert.equal(IMPOUND_PERMISSIONS.invalidatePhoto, "screen:patios:processo:fotos:invalidar");
});

async function setup() {
  resetImpoundRuntimeForTests();
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const service = createMemoryImpoundService();
  const currentActor: ImpoundActorContext = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect"],
  };
  const process = await service.create(currentActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1A23",
  });
  await service.saveInspection(currentActor, process.id, {});
  return { service, currentActor, process };
}
