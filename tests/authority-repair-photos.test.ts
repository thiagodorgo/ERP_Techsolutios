import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";
import { presentationAct } from "./helpers/presentation-proof.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { configureAttachmentScannerForTests, resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import express, { type Request } from "express";

import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityRepairPhotoController } from "../src/modules/authority/authority-repair-photo.controller.js";
import { AuthorityCustodyDocumentService } from "../src/modules/authority/authority-custody-document.service.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { InMemoryAuthorityPortalQueueRepository } from "../src/modules/authority/authority-portal-queue.repository.js";
import { createAuthorityCurrentProcessAccess } from "../src/modules/authority/authority-portal-read-context.js";
import { AuthorityPortalQueueService } from "../src/modules/authority/authority-portal-queue.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { AuthorityRepairPhotoService } from "../src/modules/authority/authority-repair-photo.service.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { InMemoryPresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
} from "../src/modules/portal-shared/index.js";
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
  const presentations = new PresentationService(presentationRepository, undefined, impoundRepository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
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
  const accessLog = new InMemoryPortalAccessLogRepository();
  const originalUnit = randomUUID();
  const childUnit = randomUUID();
  const otherUnit = randomUUID();
  const credential = { status: "ACTIVE", canUploadPhotos: true, authorityUnitId: originalUnit, authorityName: "Autoridade de teste" };
  const credentials = {
    findById: async (candidateTenantId: string, candidateCredentialId: string) =>
      candidateTenantId === tenantId && [credentialId, otherCredentialId].includes(candidateCredentialId) ? credential : undefined,
  };
  const units = {
    descendantUnitIds: async (_tenant: string, root: string) => root === originalUnit ? [root, childUnit] : [root],
  };
  const queue = new InMemoryAuthorityPortalQueueRepository();
  queue.linkServiceOrderToUnit(process.serviceOrderId!, childUnit);
  const dependencies = {
    tenantId, credentials, units, accessLog, logSecret, sessionSecret, minLatencyMs: 0,
  };
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  const currentProcessAccess = createAuthorityCurrentProcessAccess(tenantId, units, queue);
  const service = new AuthorityRepairPhotoService({
    tenantId,
    credentials,
    currentProcessAccess,
    approvals: { findLinkedRelease: async (candidateTenantId, candidateCredentialId, candidateProcessId) => candidateTenantId === tenantId && candidateCredentialId === credentialId && candidateProcessId === process.id ? { releaseId, alreadyApproved: true } : undefined },
    presentations: presentationRepository,
    impound,
    accessLog,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret,
    sessionSecret,
    minLatencyMs: 0,
  });
  return {
    service, process, presentation, accessLog, presentations, tenantId, impound,
    credential, credentialId, originalUnit, otherUnit, queue, dependencies, currentProcessAccess,
    session: await signAuthoritySession({ credentialId }, { secret: sessionSecret }),
    otherSession: await signAuthoritySession({ credentialId: otherCredentialId }, { secret: sessionSecret }),
  };
}

test.afterEach(resetAttachmentScannerForTests);

