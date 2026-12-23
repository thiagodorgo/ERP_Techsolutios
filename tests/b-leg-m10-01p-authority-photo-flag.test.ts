import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";
import type { Request } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";
import { configureAttachmentScannerForTests, resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import { getMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { resetAuthorityCredentialRuntimeForTests } from "../src/modules/authority/authority-credential.service.js";
import { resetAuthorityUnitRuntimeForTests } from "../src/modules/authority/authority-unit.service.js";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AuthorityRepairPhotoController } from "../src/modules/authority/authority-repair-photo.controller.js";
import { AuthorityRepairPhotoService, type AuthorityRepairPhotoDeps } from "../src/modules/authority/authority-repair-photo.service.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { InMemoryPresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
} from "../src/modules/portal-shared/index.js";
import { JPEG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01p (parte `can_upload_photos` / D-DONO-1512-Q01-FOTO) — a superfície MEMÓRIA.
//
//   T-P5    criação sem o campo → canUploadPhotos:false (pela rota real) [MP-5]
//   T-P6    credencial ACTIVE com false + sessão válida → upload 403 corpo exato, 0 foto, loadUpload
//           não chamado, 1 linha FORBIDDEN (process_id nulo); [MP-1, MP-2]
//   T-P6b   com reapresentação inexistente também 403 (nunca 404) [MP-1]
//   T-P7    controle: true → 201; com false, listar e baixar seguem 200 (flag só veda o envio)
//   T-P8    rota real: permission; alternância false→true libera o upload; 404 cross-tenant uniforme [MPA-7]
//   T-P8b   cadastro: true permite upload; ausente=false nega antes do multipart; não booleano=400 [MPA-9]
//   T-P9    credencial SUSPENDED com true → 401 SESSION_INVALID (precedência do status)
//
// A auditoria (photo_upload_changed / created+canUploadPhotos) só é legível em prisma — as provas de
// auditoria vivem em tests/b-leg-m10-01p-authority-photo-flag-db.test.ts (T-P8-db / T-P8b-db).
// -----------------------------------------------------------------------------------------------

const SESSION_SECRET = "authority-photo-flag-session-secret-32";
const LOG_SECRET = "authority-photo-flag-log-secret-32";

function headers(roles: string, tenantId: string, userId?: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId ?? randomUUID(), "x-roles": roles };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

type CredentialDto = { id: string; username: string; status: string; canUploadPhotos: boolean };

async function createCredential(
  baseUrl: string, adminHeaders: Record<string, string>, body: Record<string, unknown>,
): Promise<{ status: number; data?: CredentialDto; error?: { code: string; reason: string; message?: string } }> {
  const tenantId = adminHeaders["x-tenant-id"]!;
  const unit = await getMemoryAuthorityUnitRepository().create({
    tenantId,
    kind: "ORGAO",
    name: `Unidade ${String(body.username)}`,
    parentUnitId: null,
    defaultYardId: randomUUID(),
    createdBy: adminHeaders["x-user-id"] ?? null,
  });
  const response = await fetch(`${baseUrl}/api/v1/authority-credentials`, {
    method: "POST", headers: adminHeaders, body: JSON.stringify({ authority_name: "Órgão Central", authority_unit_id: unit.id, ...body }),
  });
  const json = (await response.json()) as { data?: CredentialDto; error?: { code: string; reason: string; message?: string } };
  return { status: response.status, data: json.data, error: json.error };
}

type PortalHarnessOptions = {
  readonly tenantId: string;
  readonly credentialId: string;
  readonly status?: string;
  readonly canUploadPhotos?: boolean;
  readonly credentials?: AuthorityRepairPhotoDeps["credentials"];
};

// Constrói o serviço do PORTAL em memória (mesmo molde de tests/authority-repair-photos.test.ts), mas com
// a credencial parametrizada. Sem `credentials`, usa um leitor pontual com {status, canUploadPhotos}; com
// `credentials`, delega ao repositório real (memória compartilhada) para provar a flag criada pela rota.
async function buildPortalHarness(options: PortalHarnessOptions) {
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const status = options.status ?? "ACTIVE";
  const canUploadPhotos = options.canUploadPhotos ?? true;
  const credentials = options.credentials ?? {
    findById: async (candidateTenantId: string, candidateCredentialId: string) =>
      candidateTenantId === options.tenantId && candidateCredentialId === options.credentialId
        ? { status, canUploadPhotos }
        : undefined,
  };
  const impoundRepository = new InMemoryImpoundRepository();
  const presentationRepository = new InMemoryPresentationRepository(impoundRepository);
  const impound = new ImpoundService(impoundRepository, undefined, undefined, undefined, presentationRepository);
  const presentations = new PresentationService(presentationRepository);
  const now = new Date();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId: options.tenantId, serviceOrderId: randomUUID(), vehiclePlate: "TST1A23",
    vehicleUnidentified: false, profileId: randomUUID(), status: "RELEASED_FOR_REPAIR",
    originAuthority: "Autoridade de teste", custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  impoundRepository.seedProcessForTests(process);
  await impound.saveInspection({ tenantId: options.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:inspect"] }, process.id, {});
  const releaseId = randomUUID();
  presentationRepository.registerForRepairReleaseForTests({
    id: releaseId, tenantId: options.tenantId, processId: process.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
    repairDeadline: new Date("2026-12-10T12:00:00.000Z"),
  });
  const presentation = await presentations.create(
    { tenantId: options.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] },
    process.id,
  );
  const accessLog = new InMemoryPortalAccessLogRepository();
  const service = new AuthorityRepairPhotoService({
    tenantId: options.tenantId,
    credentials,
    approvals: {
      findLinkedRelease: async (candidateTenantId, candidateCredentialId, candidateProcessId) =>
        candidateTenantId === options.tenantId && candidateCredentialId === options.credentialId && candidateProcessId === process.id
          ? { releaseId, alreadyApproved: true }
          : undefined,
    },
    presentations: presentationRepository,
    impound,
    accessLog,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: LOG_SECRET,
    sessionSecret: SESSION_SECRET,
    minLatencyMs: 0,
  });
  return {
    service, process, presentation, accessLog,
    session: await signAuthoritySession({ credentialId: options.credentialId }, { secret: SESSION_SECRET }),
  };
}

function loadUploadSpy() {
  let calls = 0;
  return {
    loadUpload: async () => {
      calls += 1;
      return { position: "PHOTO_01", file: uploadFile(JPEG_BYTES, "reparo.jpg", "image/jpeg") };
    },
    calls: () => calls,
  };
}

function multipartRequest(
  params: { readonly processId: string; readonly presentationId: string },
  authorization: string | undefined,
): { readonly request: Request; readonly pulled: () => boolean } {
  const boundary = "----photo-flag-boundary";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="position"\r\n\r\nPHOTO_03\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="reparo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    JPEG_BYTES,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  let pulled = false;
  const stream = new Readable({ read() { pulled = true; this.push(body); this.push(null); } });
  const httpHeaders: Record<string, string> = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "content-length": String(body.length),
  };
  if (authorization) httpHeaders.authorization = authorization;
  const request = Object.assign(stream, {
    headers: httpHeaders,
    params,
    ip: "127.0.0.1",
    is: (type: string) => (type === "multipart/form-data" ? "multipart/form-data" : false),
  }) as unknown as Request;
  return { request, pulled: () => pulled };
}

test.afterEach(resetAttachmentScannerForTests);

test("T-P5 — criação sem can_upload_photos grava false pela rota real (MP-5)", async () => {
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  const admin = headers("tenant_admin", tenantId);
  await withServer(async (baseUrl) => {
    const ausente = await createCredential(baseUrl, admin, { username: "sem.flag" });
    assert.equal(ausente.status, 201);
    assert.equal(ausente.data?.canUploadPhotos, false, "campo ausente → false (fail-closed)");

    const explicito = await createCredential(baseUrl, admin, { username: "com.flag", can_upload_photos: true });
    assert.equal(explicito.status, 201);
    assert.equal(explicito.data?.canUploadPhotos, true, "true explícito é respeitado");
  });
});

test("T-P6 — ACTIVE com false: upload 403 (corpo exato), 0 foto, multipart não lido, 1 linha FORBIDDEN", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const { service, process, presentation, accessLog, session } = await buildPortalHarness({ tenantId, credentialId, canUploadPhotos: false });
  const controller = new AuthorityRepairPhotoController(async () => service);
  const upload = loadUploadSpy();

  const result = await service.upload({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id,
    ip: "127.0.0.1", loadUpload: upload.loadUpload,
  });
  assert.equal(result.kind, "forbidden");
  assert.equal(upload.calls(), 0, "o multipart (loadUpload) não pode ser lido com flag false");

  const listed = await service.list({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id, ip: "127.0.0.1",
  });
  assert.equal(listed.kind, "ok", "listar não é vedado pela flag");
  assert.deepEqual((listed as { photos: readonly unknown[] }).photos ?? [], []);

  const rows = accessLog.readForTests().filter((row) => row.action === "REPAIR_PHOTO_UPLOADED");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.outcome, "FORBIDDEN");
  assert.equal(rows[0]!.processId, undefined, "FORBIDDEN nunca carrega process_id");

  const http = multipartRequest({ processId: process.id, presentationId: presentation.id }, `Bearer ${session}`);
  const httpResult = await controller.upload(http.request);
  assert.equal(httpResult.status, 403);
  assert.deepEqual(httpResult.body, {
    error: { code: "FORBIDDEN", reason: "photo_upload_not_allowed", message: "Acesso não permitido." },
  });
  assert.equal(http.pulled(), false, "o 403 é devolvido sem ler um byte do multipart");
});

