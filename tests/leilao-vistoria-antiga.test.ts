import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import type { HistoricalAttachment } from "@prisma/client";
import { readLegacyLotPhotos } from "../src/modules/auction/auction-lot-package.js";
import { createAuctionInspectionComplete } from "../src/modules/auction/auction.repository.js";
import {
  LegacyInspectionService,
  MemoryLegacyInspectionRepository,
} from "../src/modules/impound/impound.legacy-inspection.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { LegacyProcessPhotoGateway } from "../src/modules/legacy-archive/legacy-process-photos.js";
import { legacyArchiveNotFound } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

test("LV · a permissão delegada é exigida na rota de confirmação", async () => {
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(`${await getBaseUrl(server)}/api/v1/impound-processes/${randomUUID()}/legacy-inspection-confirmation`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-role": "legacy_yard_operator",
        "x-permissions": "impound:record_entry_inspection",
      },
      body: "{}",
    });
    const body = await response.text();
    assert.equal(response.status, 403, body);
    assert.equal(JSON.parse(body).error.reason, "permission_required");
  } finally {
    await closeServer(server);
  }
});

test("LV · a guarda de leitura do dossiê é exigida na rota do recibo", async () => {
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(`${await getBaseUrl(server)}/api/v1/impound-processes/${randomUUID()}/legacy-inspection-confirmation`, {
      method: "GET",
      headers: {
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-role": "legacy_yard_operator",
        "x-permissions": "impound:record_entry_inspection",
      },
    });
    const body = await response.text();
    assert.equal(response.status, 403, body);
    assert.equal(JSON.parse(body).error.reason, "permission_required");
  } finally {
    await closeServer(server);
  }
});

async function scenario() {
  const impound = new InMemoryImpoundRepository();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const actor = { tenantId, userId: randomUUID() };
  const origin = randomUUID();
  const destination = randomUUID();
  let yardId = origin;
  const now = new Date();
  const process = await impound.openFromRemovalAtomic({
    tenantId, profileId, serviceOrderId: randomUUID(),
    originAuthority: "Autoridade sintética", unidentifiedReason: "Placa ilegível", completedAt: now,
  });
  const processId = process.id;
  const repository = new MemoryLegacyInspectionRepository({
    findProcessById: async (tenant, id) => {
      const row = await impound.findProcessById(tenant, id);
      return row && { ...row, yardId };
    },
    listEvents: (tenant, id) => impound.listEvents(tenant, id),
  });
  const availableId = randomUUID();
  const missingId = randomUUID();
  const changedId = randomUUID();
  const rows: HistoricalAttachment[] = [];
  const photo = (id: string): HistoricalAttachment => ({
    id, tenant_id: tenantId, process_id: processId, source_system: "sintetico",
    source_table: "veiculos_fotos", source_key: id, source_column: "frente",
    piece_role: "photo", stage: "ENTRY", position: "FRONT",
    status: "stored", content_type: "image/jpeg",
    storage_provider: "local", storage_key: `${tenantId}/legacy-m02/v1/${id}`,
    checksum_sha256: createHash("sha256").update(JPEG_BYTES).digest("hex"),
    size_bytes: BigInt(JPEG_BYTES.length), integrity_verified_at: now, content_check_approved_at: now,
  } as HistoricalAttachment);
  const photos = new LegacyProcessPhotoGateway({
    findPhotoProcess: async () => null,
    listProcessAttachments: async (tenant, id) => tenant === tenantId && id === processId ? rows : [],
  }, async (_provider, key) => {
    if (key.endsWith(missingId)) throw legacyArchiveNotFound();
    const bytes = key.endsWith(changedId) ? Buffer.alloc(JPEG_BYTES.length, 1) : JPEG_BYTES;
    return { body: Readable.from([bytes]), sizeBytes: bytes.length };
  });
  const scopes = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: origin }] };
  const confirmation = new LegacyInspectionService(repository, photos, scopes);
  const inspectionComplete = createAuctionInspectionComplete(impound, repository);
  return {
    tenantId, profileId, actor, origin, destination, processId, impound, now, confirmation,
    availableId, missingId, changedId,
    addPhoto: (id: string) => rows.push(photo(id)),
    addDerivative: (id: string, originalId: string) => rows.push({
      ...photo(id), source_key: originalId, variant: "derivative",
    }),
    photos,
    inspectionComplete: () => inspectionComplete(tenantId, processId),
    readerAt: (scopeYardId: string) => new LegacyInspectionService(repository, photos, {
      listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: scopeYardId }],
    }),
    moveToDestination: () => { yardId = destination; },
    returnToOrigin: async () => {
      yardId = origin;
      await impound.appendEvent({ tenantId, processId, event: {
        type: "YARD_TRANSFER", payload: { phase: "received", from: destination, to: origin }, occurredAt: now,
      } });
    },
  };
}