test("T-APORTAL-UNIDADE: mesma sessão acompanha a unidade atual nas filas, fotos e documentos", async () => {
  const h = await setup();
  const antiAbuse = () => new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS);
  const queue = new AuthorityPortalQueueService({ ...h.dependencies, queue: h.queue, antiAbuse: antiAbuse() });
  const attachments = new InMemoryAttachmentRepository();
  const documents = new AuthorityCustodyDocumentService({
    ...h.dependencies,
    currentProcessAccess: h.currentProcessAccess,
    attachments,
    scope: {
      hasProcessAccess: async (tenant, credentialId, processId) =>
        tenant === h.tenantId && credentialId === h.credentialId && processId === h.process.id,
    },
    antiAbuse: antiAbuse(),
  });
  const ctx = { authorization: `Bearer ${h.session}`, ip: "127.0.0.1", processId: h.process.id, presentationId: h.presentation.id };
  const photoFile = { position: "PHOTO_01", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };
  const documentFile = { entityType: "custody_document", entityId: h.process.id, documentType: "trv", file: uploadFile(PDF_BYTES, "guia.pdf", "application/pdf") };
  const photo = await h.service.upload({ ...ctx, loadUpload: async () => photoFile });
  const document = await documents.upload({ ...ctx, loadUpload: async () => documentFile });
  assert.ok(photo.kind === "created" && document.kind === "ok", "prepara foto e documento pela sessão ativa");
  const photoId = photo.photo.opaqueRef;
  const attachmentId = document.value.id;
  const read = async () => {
    const listed = await queue.listQueue({ ...ctx, pagination: { limit: 20, offset: 0 } }, "released");
    const photos = await h.service.list(ctx);
    const docs = await documents.list(ctx);
    const photoDownload = await h.service.download({ ...ctx, opaqueRef: photoId });
    const docDownload = await documents.download({ ...ctx, attachmentId });
    return [
      listed.kind === "ok" ? listed.value.items.map(item => item.processId) : listed.kind,
      photos.kind === "ok" ? photos.photos.map(item => item.opaqueRef) : photos.kind,
      docs.kind === "ok" ? docs.value.map(item => item.id) : docs.kind,
      photoDownload.kind,
      docDownload.kind,
    ];
  };
  const reachable = [[h.process.id], [photoId], [attachmentId], "download", "ok"];
  assert.deepEqual(await read(), reachable);

  h.credential.authorityUnitId = h.otherUnit;
  const outsideScope = [[], "not_found", "not_found", "not_found", "not_found"];
  assert.deepEqual(await read(), outsideScope);
  const missing = { ...ctx, processId: randomUUID() };
  assert.deepEqual(await h.service.list(missing), { kind: "not_found" });
  assert.deepEqual(await documents.list(missing), { kind: "not_found" });
  for (const denied of [
    await h.service.upload({ ...ctx, loadUpload: async () => { throw new Error("multipart fora da unidade"); } }),
    await documents.upload({ ...ctx, loadUpload: async () => { throw new Error("multipart fora da unidade"); } }),
  ]) assert.equal(denied.kind, "not_found");

  h.credential.authorityUnitId = h.originalUnit;
  assert.deepEqual(await read(), reachable);
  h.credential.status = "SUSPENDED";
  assert.deepEqual(await read(), Array(5).fill("session_invalid"));
  for (const denied of [
    await h.service.upload({ ...ctx, loadUpload: async () => { throw new Error("multipart com sessão suspensa"); } }),
    await documents.upload({ ...ctx, loadUpload: async () => { throw new Error("multipart com sessão suspensa"); } }),
  ]) assert.equal(denied.kind, "session_invalid");
  h.credential.status = "ACTIVE";
  assert.deepEqual(await read(), reachable);
  const access = h.accessLog.readForTests();
  assert.ok(access.filter(row => row.outcome === "NOT_FOUND").every(row => !row.processId));
  const uploads = access.filter(row => row.outcome === "AUTHORIZED" && row.action.endsWith("_UPLOADED"));
  assert.deepEqual(uploads.map(row => [row.action, row.processId]), [
    ["REPAIR_PHOTO_UPLOADED", h.process.id], ["CUSTODY_DOCUMENT_UPLOADED", h.process.id],
  ]);
});

