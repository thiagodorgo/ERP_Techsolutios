import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import {
  configureAttachmentScannerForTests,
  resetAttachmentScannerForTests,
} from "../src/modules/attachments/attachment.storage.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect", "impound:transition"],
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
  await service.saveInspection(currentActor, process.id, {});
  return { service, currentActor, process };
}

test.afterEach(() => {
  resetAttachmentScannerForTests();
  resetImpoundRuntimeForTests();
});

test("invalidação de foto: motivo é obrigatório", async () => {
  const { service, currentActor, process } = await setup();
  const photo = await service.addInspectionPhoto(currentActor, process.id, {
    stage: "ENTRY",
    position: "FRONT",
    file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
  });
  await assert.rejects(
    () => service.invalidateInspectionPhoto(currentActor, process.id, photo.id, {}),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "required_field",
  );
});

test("invalidação de foto: sai da contagem e da galeria, segue no histórico com autor/data/motivo e não é apagada", async () => {
  const { service, currentActor, process } = await setup();
  const repository = getMemoryImpoundRepositoryForTests();
  repository.setProfileRequiredSetsForTests(currentActor.tenantId, process.profileId, ["FRONT"]);

  const photo = await service.addInspectionPhoto(currentActor, process.id, {
    stage: "ENTRY",
    position: "FRONT",
    file: uploadFile(JPEG_BYTES, "frente.jpg", "image/jpeg"),
  });

  // Antes da invalidação: a foto conta para o conjunto obrigatório.
  assert.deepEqual((await repository.getIntakeState(currentActor.tenantId, process.id))?.storedSets, ["FRONT"]);

  const invalidated = await service.invalidateInspectionPhoto(currentActor, process.id, photo.id, {
    reason: "Foto enviada por engano",
  });
  assert.equal(invalidated.status, "invalidated");

  // Fora da contagem: storedSets vazio.
  assert.deepEqual((await repository.getIntakeState(currentActor.tenantId, process.id))?.storedSets, []);

  // Fora da galeria principal.
  const view = await service.getInspection(currentActor, process.id);
  assert.deepEqual(view.photos.map((entry) => entry.id), []);
  assert.equal(view.complete, false);

  // Visível no histórico com autor, data e motivo — e a linha NÃO foi apagada.
  const history = await service.listInspectionPhotosHistory(currentActor, process.id);
  const inHistory = history.find((entry) => entry.id === photo.id);
  assert.ok(inHistory, "foto invalidada deve continuar no histórico (nunca apagar)");
  assert.equal(inHistory?.status, "invalidated");
  assert.equal(inHistory?.invalidatedReason, "Foto enviada por engano");
  assert.equal(inHistory?.invalidatedBy, currentActor.userId);
  assert.ok(inHistory?.invalidatedAt instanceof Date);

  // Trilha append-only: a prova do upload permanece e a invalidação entra na cadeia.
  const events = await service.listEvents(currentActor, process.id);
  assert.ok(events.some((event) => event.type === "PHOTO_SET" && event.payload.attachmentId === photo.id));
  const invalidationEvent = events.find((event) => event.type === "PHOTO_INVALIDATED");
  assert.ok(invalidationEvent, "a invalidação deve ser encadeada na trilha append-only");
  assert.equal(invalidationEvent?.payload.reason, "Foto enviada por engano");
  assert.equal(invalidationEvent?.actorId, currentActor.userId);
});

type Seed = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly viewerA: User;
  readonly managerB: User;
  readonly processId: string;
};

