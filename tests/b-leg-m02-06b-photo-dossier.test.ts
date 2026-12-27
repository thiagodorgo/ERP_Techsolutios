import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  configureAttachmentScannerForTests,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { toInspectionViewDto } from "../src/modules/impound/impound.intake.dto.js";
import { IMPOUND_PERMISSIONS } from "../src/modules/impound/impound.routes.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  createMemoryPresentationService,
  getMemoryPresentationRepositoryForTests,
  resetPresentationRuntimeForTests,
} from "../src/modules/impound/impound.presentation.service.js";
import type { ImpoundActorContext, ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M12-12 (#710, na main) — o servidor passou a exigir o mínimo da entrada manual (RN-PP-016); dados fictícios.
function manualEntryMinimum() {
  return {
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: randomUUID(),
  };
}

test.afterEach(() => {
  resetAttachmentScannerForTests();
  resetImpoundRuntimeForTests();
  resetPresentationRuntimeForTests();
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

test("B-LEG-M02-06b: agente de campo envia DOCUMENTS sem receber a permissão geral de vistoria", async () => {
  const { service, currentActor, process } = await setup();
  const fieldAgent: ImpoundActorContext = {
    ...currentActor,
    roles: ["field_technician"],
    permissions: ROLE_PERMISSIONS.field_technician,
  };

  const photo = await service.addInspectionPhoto(fieldAgent, process.id, {
    stage: "DOCUMENTS",
    position: "PHOTO_01",
    file: uploadFile(JPEG_BYTES, "documento.jpg", "image/jpeg"),
  });

  assert.equal(photo.stage, "DOCUMENTS");
  assert.equal(photo.position, "PHOTO_01");
  assert.equal(fieldAgent.permissions.includes("impound:inspect"), false);
  assert.equal(fieldAgent.permissions.includes("impound:photos_upload_repairs"), false);
});

test("B-LEG-M02-06b: operação envia REPAIRS sem receber a permissão geral de vistoria", async () => {
  const { service, currentActor, process } = await setup();
  const presentation = await openRepairObligation(currentActor, process);
  const operator: ImpoundActorContext = {
    ...currentActor,
    roles: ["operator"],
    permissions: ROLE_PERMISSIONS.operator,
  };

  const photo = await service.addInspectionPhoto(operator, process.id, {
    stage: "REPAIRS",
    position: "PHOTO_01",
    presentationId: presentation.id,
    file: uploadFile(JPEG_BYTES, "reparo-frente.jpg", "image/jpeg"),
  });

  assert.equal(photo.stage, "REPAIRS");
  assert.equal(photo.position, "PHOTO_01");
  assert.equal(photo.presentationId, presentation.id);
  assert.equal(operator.permissions.includes("impound:inspect"), false);
  assert.equal(operator.permissions.includes("impound:photos_upload_documents"), false);
});

test("B-LEG-M02-06b: REPAIRS sem presentationId é recusado mesmo com a permissão de Reparos", async () => {
  const { service, currentActor, process } = await setup();
  await openRepairObligation(currentActor, process);
  const operator: ImpoundActorContext = {
    ...currentActor,
    roles: ["operator"],
    permissions: ROLE_PERMISSIONS.operator,
  };

  await assert.rejects(
    () => service.addInspectionPhoto(operator, process.id, {
      stage: "REPAIRS",
      position: "PHOTO_01",
      file: uploadFile(JPEG_BYTES, "reparo-sem-obrigacao.jpg", "image/jpeg"),
    }),
    (error: unknown) => error instanceof ImpoundError
      && error.statusCode === 400
      && error.code === "IMPOUND_REPAIR_PRESENTATION_REQUIRED"
      && error.reason === "repair_presentation_required",
  );
  assert.equal((await service.getInspection(currentActor, process.id)).photos.length, 0);
});

test("B-LEG-M02-06b: filtro sem foto obrigatória atua antes da paginação e preserva o total", async () => {
  const { service, currentActor, process: missing } = await setup();
  const complete = await service.create(currentActor, withVehicleType(currentActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST9Z99",
    ...manualEntryMinimum(),
  }));
  await service.saveInspection(currentActor, complete.id, {});
  const requiredSets = (await service.getInspection(currentActor, complete.id)).requiredSets;
  for (const position of requiredSets) {
    await service.addInspectionPhoto(currentActor, complete.id, {
      stage: "ENTRY",
      position,
      file: uploadFile(JPEG_BYTES, `${position}.jpg`, "image/jpeg"),
    });
  }

  const result = await service.list(currentActor, {
    missing_required_entry_photos: true,
    limit: 1,
    offset: 0,
  });

  assert.equal(result.total, 1);
  assert.deepEqual(result.items.map((item) => item.id), [missing.id]);
});

test("B-LEG-M02-06b: filtro conta somente foto ENTRY armazenada e mantém isolamento por organização", async () => {
  const { service, currentActor, process: wrongStage } = await setup();
  await service.addInspectionPhoto(currentActor, wrongStage.id, {
    stage: "EXIT",
    position: "PHOTO_01",
    file: uploadFile(JPEG_BYTES, "saida.jpg", "image/jpeg"),
  });

  const invalidated = await service.create(currentActor, withVehicleType(currentActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST8Y88",
    ...manualEntryMinimum(),
  }));
  await service.saveInspection(currentActor, invalidated.id, {});
  const requiredSets = (await service.getInspection(currentActor, invalidated.id)).requiredSets;
  let invalidatedPhotoId = "";
  for (const position of requiredSets) {
    const photo = await service.addInspectionPhoto(currentActor, invalidated.id, {
      stage: "ENTRY",
      position,
      file: uploadFile(JPEG_BYTES, `${position}.jpg`, "image/jpeg"),
    });
    if (position === "FRONT") invalidatedPhotoId = photo.id;
  }
  await service.invalidateInspectionPhoto(currentActor, invalidated.id, invalidatedPhotoId, { reason: "Imagem sem legibilidade" });

  const otherActor: ImpoundActorContext = { ...currentActor, tenantId: randomUUID(), userId: randomUUID() };
  const otherTenant = await service.create(otherActor, withVehicleType(otherActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST7X77",
    ...manualEntryMinimum(),
  }));
  await service.saveInspection(otherActor, otherTenant.id, {});

  const result = await service.list(currentActor, { missing_required_entry_photos: true, limit: 100, offset: 0 });
  assert.equal(result.total, 2);
  assert.deepEqual(new Set(result.items.map((item) => item.id)), new Set([wrongStage.id, invalidated.id]));
  assert.equal(result.items.some((item) => item.id === otherTenant.id), false);
});

test("B-LEG-M02-06b: rotas usam as chaves canônicas de escrita e invalidação", () => {
  assert.equal(IMPOUND_PERMISSIONS.photosScreen, "screen:patios:processo:fotos");
  assert.equal(IMPOUND_PERMISSIONS.invalidatePhoto, "screen:patios:processo:fotos:invalidar");
  assert.equal(IMPOUND_PERMISSIONS.uploadDocumentPhotos, "impound:photos_upload_documents");
  assert.equal(IMPOUND_PERMISSIONS.uploadRepairPhotos, "impound:photos_upload_repairs");
});

// VOLTA do PR #717 (F3): o contrato escrito tem de dizer a regra de envio que o serviço aplica (decisão M02-8 já respondida):
// cada etapa com a sua permissão, e nenhuma frase de "envio não liberado".
test("B-LEG-M02-06b: API_CONTRACTS descreve o envio por etapa que o serviço aplica, sem frase de envio suspenso", () => {
  const contract = readFileSync(new URL("../API_CONTRACTS.md", import.meta.url), "utf8");
  const lines = contract.split(/\r?\n/).filter((line) => line.includes("`/impound-processes/:id/inspection`") && line.includes("B-LEG-M02-06b"));
  assert.equal(lines.length, 1, "uma linha do contrato para a vistoria e as fotos do 06b");
  const line = lines[0]!;
  assert.doesNotMatch(line, /sem liberar/i);
  assert.doesNotMatch(line, /e `impound:inspect` no serviço\./);
  assert.match(line, /`screen:patios:processo:fotos` na rota/);
  assert.match(line, /`impound:inspect` envia em todas as etapas/);
  assert.match(line, /`impound:photos_upload_documents` envia só em Documentos/);
  assert.match(line, /`impound:photos_upload_repairs` só em Reparos/);
  assert.match(line, /403 `forbidden`/);
  assert.match(line, /`screen:patios:processo:fotos:invalidar`/);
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
  const process = await service.create(currentActor, withVehicleType(currentActor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1A23",
    ...manualEntryMinimum(),
  }));
  await service.saveInspection(currentActor, process.id, {});
  return { service, currentActor, process };
}

async function openRepairObligation(actor: ImpoundActorContext, process: ImpoundProcess) {
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...process, status: "RELEASED_FOR_REPAIR" });
  getMemoryPresentationRepositoryForTests().registerForRepairReleaseForTests({
    id: randomUUID(),
    tenantId: process.tenantId,
    processId: process.id,
    kind: "FOR_REPAIR",
    status: "AUTHORIZED",
    repairDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  return createMemoryPresentationService().create(actor, process.id);
}