test("T-P6b — reapresentação inexistente com flag false responde 403, nunca 404", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const { service, process, accessLog, session } = await buildPortalHarness({ tenantId, credentialId, canUploadPhotos: false });
  const upload = loadUploadSpy();

  const result = await service.upload({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: randomUUID(),
    ip: "127.0.0.1", loadUpload: upload.loadUpload,
  });
  assert.equal(result.kind, "forbidden", "a negativa da flag precede a resolução da reapresentação");
  assert.equal(upload.calls(), 0);
  const rows = accessLog.readForTests().filter((row) => row.action === "REPAIR_PHOTO_UPLOADED");
  assert.deepEqual(rows.map((row) => row.outcome), ["FORBIDDEN"]);
});

test("T-P7 — controle: true permite 201; com false, listar e baixar seguem 200 (flag só veda o envio)", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  let flag = true;
  const harness = await buildPortalHarness({
    tenantId, credentialId,
    credentials: {
      findById: async (t, id) => (t === tenantId && id === credentialId ? { status: "ACTIVE", canUploadPhotos: flag } : undefined),
    },
  });

  const upload = loadUploadSpy();
  const created = await harness.service.upload({
    authorization: `Bearer ${harness.session}`, processId: harness.process.id, presentationId: harness.presentation.id,
    ip: "127.0.0.1", loadUpload: upload.loadUpload,
  });
  assert.equal(created.kind, "created", "flag true → envio permitido (controle)");
  assert.equal(upload.calls(), 1);

  flag = false;
  const forbidden = await harness.service.upload({
    authorization: `Bearer ${harness.session}`, processId: harness.process.id, presentationId: harness.presentation.id,
    ip: "127.0.0.1", loadUpload: upload.loadUpload,
  });
  assert.equal(forbidden.kind, "forbidden", "com false o envio volta a ser negado");
  assert.equal(upload.calls(), 1, "a foto negada não é lida");

  const listed = await harness.service.list({
    authorization: `Bearer ${harness.session}`, processId: harness.process.id, presentationId: harness.presentation.id, ip: "127.0.0.1",
  });
  assert.equal(listed.kind, "ok");
  assert.equal((listed as { photos: readonly unknown[] }).photos.length, 1, "listar segue 200 com flag false");

  const downloaded = await harness.service.download({
    authorization: `Bearer ${harness.session}`, processId: harness.process.id, presentationId: harness.presentation.id,
    opaqueRef: (listed as { photos: readonly { opaqueRef: string }[] }).photos[0]!.opaqueRef, ip: "127.0.0.1",
  });
  assert.equal(downloaded.kind, "download", "baixar segue 200 com flag false");
});