function hasError(statusCode: number, reason: string) {
  return { statusCode, reason };
}

test("T-J1-01 · CA-E15/CA-E24 · a vistoria aceita a derivada de entrada que o dossiê lista e abre", async () => {
  const ctx = await scenario();
  ctx.addPhoto(ctx.changedId);
  ctx.addDerivative(ctx.availableId, ctx.changedId);
  const photos = await ctx.photos.listServableProcessPhotos(ctx.tenantId, ctx.processId, "dossier");
  assert.deepEqual(photos, [{ id: ctx.availableId, stage: "ENTRY", position: "FRONT", available: true }]);
  const file = await ctx.photos.openServableProcessPhoto(ctx.tenantId, ctx.processId, photos[0]!.id, "dossier");
  assert.deepEqual(file.body, JPEG_BYTES);

  const confirmation = await ctx.confirmation.confirm(ctx.actor, ctx.processId, [photos[0]!.id]);
  assert.equal(confirmation.availablePhotoCount, 1);
  assert.equal(confirmation.openedPhotoCount, 1);
  assert.deepEqual(await ctx.confirmation.current(ctx.actor, ctx.processId), confirmation);
});

test("T-L3-DERIVADA · o pacote inclui a derivada íntegra quando o original falha na conferência", async () => {
  const ctx = await scenario();
  ctx.addPhoto(ctx.changedId);
  ctx.addDerivative(ctx.availableId, ctx.changedId);
  const photos: Buffer[] = [];
  for await (const photo of readLegacyLotPhotos(ctx.photos, ctx.tenantId, ctx.processId)) photos.push(photo);
  assert.deepEqual(photos, [JPEG_BYTES]);
});

test("T-E15 · a porta do leilão aceita a vistoria antiga após confirmação no pátio atual", async () => {
  const ctx = await scenario();
  ctx.addPhoto(ctx.availableId);
  ctx.addPhoto(ctx.missingId);
  assert.equal(await ctx.inspectionComplete(), false);
  const confirmation = await ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId, ctx.availableId]);
  assert.equal(confirmation.yardId, ctx.origin);
  assert.equal(confirmation.userId, ctx.actor.userId);
  assert.ok(confirmation.confirmedAt instanceof Date);
  assert.equal(confirmation.availablePhotoCount, 1);
  assert.equal(confirmation.openedPhotoCount, 1);
  assert.deepEqual(await ctx.confirmation.confirm(ctx.actor, ctx.processId, undefined), confirmation);
  assert.equal(await ctx.inspectionComplete(), true);

  // Exercita o filtro de pátio sem depender do marcador de transferência.
  ctx.moveToDestination();
  assert.equal(await ctx.inspectionComplete(), false);
  await assert.rejects(ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId]), hasError(404, "not_found"));

  // Voltar ao mesmo pátio abre uma nova confirmação, pois a visita anterior acabou.
  await ctx.returnToOrigin();
  assert.equal(await ctx.inspectionComplete(), false);
  const renewed = await ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId]);
  assert.equal(renewed.id, confirmation.id);
  assert.ok(renewed.transferSeq > confirmation.transferSeq);
  assert.equal(await ctx.inspectionComplete(), true);
});

test("LV · foto cadastrada sem arquivo e ausência de foto devolvem 409", async () => {
  const ctx = await scenario();
  await assert.rejects(ctx.confirmation.confirm(ctx.actor, ctx.processId, []), hasError(409, "legacy_inspection_missing"));
  ctx.addPhoto(ctx.missingId);
  await assert.rejects(ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.missingId]), hasError(409, "legacy_inspection_missing"));
  ctx.addPhoto(ctx.changedId);
  await assert.rejects(ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.changedId]), hasError(409, "legacy_inspection_missing"));
  assert.equal(await ctx.inspectionComplete(), false);
});