test("autoridade só envia e lista fotos na reapresentação que originou", async () => {
  const { service, process, presentation, session, otherSession } = await setup();
  const upload = { position: "PHOTO_03", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };
  assert.equal((await service.upload({ authorization: `Bearer ${otherSession}`, processId: process.id, presentationId: presentation.id, loadUpload: async () => upload, ip: "127.0.0.1" })).kind, "not_found");
  assert.equal((await service.upload({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, loadUpload: async () => upload, ip: "127.0.0.1" })).kind, "created");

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

test("T-RAP-PORTAL-01: GET mostra o motivo após invalidar a foto aceita; a galeria e o download usam só fotos válidas", async () => {
  const { service, impound, tenantId, process, presentation, session } = await setup();
  const locationNotice = { evaluateLocationNoticeGate: async () => "pass" as const };
  const router = createAuthorityPortalRouter(
    async () => locationNotice as never,
    undefined, undefined, undefined,
    async () => service,
  );
  const app = express().use("/portal/v1/authority", router);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/portal/v1/authority/presentations/${process.id}/${presentation.id}/repair-photos`;
    const headers = { Authorization: `Bearer ${session}` };
    const upload = (clientActionId = randomUUID()) => {
      const body = new FormData();
      body.set("position", "PHOTO_01");
      body.set("clientActionId", clientActionId);
      body.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "reparo.jpg");
      return fetch(url, { method: "POST", headers, body });
    };
    const action = randomUUID();
    const accepted = await upload(action);
    assert.equal(accepted.status, 201);
    const acceptedItem = (await accepted.json()).data;
    const retried = await upload(action);
    assert.equal(retried.status, 201);
    assert.deepEqual((await retried.json()).data, acceptedItem, "T-RAP-PORTAL-03: reenvio do mesmo arquivo mantém a referência");
    const listedBefore = await fetch(url, { headers });
    assert.equal(listedBefore.status, 200);
    assert.deepEqual(await listedBefore.json(), { data: [acceptedItem], invalidatedPhotos: [], uploadAvailability: "allowed" });

    const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:inspect"] } as const;
    const [photo] = await impound.listRepairPhotos(actor, process.id, presentation.id);
    const reason = "A foto não mostra o reparo realizado";
    const invalidated = await impound.invalidateInspectionPhoto(actor, process.id, photo.id, { reason });
    const replacement = await upload();
    assert.equal(replacement.status, 201);

    const listedAfter = await fetch(url, { headers });
    assert.equal(listedAfter.status, 200);
    assert.deepEqual(await listedAfter.json(), {
      data: [{ ...acceptedItem, status: "invalidated", rejectionReason: reason }, (await replacement.json()).data],
      uploadAvailability: "allowed",
      invalidatedPhotos: [{
        ...acceptedItem,
        status: "invalidated",
        rejectionReason: reason,
        invalidatedAt: invalidated.invalidatedAt?.toISOString(),
        reason,
      }],
    });
    const download = await fetch(`${url}/${acceptedItem.opaqueRef}`, { headers });
    assert.equal(download.status, 404);
    await download.text();
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("lista do portal devolve situação e motivo da recusa depois do aceite", async () => {
  const { service, process, presentation, session, impound, tenantId } = await setup();
  const actor: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:inspect"] };
  const upload = { position: "PHOTO_07", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };
  const created = await service.upload({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, loadUpload: async () => upload, ip: "127.0.0.1" });
  assert.equal(created.kind, "created");

  // antes da recusa: a lista traz a foto válida, stored, sem motivo.
  const before = await service.list({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, ip: "127.0.0.1" });
  assert.equal(before.kind, "ok");
  if (before.kind !== "ok") return;
  assert.equal(before.photos.length, 1);
  assert.equal(before.photos[0].status, "stored");
  assert.equal(before.photos[0].rejectionReason, null);

  // recusa depois do aceite (operador invalida a foto já gravada).
  const stored = await impound.listRepairPhotos(actor, process.id, presentation.id);
  assert.equal(stored.length, 1);
  await impound.invalidateInspectionPhoto(actor, process.id, stored[0].id, { reason: "Foto desfocada" });

  // depois da recusa: a foto continua listada, invalidated, com o motivo.
  const after = await service.list({ authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, ip: "127.0.0.1" });
  assert.equal(after.kind, "ok");
  if (after.kind !== "ok") return;
  assert.equal(after.photos.length, 1);
  assert.equal(after.photos[0].status, "invalidated");
  assert.equal(after.photos[0].rejectionReason, "Foto desfocada");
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
      loadUpload: async () => ({ position: "PHOTO_04", file: uploadFile(PDF_BYTES, "reparo.pdf", "application/pdf") }),
    }),
    (error: unknown) => error instanceof ImpoundError
      && error.statusCode === 415
      && error.reason === "unsupported_media_type",
  );

  const listed = await service.list(context);
  assert.equal(listed.kind, "ok");
  if (listed.kind === "ok") assert.deepEqual(listed.photos, []);
});

// A-02 da conferência conf-pr722-seg-7-14 (decisão do dono de 04/12: migração com as 3 ações): toda tentativa nas três
// rotas públicas entra na trilha I10 — sessão inválida, fora do escopo, conflito e autorizada —, com process_id só no
// AUTHORIZED e sem nenhum identificador do anexo, referência opaca ou nome de arquivo.
test("A-02: listar, enviar e baixar foto de reparo gravam a trilha probatória em todo desfecho", async () => {
  const { service, process, presentation, session, otherSession, accessLog, tenantId } = await setup();
  const base = { processId: process.id, presentationId: presentation.id, ip: "192.0.2.10", userAgent: "agente-teste" };
  const upload = { position: "PHOTO_06", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };

  assert.equal((await service.list({ ...base })).kind, "session_invalid");
  assert.equal((await service.upload({ ...base, loadUpload: async () => upload })).kind, "session_invalid");
  assert.equal((await service.download({ ...base, opaqueRef: "0".repeat(64) })).kind, "session_invalid");
  assert.equal((await service.list({ ...base, authorization: `Bearer ${otherSession}` })).kind, "not_found");
  assert.equal((await service.upload({ ...base, authorization: `Bearer ${otherSession}`, loadUpload: async () => upload })).kind, "not_found");
  assert.equal((await service.download({ ...base, authorization: `Bearer ${otherSession}`, opaqueRef: "0".repeat(64) })).kind, "not_found");
  assert.equal((await service.upload({ ...base, authorization: `Bearer ${session}`, loadUpload: async () => upload })).kind, "created");
  const listed = await service.list({ ...base, authorization: `Bearer ${session}` });
  assert.equal(listed.kind, "ok");
  const opaqueRef = listed.kind === "ok" ? listed.photos[0].opaqueRef : "";
  assert.equal((await service.download({ ...base, authorization: `Bearer ${session}`, opaqueRef: "f".repeat(64) })).kind, "not_found");
  assert.equal((await service.download({ ...base, authorization: `Bearer ${session}`, opaqueRef })).kind, "download");

  const rows = accessLog.readForTests();
  const outcomes = (action: string) => rows.filter((row) => row.action === action).map((row) => row.outcome);
  assert.deepEqual(outcomes("REPAIR_PHOTO_LISTED"), ["SESSION_INVALID", "NOT_FOUND", "AUTHORIZED"]);
  assert.deepEqual(outcomes("REPAIR_PHOTO_UPLOADED"), ["SESSION_INVALID", "NOT_FOUND", "AUTHORIZED"]);
  assert.deepEqual(outcomes("REPAIR_PHOTO_DOWNLOADED"), ["SESSION_INVALID", "NOT_FOUND", "NOT_FOUND", "AUTHORIZED"]);
  for (const row of rows) {
    assert.equal(row.tenantId, tenantId);
    assert.equal(row.portal, "AUTHORITY");
    assert.equal(row.processId, row.outcome === "AUTHORIZED" ? process.id : undefined);
    assert.match(row.ipHash, /^[a-f0-9]{64}$/);
    assert.notEqual(row.ipHash, "192.0.2.10");
  }
  const serialized = JSON.stringify(rows);
  assert.equal(serialized.includes(opaqueRef), false, "a referência opaca não entra no log");
  assert.equal(serialized.includes("reparo.jpg"), false, "o nome do arquivo não entra no log");
  assert.equal(serialized.includes("192.0.2.10"), false, "o IP cru não entra no log");
});

test("A-02: envio para reapresentação encerrada responde conflito e grava CONFLICT sem process_id", async () => {
  const { service, process, presentation, session, accessLog, presentations, tenantId } = await setup();
  await presentations.void(
    { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] },
    process.id,
    presentation.id,
    { ...await presentationAct(tenantId, presentation.id), reason: "Reapresentação encerrada no teste" },
  );
  const result = await service.upload({
    processId: process.id, presentationId: presentation.id, ip: "192.0.2.11", authorization: `Bearer ${session}`,
    loadUpload: async () => { throw new Error("o corpo não pode ser lido numa reapresentação encerrada"); },
  });
  assert.equal(result.kind, "conflict");
  const rows = accessLog.readForTests().filter((row) => row.action === "REPAIR_PHOTO_UPLOADED");
  assert.deepEqual(rows.map((row) => [row.outcome, row.processId]), [["CONFLICT", undefined]]);
  const listed = await service.list({
    processId: process.id, presentationId: presentation.id, ip: "192.0.2.11", authorization: `Bearer ${session}`,
  });
  assert.equal(listed.kind, "ok");
  if (listed.kind === "ok") assert.equal(listed.uploadAvailability, "closed");
});

// A-01 da conferência conf-pr722-seg-7-14: a rota pública NÃO pode ler o multipart antes de a sessão, o limitador
// e a proveniência decidirem. O corpo é um Readable que só marca `pulled` quando alguém o consome; sem sessão,
// com sessão fora do escopo ou com a reapresentação encerrada o servidor responde sem tocar em um byte.
function multipartRequest(
  params: { readonly processId: string; readonly presentationId: string },
  authorization: string | undefined,
): { readonly request: Request; readonly pulled: () => boolean } {
  const boundary = "----repair-photo-boundary";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="position"\r\n\r\nPHOTO_05\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="reparo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    JPEG_BYTES,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  let pulled = false;
  const stream = new Readable({
    read() {
      pulled = true;
      this.push(body);
      this.push(null);
    },
  });
  const headers: Record<string, string> = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "content-length": String(body.length),
  };
  if (authorization) headers.authorization = authorization;
  const request = Object.assign(stream, {
    headers,
    params,
    ip: "127.0.0.1",
    is: (type: string) => (type === "multipart/form-data" ? "multipart/form-data" : false),
  }) as unknown as Request;
  return { request, pulled: () => pulled };
}

test("A-01: upload público não lê o multipart antes da sessão, do limitador e da proveniência", async () => {
  const { service, process, presentation, session, otherSession } = await setup();
  const controller = new AuthorityRepairPhotoController(async () => service);
  const params = { processId: process.id, presentationId: presentation.id };

  const anonymous = multipartRequest(params, undefined);
  assert.equal((await controller.upload(anonymous.request)).status, 401);
  assert.equal(anonymous.pulled(), false, "sem sessão o corpo não pode ser lido");

  const forged = multipartRequest(params, "Bearer forjado");
  assert.equal((await controller.upload(forged.request)).status, 401);
  assert.equal(forged.pulled(), false, "sessão forjada não pode fazer o servidor ler o corpo");

  const outOfScope = multipartRequest(params, `Bearer ${otherSession}`);
  assert.equal((await controller.upload(outOfScope.request)).status, 404);
  assert.equal(outOfScope.pulled(), false, "credencial sem proveniência não pode fazer o servidor ler o corpo");

  const authorized = multipartRequest(params, `Bearer ${session}`);
  const created = await controller.upload(authorized.request);
  assert.equal(created.status, 201);
  assert.equal(authorized.pulled(), true, "controle positivo: com sessão e vínculo o corpo é lido e a foto nasce");
});

test("A-01: upload público limitado pelo anti-abuso responde 429 sem ler o multipart", async () => {
  const { service, process, presentation } = await setup();
  const controller = new AuthorityRepairPhotoController(async () => service);
  const params = { processId: process.id, presentationId: presentation.id };
  let limited: { status: number; pulled: boolean } | undefined;
  for (let attempt = 0; attempt < (AUTHORITY_ANTI_ABUSE_DEFAULTS.readBucket?.capacity ?? 60) + 5 && !limited; attempt += 1) {
    const anonymous = multipartRequest(params, undefined);
    const result = await controller.upload(anonymous.request);
    if (result.status === 429) limited = { status: result.status, pulled: anonymous.pulled() };
    else assert.equal(anonymous.pulled(), false);
  }
  assert.ok(limited, "o limitador anônimo precisa disparar dentro do orçamento");
  assert.equal(limited.pulled, false, "requisição limitada não pode fazer o servidor ler o corpo");
});

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
