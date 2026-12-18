// B-GRV-MIGRACAO-MIDIA — as 5 rotas do envio da virada pelo HTTP real (CA-01, CA-06). Modo memória; AWS dublada.
// CA-01: só tenant_admin da organização chega ao serviço (contado pelo resolvedor do serviço).
// CA-06: resposta e log nunca carregam bucket, chave, id do multipart, tenant nem client_action_id.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test, { after } from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { S3LegacyMediaMultipartGateway } from "../src/modules/legacy-import/media/legacy-media-multipart-upload.js";
import { InMemoryLegacyMediaUploadRepository } from "../src/modules/legacy-import/legacy-media-upload.repository.js";
import { createLegacyMediaUploadRouter } from "../src/modules/legacy-import/legacy-media-upload.routes.js";
import { LegacyMediaUploadService } from "../src/modules/legacy-import/legacy-media-upload.service.js";

const BUCKET = "bucket-sintetico-virada-rotas";

// Cliente S3 dublado em memória (mesmo dublê de tests/legacy-media-multipart-upload.test.ts).
class FakeMultipartS3 {
  readonly commands: Array<{ name: string; input: Record<string, any> }> = [];
  private readonly uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  readonly objects = new Map<string, Buffer>();
  private counter = 0;

  putPart(uploadId: string, partNumber: number, bytes: Buffer) {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new Error("upload desconhecido");
    upload.parts.set(partNumber, bytes);
    return { etag: `"${createHash("md5").update(bytes).digest("hex")}"`, checksum: createHash("sha256").update(bytes).digest("base64") };
  }

  storageIds(): string[] {
    return this.commands.filter((c) => c.name !== "CreateMultipartUploadCommand" && c.input.UploadId).map((c) => String(c.input.UploadId));
  }

  async send(command: { constructor: { name: string }; input: Record<string, any> }): Promise<unknown> {
    const name = command.constructor.name;
    const input = command.input;
    this.commands.push({ name, input });
    switch (name) {
      case "CreateMultipartUploadCommand": {
        const id = `mpu-rotas-${++this.counter}-${randomUUID()}`;
        this.uploads.set(id, { key: input.Key, parts: new Map() });
        return { UploadId: id };
      }
      case "ListPartsCommand": {
        const upload = this.uploads.get(input.UploadId)!;
        return {
          Parts: [...upload.parts.entries()].map(([PartNumber, bytes]) => ({
            PartNumber, ETag: `"${createHash("md5").update(bytes).digest("hex")}"`,
            ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"), Size: bytes.length,
          })),
          IsTruncated: false,
        };
      }
      case "CompleteMultipartUploadCommand": {
        const upload = this.uploads.get(input.UploadId)!;
        this.objects.set(upload.key, Buffer.concat((input.MultipartUpload.Parts as Array<{ PartNumber: number }>).map((p) => upload.parts.get(p.PartNumber)!)));
        this.uploads.delete(input.UploadId);
        return {};
      }
      case "GetObjectCommand":
        return { Body: Readable.from([this.objects.get(input.Key)!]) };
      case "AbortMultipartUploadCommand":
        this.uploads.delete(input.UploadId);
        return {};
      default:
        throw new Error(`comando inesperado ${name}`);
    }
  }
}

function buildService(log: (entry: unknown) => void = () => undefined) {
  const s3 = new FakeMultipartS3();
  const repository = new InMemoryLegacyMediaUploadRepository();
  const gateway = new S3LegacyMediaMultipartGateway({
    bucket: BUCKET,
    prefix: "virada",
    client: s3,
    presign: async (_client, command, options) =>
      `https://${BUCKET}.s3.example.invalid/${String(command.input.Key)}?partNumber=${String(command.input.PartNumber)}&uploadId=${String(command.input.UploadId)}&X-Amz-Expires=${options.expiresIn}&X-Amz-Signature=abc`,
  });
  const service = new LegacyMediaUploadService(repository, gateway, { log });
  return { s3, repository, service };
}

type Harness = { base: string; server: Server; calls: () => number };
const servers: Server[] = [];
after(async () => {
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function listen(app: express.Express): Promise<string> {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function appHarness(service: LegacyMediaUploadService): Promise<Harness> {
  const { createApp } = await import("../src/app.js");
  let count = 0;
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const app = createApp(new MemoryCoreSaasAdapter(core), {
    resolveLegacyMediaUploadService: async () => {
      count += 1;
      return service;
    },
  });
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, server, calls: () => count };
}

function headers(tenantId: string, role: string, userId = randomUUID()): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role };
}

