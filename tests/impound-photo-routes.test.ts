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
import { createMemoryImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

type Seed = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly viewerA: User;
  readonly processId: string;
};

test("rota de fotos: multipart obrigatório, RBAC, download autenticado e isolamento por organização", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const route = `/api/v1/impound-processes/${seed.processId}/inspection/photos`;
    const json = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: { ...headers(seed.tenantA, seed.managerA, "manager"), "content-type": "application/json" },
      body: JSON.stringify({ file_url: "https://invalid.example/photo.jpg", set: "FRONT" }),
    });
    assert.equal(json.status, 400);
    assert.equal((await json.json()).error.reason, "multipart_required");

    const deniedForm = photoForm();
    const denied = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: headers(seed.tenantA, seed.viewerA, "viewer"),
      body: deniedForm,
    });
    assert.equal(denied.status, 403);

    const uploaded = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers: headers(seed.tenantA, seed.managerA, "manager"),
      body: photoForm(),
    });
    const uploadBody = await uploaded.json();
    assert.equal(uploaded.status, 201, JSON.stringify(uploadBody));
    assert.equal(uploadBody.data.stage, "ENTRY");
    assert.equal(uploadBody.data.position, "FRONT");
    assert.equal("fileUrl" in uploadBody.data, false);
    assert.equal("storageKey" in uploadBody.data, false);

    const downloadPath = uploadBody.data.downloadPath as string;
    const ownDownload = await fetch(`${baseUrl}${downloadPath}`, {
      headers: headers(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(ownDownload.status, 200);
    assert.deepEqual(Buffer.from(await ownDownload.arrayBuffer()), JPEG_BYTES);

    const foreignDownload = await fetch(`${baseUrl}${downloadPath}`, {
      headers: headers(seed.tenantB, seed.managerB, "manager"),
    });
    assert.equal(foreignDownload.status, 404);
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

  const actor: ImpoundActorContext = {
    tenantId: tenantA.id,
    userId: managerA.id,
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect"],
  };
  const service = createMemoryImpoundService();
  const process = await service.create(actor, withVehicleType(actor, {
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
  await service.saveInspection(actor, process.id, {});

  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    await callback({ baseUrl, seed: { tenantA, tenantB, managerA, managerB, viewerA, processId: process.id } });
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