test("LV · só conta as fotos de entrada abertas deste processo", async () => {
  const ctx = await scenario();
  ctx.addPhoto(ctx.availableId);
  for (const openedIds of [[], [randomUUID()]]) {
    await assert.rejects(ctx.confirmation.confirm(ctx.actor, ctx.processId, openedIds), hasError(422, "legacy_inspection_opened_photos_invalid"));
  }
  assert.equal(await ctx.inspectionComplete(), false);
});

test("LV · vistoria nova completa passa sem foto antiga ou confirmação", async () => {
  const { impound, tenantId, profileId, processId, now, inspectionComplete } = await scenario();
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  const inspection = await impound.upsertInspection({
    tenantId, processId, inspectedAt: now, bodyworkState: "Sem avarias", paintState: "Original",
    tiresState: "Bom", internalObjects: "Nenhum", missingEquipment: "Nenhum", signatureStatus: "ABSENT",
  });
  await impound.addInspectionPhoto({
    tenantId, processId, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT",
    fileUrl: "https://arquivos.invalid/foto.jpg", occurredAt: now,
  });
  await impound.completeInspection({ tenantId, processId, occurredAt: now });
  assert.equal(await inspectionComplete(), true);
});

test("T-Y5-LV · a leitura devolve o recibo vigente: ausência, transferência e reabertura", async () => {
  const ctx = await scenario();
  ctx.addPhoto(ctx.availableId);
  // Ausência: o processo existe no pátio do ator e nada foi confirmado nesta passagem.
  assert.equal(await ctx.confirmation.current(ctx.actor, ctx.processId), null);
  // Inexistente e inválido: 404, sem abrir recibo.
  await assert.rejects(ctx.confirmation.current(ctx.actor, randomUUID()), hasError(404, "not_found"));
  await assert.rejects(ctx.confirmation.current(ctx.actor, "sem-uuid"), hasError(404, "not_found"));
  // Recibo vigente após confirmar: exatamente a confirmação da posição atual.
  const confirmation = await ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId]);
  assert.deepEqual(await ctx.confirmation.current(ctx.actor, ctx.processId), confirmation);
  // Transferência: fora do alcance do leitor da origem (404) e ausente para o leitor do destino.
  ctx.moveToDestination();
  await assert.rejects(ctx.confirmation.current(ctx.actor, ctx.processId), hasError(404, "not_found"));
  assert.equal(await ctx.readerAt(ctx.destination).current(ctx.actor, ctx.processId), null);
  // Reabrir na origem: a visita anterior acabou; a leitura NÃO devolve a confirmação antiga (M-Y5-LV-1).
  await ctx.returnToOrigin();
  assert.equal(await ctx.confirmation.current(ctx.actor, ctx.processId), null);
  const renewed = await ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId]);
  assert.ok(renewed.transferSeq > confirmation.transferSeq);
  assert.deepEqual(await ctx.confirmation.current(ctx.actor, ctx.processId), renewed);
});

test("J1-Y5-LV · recibo exige uma das telas do dossiê no pátio de origem", async () => {
  const { default: express } = await import("express");
  const { requirePermission } = await import("../src/modules/core-saas/middleware/rbac.middleware.js");
  const ctx = await scenario();
  ctx.addPhoto(ctx.availableId);
  await ctx.confirmation.confirm(ctx.actor, ctx.processId, [ctx.availableId]);
  const app = express();
  const router = express.Router();
  const permissions = ["impound:read"];
  router.use((request, _response, next) => {
    Object.assign(request, {
      tenantContext: { ...ctx.actor, roles: ["legacy_yard_operator"], permissions, explicitPermissions: true },
    });
    next();
  });
  router.get("/impound-processes/:processId/legacy-inspection-confirmation", requirePermission("impound:read"),
    async (request, response) => {
      response.json(await ctx.confirmation.current(ctx.actor, request.params.processId));
    });
  app.use("/api/v1", router);
  const server = app.listen(0, "127.0.0.1");
  try {
    const url = `${await getBaseUrl(server)}/api/v1/impound-processes/${ctx.processId}/legacy-inspection-confirmation`;
    const denied = await fetch(url);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.reason, "screen_permission_required");
    for (const screen of ["screen:patios.processes", "screen:patios.processDetail"]) {
      permissions[1] = screen;
      const allowed = await fetch(url);
      assert.equal(allowed.status, 200, screen);
      assert.ok(await allowed.json());
    }
  } finally {
    await closeServer(server);
  }
});