async function call(base: string, method: string, path: string, head: Record<string, string>, body?: unknown) {
  const response = await fetch(`${base}${path}`, { method, headers: head, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, text, json: text ? JSON.parse(text) : undefined };
}

function routes(uploadId: string) {
  const checksum = createHash("sha256").update("p").digest("base64");
  return [
    { method: "POST", path: "/legacy-import/media-uploads", body: reserveBody(uploadId) },
    { method: "GET", path: `/legacy-import/media-uploads/${uploadId}` },
    { method: "POST", path: `/legacy-import/media-uploads/${uploadId}/parts/1/presign`, body: { checksum_sha256: checksum } },
    { method: "POST", path: `/legacy-import/media-uploads/${uploadId}/complete`, body: { parts: [{ part_number: 1, etag: '"abc"', checksum_sha256: checksum }] } },
    { method: "POST", path: `/legacy-import/media-uploads/${uploadId}/abort` },
  ];
}

function reserveBody(uploadId: string, clientActionId = randomUUID(), bytes = Buffer.from("x")) {
  return {
    upload_id: uploadId,
    client_action_id: clientActionId,
    import_batch_id: randomUUID(),
    expected_size_bytes: bytes.length,
    expected_sha256: createHash("sha256").update(bytes).digest("hex"),
    content_type: "application/octet-stream",
  };
}

// Resolvedor persistente com repositórios dublados (o mesmo cálculo de efetivo do banco: papéis + grants + born-block).
function persistentResolver(roleKeys: readonly string[], allowKeys: readonly string[], counter: { calls: number }) {
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => roleKeys.map((key) => ({ role: { id: `role-${key}`, key } })) },
    { listPermissionsByRoleId: async (id: string) => (ROLE_PERMISSIONS[id.replace(/^role-/, "") as Role] ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () => allowKeys.map((key) => ({
        effect: "allow" as const, starts_at: new Date("2026-01-01T00:00:00.000Z"), expires_at: null, revoked_at: null, permission: { key },
      })),
    },
  );
  return (input: { tenantId: string; userId: string }) => {
    counter.calls += 1;
    return service.resolveForActor(input);
  };
}

test("só tenant_admin alcança as 5 rotas de envio", async () => {
  const { service } = buildService();
  const harness = await appHarness(service);
  const tenantId = randomUUID();
  const uploadId = randomUUID();

  // Papéis proibidos (inclusive admins de plataforma e papel misto): 403 nas 5 rotas e o serviço nunca é resolvido.
  for (const role of ["manager", "finance", "operator", "auditor", "support", "super_admin", "platform_admin", "super_admin,tenant_admin", "platform_admin,tenant_admin"]) {
    for (const route of routes(uploadId)) {
      const reply = await call(harness.base, route.method, route.path, headers(tenantId, role), route.body);
      assert.equal(reply.status, 403, `${role} ${route.method} ${route.path} -> ${reply.text}`);
    }
  }
  // Sem credencial: 403 tenant_required (semântica de todas as rotas desta base); token inválido: 401.
  for (const route of routes(uploadId)) {
    assert.equal((await call(harness.base, route.method, route.path, { "content-type": "application/json" }, route.body)).status, 403);
    assert.equal((await call(harness.base, route.method, route.path, { "content-type": "application/json", authorization: "Bearer token-invalido" }, route.body)).status, 401);
  }
  assert.equal(harness.calls(), 0, "nenhum papel proibido chegou ao serviço");

  // tenant_admin cruza os portões nas 5 rotas (o serviço é resolvido em cada uma).
  const admin = headers(tenantId, "tenant_admin");
  const reserved = await call(harness.base, "POST", "/legacy-import/media-uploads", admin, reserveBody(uploadId));
  assert.equal(reserved.status, 200, reserved.text);
  assert.equal(reserved.json.data.status, "uploading");
  for (const route of routes(uploadId).slice(1)) {
    const reply = await call(harness.base, route.method, route.path, admin, route.body);
    assert.notEqual(reply.status, 403, `${route.method} ${route.path}`);
    assert.notEqual(reply.status, 401, `${route.method} ${route.path}`);
  }
  assert.equal(harness.calls(), 5, "tenant_admin chegou ao serviço nas 5 rotas");
});

test("grant individual allow não leva manager nem admin de plataforma às rotas de envio", async () => {
  for (const [roles, expected] of [
    [["manager"], 403],
    [["finance"], 403],
    [["super_admin", "tenant_admin"], 403],
    [["platform_admin", "tenant_admin"], 403],
    [["tenant_admin"], 200],
  ] as const) {
    const { service } = buildService();
    let reached = 0;
    const counter = { calls: 0 };
    const app = express();
    app.use(express.json());
    app.use(
      "/api/v1",
      attachAuthenticatedActor(),
      createLegacyMediaUploadRouter(async () => {
        reached += 1;
        return service;
      }, { resolveAuthorization: persistentResolver(roles, ["legacy_import:media_upload"], counter) }),
    );
    const base = `${await listen(app)}/api/v1`;
    // Ator por JWT (o caminho de produção): só assim o RBAC persistente — papéis + concessão individual — decide.
    const tenantId = randomUUID();
    const token = await signAccessToken({ user_id: randomUUID(), tenant_id: tenantId, email: "ator@example.test", roles: [...roles] });
    const reply = await call(base, "POST", "/legacy-import/media-uploads", { "content-type": "application/json", authorization: `Bearer ${token}` }, reserveBody(randomUUID()));
    assert.equal(reply.status, expected, `${roles.join("+")} com grant allow -> ${reply.text}`);
    assert.equal(counter.calls, 1, `${roles.join("+")}: a decisão passou pelo RBAC persistente`);
    assert.equal(reached, expected === 200 ? 1 : 0, `${roles.join("+")}: serviço ${expected === 200 ? "" : "não "}alcançado`);
  }
});