test("T-P8 — rota real: permission, alternância false→true libera o upload e 404 cross-tenant uniforme (MPA-7)", async () => {
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const adminA = headers("tenant_admin", tenantA);
  const adminB = headers("tenant_admin", tenantB);
  const managerA = headers("manager", tenantA);

  await withServer(async (baseUrl) => {
    const credA = await createCredential(baseUrl, adminA, { username: "orga.a" });
    const credB = await createCredential(baseUrl, adminB, { username: "orga.b" });
    assert.equal(credA.status, 201);
    assert.equal(credB.status, 201);
    const idA = credA.data!.id;
    const idB = credB.data!.id;

    const semPermissao = await fetch(`${baseUrl}/api/v1/authority-credentials/${idA}/photo-upload`, {
      method: "POST", headers: managerA, body: JSON.stringify({ can_upload_photos: true }),
    });
    assert.equal(semPermissao.status, 403);
    assert.deepEqual((await semPermissao.json()) as object, {
      error: { code: "FORBIDDEN", reason: "permission_required", message: "One of these permissions is required: authority_credentials:manage." },
    });

    const harnessA = await buildPortalHarness({ tenantId: tenantA, credentialId: idA, credentials: getMemoryAuthorityCredentialRepository() });
    const uploadA = loadUploadSpy();
    assert.equal((await harnessA.service.upload({
      authorization: `Bearer ${harnessA.session}`, processId: harnessA.process.id, presentationId: harnessA.presentation.id,
      ip: "127.0.0.1", loadUpload: uploadA.loadUpload,
    })).kind, "forbidden", "flag false → upload negado");

    const liga = await fetch(`${baseUrl}/api/v1/authority-credentials/${idA}/photo-upload`, {
      method: "POST", headers: adminA, body: JSON.stringify({ can_upload_photos: true }),
    });
    assert.equal(liga.status, 200);
    assert.equal(((await liga.json()) as { data: CredentialDto }).data.canUploadPhotos, true);
    assert.equal((await harnessA.service.upload({
      authorization: `Bearer ${harnessA.session}`, processId: harnessA.process.id, presentationId: harnessA.presentation.id,
      ip: "127.0.0.1", loadUpload: uploadA.loadUpload,
    })).kind, "created", "flag true → upload permitido");

    const desliga = await fetch(`${baseUrl}/api/v1/authority-credentials/${idA}/photo-upload`, {
      method: "POST", headers: adminA, body: JSON.stringify({ can_upload_photos: false }),
    });
    assert.equal(desliga.status, 200);
    assert.equal(((await desliga.json()) as { data: CredentialDto }).data.canUploadPhotos, false);

    const crossTenant = await fetch(`${baseUrl}/api/v1/authority-credentials/${idB}/photo-upload`, {
      method: "POST", headers: adminA, body: JSON.stringify({ can_upload_photos: true }),
    });
    const inexistente = await fetch(`${baseUrl}/api/v1/authority-credentials/${randomUUID()}/photo-upload`, {
      method: "POST", headers: adminA, body: JSON.stringify({ can_upload_photos: true }),
    });
    assert.equal(crossTenant.status, 404);
    assert.equal(inexistente.status, 404);
    assert.deepEqual(await crossTenant.json(), await inexistente.json(), "credencial estrangeira é idêntica à inexistente (anti-oráculo)");

    const invalido = await fetch(`${baseUrl}/api/v1/authority-credentials/${idA}/photo-upload`, {
      method: "POST", headers: adminA, body: JSON.stringify({ can_upload_photos: "sim" }),
    });
    assert.equal(invalido.status, 400);
    assert.deepEqual((await invalido.json()) as object, {
      error: { code: "AUTHORITY_INVALID", reason: "can_upload_photos_invalid", message: "can_upload_photos must be a boolean." },
    });
  });
});