test("rota de invalidação: RBAC, motivo obrigatório e isolamento entre organizações", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const route = `/api/v1/impound-processes/${seed.processId}/inspection/photos`;
    const uploaded = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: headers(seed.tenantA, seed.managerA, "manager"),
      body: photoForm(),
    });
    const uploadBody = await uploaded.json();
    assert.equal(uploaded.status, 201, JSON.stringify(uploadBody));
    const photoId = uploadBody.data.id as string;

    const invalidateRoute = `/api/v1/impound-processes/${seed.processId}/inspection/photos/${photoId}/invalidate`;

    // Motivo obrigatório: 400.
    const missingReason = await fetch(`${baseUrl}${invalidateRoute}`, {
      method: "POST",
      headers: { ...headers(seed.tenantA, seed.managerA, "manager"), "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missingReason.status, 400);
    assert.equal((await missingReason.json()).error.reason, "required_field");

    // Papel sem permissão de nível total: 403.
    const denied = await fetch(`${baseUrl}${invalidateRoute}`, {
      method: "POST",
      headers: { ...headers(seed.tenantA, seed.viewerA, "viewer"), "content-type": "application/json" },
      body: JSON.stringify({ reason: "Foto errada" }),
    });
    assert.equal(denied.status, 403);

    // Isolamento: outro tenant não enxerga a foto (404).
    const foreign = await fetch(`${baseUrl}${invalidateRoute}`, {
      method: "POST",
      headers: { ...headers(seed.tenantB, seed.managerB, "manager"), "content-type": "application/json" },
      body: JSON.stringify({ reason: "Foto errada" }),
    });
    assert.equal(foreign.status, 404);

    // Sucesso: 200 e DTO sem storage.
    const ok = await fetch(`${baseUrl}${invalidateRoute}`, {
      method: "POST",
      headers: { ...headers(seed.tenantA, seed.managerA, "manager"), "content-type": "application/json" },
      body: JSON.stringify({ reason: "Foto enviada por engano" }),
    });
    const okBody = await ok.json();
    assert.equal(ok.status, 200, JSON.stringify(okBody));
    assert.equal(okBody.data.status, "invalidated");
    assert.equal("storageKey" in okBody.data, false);
    assert.equal("fileUrl" in okBody.data, false);

    // R669-S1: a prova invalidada continua consultável apenas no histórico autenticado.
    const history = await fetch(`${baseUrl}${route}/history`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    assert.equal(history.status, 200);
    const historyBody = await history.json();
    const entry = historyBody.find((photo: { id: string }) => photo.id === photoId);
    assert.equal(entry.status, "invalidated");
    assert.equal(entry.downloadPath, `${route}/${photoId}/download`);
    const download = await fetch(`${baseUrl}${entry.downloadPath}`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), JPEG_BYTES);
    const foreignDownload = await fetch(`${baseUrl}${entry.downloadPath}`, { headers: headers(seed.tenantB, seed.managerB, "manager") });
    assert.equal(foreignDownload.status, 404);
    const anonymous = await fetch(`${baseUrl}${entry.downloadPath}`);
    assert.ok([401, 403].includes(anonymous.status));
    const portalPhoto = await createMemoryImpoundService().getInspectionPhotoAttachmentForPortal(seed.tenantA.id, seed.processId, photoId);
    assert.equal(portalPhoto, undefined, "o portal público não ganha acesso às fotos invalidadas");
  });
});

function photoForm(): FormData {
  const form = new FormData();
  form.set("stage", "ENTRY");
  form.set("position", "FRONT");
  form.set("file", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "entrada.jpg");
  return form;
}

function headers(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function withApi(callback: (context: { baseUrl: string; seed: Seed }) => Promise<void>): Promise<void> {
  resetImpoundRuntimeForTests();
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));

  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = registry.createTenant({ name: "Organização A", modules: [] });
  const tenantB = registry.createTenant({ name: "Organização B", modules: [] });
  const managerA = registry.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.invalid", roles: ["manager"] });
  const managerB = registry.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.invalid", roles: ["manager"] });
  const viewerA = registry.createUser({ tenantId: tenantA.id, name: "Leitor A", email: "leitor-a@example.invalid", roles: ["viewer"] });

  const serviceActor: ImpoundActorContext = {
    tenantId: tenantA.id,
    userId: managerA.id,
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect"],
  };
  const service = createMemoryImpoundService();
  const process = await service.create(serviceActor, withVehicleType(serviceActor, {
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
  await service.saveInspection(serviceActor, process.id, {});

  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    await callback({
      baseUrl,
      seed: { tenantA, tenantB, managerA, managerB, viewerA, processId: process.id },
    });
  } finally {
    await close(server);
    resetAttachmentScannerForTests();
    resetImpoundRuntimeForTests();
  }
}

async function baseUrlOf(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}