test("resposta e log do envio não carregam bucket, chave, storage id nem tenant", async () => {
  const logs: unknown[] = [];
  const { s3, service } = buildService((entry) => logs.push(entry));
  const harness = await appHarness(service);
  const tenantId = randomUUID();
  const uploadId = randomUUID();
  const clientActionId = randomUUID();
  const bytes = Buffer.from("arquivo-sintetico-da-virada-para-varredura");
  const admin = headers(tenantId, "tenant_admin");
  const bodies: string[] = [];

  const reserved = await call(harness.base, "POST", "/legacy-import/media-uploads", admin, reserveBody(uploadId, clientActionId, bytes));
  assert.equal(reserved.status, 200, reserved.text);
  bodies.push(reserved.text);
  const storageId = s3.commands.find((c) => c.name === "CreateMultipartUploadCommand") ? [...(s3 as any).uploads.keys()][0] as string : "";
  assert.ok(storageId.startsWith("mpu-rotas-"));
  const part = s3.putPart(storageId, 1, bytes);

  const presign = await call(harness.base, "POST", `/legacy-import/media-uploads/${uploadId}/parts/1/presign`, admin, { checksum_sha256: part.checksum });
  assert.equal(presign.status, 200, presign.text);
  assert.deepEqual(Object.keys(presign.json.data).sort(), ["completedAt", "completedParts", "expectedSizeBytes", "expiresAt", "partNumber", "status", "uploadId", "url"]);
  assert.match(presign.json.data.url, /X-Amz-Expires=3600/);
  // a URL só existe no campo `url` da resposta privada do presign
  bodies.push(JSON.stringify({ ...presign.json.data, url: "<url privada>" }));

  const status = await call(harness.base, "GET", `/legacy-import/media-uploads/${uploadId}`, admin);
  assert.equal(status.status, 200, status.text);
  assert.equal(status.json.data.completedParts.length, 1);
  bodies.push(status.text);

  const done = await call(harness.base, "POST", `/legacy-import/media-uploads/${uploadId}/complete`, admin, {
    parts: [{ part_number: 1, etag: part.etag, checksum_sha256: part.checksum }],
  });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.data.status, "ready");
  bodies.push(done.text);
  assert.equal((await call(harness.base, "POST", `/legacy-import/media-uploads/${uploadId}/abort`, admin)).status, 409);

  for (const body of bodies) {
    assert.deepEqual(Object.keys(JSON.parse(body).data ?? JSON.parse(body)).filter((key) => !["uploadId", "status", "partNumber", "url", "expiresAt", "completedParts", "expectedSizeBytes", "completedAt"].includes(key)), []);
  }
  const serialized = [...bodies, JSON.stringify(logs)];
  for (const forbidden of [BUCKET, "virada/", "legacy-media-uploads/", storageId, "mpu-rotas-", tenantId, clientActionId, "X-Amz-", "Signature", "storage_key", "storageKey", "storage_upload_id", "storageUploadId", "tenant_id", "tenantId", "client_action_id", "clientActionId"]) {
    for (const text of serialized) assert.equal(text.includes(forbidden), false, `${forbidden} vazou em ${text.slice(0, 200)}`);
  }
  assert.ok(logs.length >= 3);
  for (const entry of logs) {
    assert.deepEqual(Object.keys(entry as object).filter((key) => !["action", "status", "part_count", "size_bytes", "reason", "upload_id"].includes(key)), []);
  }
  // o corpo não aceita tenant, bucket, chave nem id do multipart
  for (const extra of [{ tenant_id: randomUUID() }, { bucket: "x" }, { storage_key: "x" }, { storage_upload_id: "x" }]) {
    const reply = await call(harness.base, "POST", "/legacy-import/media-uploads", admin, { ...reserveBody(randomUUID()), ...extra });
    assert.equal(reply.status, 400, JSON.stringify(extra));
  }
});

test("resolver padrão sem armazenamento configurado falha fechado com 503 antes de qualquer escrita", async () => {
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const base = `${await listen(app as unknown as express.Express)}/api/v1`;
  const reply = await call(base, "POST", "/legacy-import/media-uploads", headers(randomUUID(), "tenant_admin"), reserveBody(randomUUID()));
  assert.equal(reply.status, 503, reply.text);
  assert.equal(reply.json.error.reason, "upload_storage_unconfigured");
});