test("T-P8b — cadastro: true permite upload; ausente=false nega antes do multipart; não booleano=400 (MPA-9)", async () => {
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  const admin = headers("tenant_admin", tenantId);

  await withServer(async (baseUrl) => {
    const url = `${baseUrl}/api/v1/authority-credentials`;

    const comTrue = await createCredential(baseUrl, admin, { username: "flag.true", can_upload_photos: true });
    assert.equal(comTrue.status, 201);
    assert.equal(comTrue.data?.canUploadPhotos, true, "resposta traz true");

    const semCampo = await createCredential(baseUrl, admin, { username: "flag.ausente" });
    assert.equal(semCampo.status, 201);
    assert.equal(semCampo.data?.canUploadPhotos, false, "resposta traz false quando ausente");

    const antes = ((await (await fetch(url, { headers: admin })).json()) as { data: CredentialDto[] }).data.length;
    const naoBooleano = await createCredential(baseUrl, admin, { username: "flag.invalida", can_upload_photos: "yes" });
    assert.equal(naoBooleano.status, 400);
    assert.deepEqual(naoBooleano.error, { code: "AUTHORITY_INVALID", reason: "can_upload_photos_invalid", message: "can_upload_photos must be a boolean." });
    const depois = ((await (await fetch(url, { headers: admin })).json()) as { data: CredentialDto[] }).data.length;
    assert.equal(depois, antes, "o valor não booleano não cria credencial");

    const repo = getMemoryAuthorityCredentialRepository();
    const hTrue = await buildPortalHarness({ tenantId, credentialId: comTrue.data!.id, credentials: repo });
    const upTrue = loadUploadSpy();
    assert.equal((await hTrue.service.upload({
      authorization: `Bearer ${hTrue.session}`, processId: hTrue.process.id, presentationId: hTrue.presentation.id,
      ip: "127.0.0.1", loadUpload: upTrue.loadUpload,
    })).kind, "created", "flag true do cadastro habilita o upload");
    assert.equal(upTrue.calls(), 1, "com true o multipart é lido para gravar a foto");

    const hAusente = await buildPortalHarness({ tenantId, credentialId: semCampo.data!.id, credentials: repo });
    const upAusente = loadUploadSpy();
    assert.equal((await hAusente.service.upload({
      authorization: `Bearer ${hAusente.session}`, processId: hAusente.process.id, presentationId: hAusente.presentation.id,
      ip: "127.0.0.1", loadUpload: upAusente.loadUpload,
    })).kind, "forbidden", "flag ausente do cadastro nega o upload");
    assert.equal(upAusente.calls(), 0, "com ausente o multipart não é lido");
  });
});

test("T-P9 — credencial SUSPENDED com true responde 401 SESSION_INVALID (precedência do status)", async () => {
  const tenantId = randomUUID();
  const credentialId = randomUUID();
  const { service, process, presentation, session } = await buildPortalHarness({ tenantId, credentialId, status: "SUSPENDED", canUploadPhotos: true });
  const upload = loadUploadSpy();

  const result = await service.upload({
    authorization: `Bearer ${session}`, processId: process.id, presentationId: presentation.id,
    ip: "127.0.0.1", loadUpload: upload.loadUpload,
  });
  assert.equal(result.kind, "session_invalid", "SUSPENDED vence a flag true — nunca forbidden nem created");
  assert.equal(upload.calls(), 0);
});
