import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import test, { after, before, mock } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { abrirArnesDoGate, type ArnesDoGate } from "./helpers/san3-18-gate.js";

const path = "/api/v1/external-consultation-credentials";
const partner = { partnerName: "Parceiro sintético", partnerCnpj: "01.020.304/0001-83" };
let app: ArnesDoGate;
let tenantId: string;
let admin: string;
let routeLogs: string[] | undefined;

before(async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "warn";
  await import("../src/config/env.js");
  const write = process.stdout.write.bind(process.stdout);
  mock.method(process.stdout, "write", (...args: Parameters<typeof write>) => {
    if (!routeLogs) return write(...args);
    routeLogs.push(String(args[0]));
    return true;
  });
  app = await abrirArnesDoGate();
  ({ id: tenantId } = app.criarOrganizacao(["patios"]));
  const { id: userId, email } = app.criarUsuario(tenantId, ["tenant_admin"]);
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  admin = await app.token({ tenantId, userId, email, roles: ["tenant_admin"] });
});
after(async () => {
  mock.restoreAll();
  await app?.fechar();
});

async function issue(body: unknown) {
  const response = await fetch(app.baseUrl + path, {
    method: "POST",
    headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
}

test("T-1 emissão entrega a chave uma vez, normaliza o CNPJ e não expõe campos internos", async () => {
  const issued = await issue(partner);
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  assert.equal(issued.cache, "no-store");
  const { accessKey, ...credential } = issued.body.data;
  const [id, secret] = accessKey.split(".");
  assert.equal(id, credential.id);
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(credential.partnerCnpj, "01020304000183");
  assert.equal(credential.status, "Ativa");
  assert.deepEqual(Object.keys(credential).sort(), ["createdAt", "id", "partnerCnpj", "partnerName", "revokeReason", "revokedAt", "status"]);

  const listed = await app.chamar("GET", path, { token: admin });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.data, [credential]);
  const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
  for (const sensitive of [secret, hashOpaqueValue(secret)]) {
    assert.equal(JSON.stringify(listed.body).includes(sensitive), false);
  }

  const duplicate = await issue({ ...partner, partnerCnpj: "01020304000183" });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error.reason, "external_credential_already_active");
  const revoked = await app.chamar("POST", `${path}/${id}/revoke`, { token: admin, body: { reason: "Contrato encerrado" } });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.data.status, "Cancelada");
  assert.equal(revoked.body.data.revokeReason, "Contrato encerrado");
  const again = await app.chamar("POST", `${path}/${id}/revoke`, { token: admin, body: { reason: "Outro motivo" } });
  assert.equal(again.status, 409);
  assert.equal((await issue({ ...partner, partnerCnpj: "01020304000183" })).status, 201);
});

test("T-1b corpos fechados, nome, CNPJ e motivo obrigatórios", async () => {
  for (const body of [
    { ...partner, partnerCnpj: "01.020.304/0001-00" },
    { ...partner, partnerCnpj: "abc01020304000183" },
    { ...partner, partnerName: "   " },
    { ...partner, tenantId: randomUUID() },
    [],
  ]) assert.equal((await issue(body)).status, 400);

  for (const body of [{}, { reason: " " }, { reason: "Motivo", revokedAt: new Date() }]) {
    const revoked = await app.chamar("POST", `${path}/${randomUUID()}/revoke`, { token: admin, body });
    assert.equal(revoked.status, 400);
  }
});

test("T-3a cinco perfis sem alcance ou papel recebem 403 nas três rotas", async () => {
  const existing = await issue({ ...partner, partnerCnpj: "01.020.304/0002-64" });
  assert.equal(existing.status, 201, JSON.stringify(existing.body));
  const id = existing.body.data.id;
  for (const role of ["tenant_admin", "manager", "operator", "finance", "platform_admin"]) {
    const organization = role === "platform_admin" ? "platform" : tenantId;
    const who = role === "platform_admin" ? { id: randomUUID(), email: "platform@example.com" } : app.criarUsuario(tenantId, [role]);
    if (role === "tenant_admin") {
      const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
      await getMemoryUserAccessScopeStoreForTests().replace({
        tenantId, userId: who.id, actorUserId: who.id, scopes: [{ scopeType: "YARD", resourceId: randomUUID() }],
      });
    }
    const token = await app.token({ tenantId: organization, userId: who.id, email: who.email, roles: [role] });
    for (const [method, endpoint, body] of [
      ["GET", path, undefined],
      ["POST", path, { ...partner, partnerCnpj: "01.020.304/0003-45" }],
      ["POST", `${path}/${id}/revoke`, { reason: "Motivo" }],
    ] as const) {
      const response = await app.chamar(method, endpoint, { token, body });
      assert.equal(response.status, 403, `${role} ${method} ${response.reason}`);
      if (role === "tenant_admin") assert.equal(response.reason, "org_wide_required");
    }
  }
});

test("T-3b falha na leitura do alcance retorna 503 sem operação no repositório", async (t) => {
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const created = await issue({ ...partner, partnerCnpj: "01.020.304/0003-45" });
  assert.equal(created.status, 201);
  const initial = await app.chamar("GET", path, { token: admin });
  assert.equal(initial.status, 200);
  const credential = created.body.data;
  assert.ok(credential);

  const { InMemoryExternalCredentialRepository } = await import("../src/modules/external-vehicle-status/external-credential.repository.js");
  const repository = InMemoryExternalCredentialRepository.prototype;
  const calls = [t.mock.method(repository, "list"), t.mock.method(repository, "create"), t.mock.method(repository, "revoke")];
  const scope = t.mock.method(getMemoryUserAccessScopeStoreForTests(), "listByUserForTenant", async () => {
    throw new Error("Leitura indisponível");
  });
  try {
    for (const [method, endpoint, body] of [
      ["GET", path, undefined],
      ["POST", path, { ...partner, partnerCnpj: "01.020.304/0002-64" }],
      ["POST", `${path}/${credential.id}/revoke`, { reason: "Motivo" }],
    ] as const) {
      const response = await app.chamar(method, endpoint, { token: admin, body });
      assert.deepEqual([response.status, response.reason], [503, "scope_reader_unavailable"]);
    }
    assert.equal(scope.mock.callCount(), 3);
    for (const call of calls) assert.equal(call.mock.callCount(), 0);
  } finally {
    scope.mock.restore();
    for (const call of calls) call.mock.restore();
  }
  assert.deepEqual((await app.chamar("GET", path, { token: admin })).body, initial.body);
});

test("T-1c o serializador HTTP registra o pedido sem o segredo, o hash ou a resposta", async () => {
  const [{ default: express }, { createHttpLogger }, { attachAuthenticatedActor }, { hashOpaqueValue }, { createExternalCredentialRouter }] =
    await Promise.all([
      import("express"),
      import("../src/infra/logging/logger.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/account-security.crypto.js"),
      import("../src/modules/external-vehicle-status/index.js"),
    ]);
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, done) { lines.push(String(chunk)); done(); },
  });
  const logged = express();
  logged.use(express.json(), createHttpLogger({}, { destination, level: "info" }));
  logged.use("/api/v1", attachAuthenticatedActor(), createExternalCredentialRouter());
  const server = logged.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
      body: JSON.stringify({ ...partner, partnerCnpj: "01.020.304/0004-26" }),
    });
    assert.equal(response.status, 201);
    const { data } = await response.json();
    const secret = (data.accessKey as string).split(".")[1]!;
    const httpLog = lines.map((line) => JSON.parse(line)).find((line) => line.req?.path === path && line.res?.statusCode === 201);
    assert.ok(httpLog);
    const recorded = JSON.stringify(httpLog);
    for (const sensitive of [secret, hashOpaqueValue(secret), "accessKey", "partnerCnpj"]) {
      assert.equal(recorded.includes(sensitive), false);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("T-1d erro ao gravar credencial não expõe o hash no log nem na resposta", async () => {
  const { default: express } = await import("express");
  const { createHttpLogger } = await import("../src/infra/logging/logger.js");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const { PrismaExternalCredentialRepository } = await import("../src/modules/external-vehicle-status/external-credential.repository.js");
  const { ExternalCredentialService } = await import("../src/modules/external-vehicle-status/external-credential.service.js");
  const { createExternalCredentialRouter } = await import("../src/modules/external-vehicle-status/index.js");
  const lines: string[] = [];
  let digest: string | undefined;
  const tx = {
    $executeRaw: async () => 1,
    externalConsultationCredential: {
      async create({ data }: { data: { secret_hash: string } }) {
        digest = data.secret_hash;
        throw Object.assign(new Error(`Falha sintética de escrita, valor: ${digest}`), { code: "P2000" });
      },
    },
  };
  const db = { $transaction: async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx) } as unknown as PrismaClient;
  const service = new ExternalCredentialService(new PrismaExternalCredentialRepository(db));
  const destination = new Writable({
    write(chunk, _encoding, done) { lines.push(String(chunk)); done(); },
  });
  const logged = express();
  logged.use(express.json(), createHttpLogger({}, { destination, level: "info" }));
  logged.use("/api/v1", attachAuthenticatedActor(), createExternalCredentialRouter(async () => service));
  const server = logged.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    routeLogs = lines;
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
      body: JSON.stringify(partner),
    });
    const body = await response.text();
    assert.ok(digest, "a escrita do Prisma recebeu o hash");
    assert.ok(lines.some((line) => line.startsWith("{") && JSON.parse(line).res?.statusCode === 400), "o logger registrou o pedido");
    assert.equal(lines.join("").includes(digest), false, "hash da credencial no log");
    assert.equal(body.includes(digest), false, "hash da credencial na resposta");
    assert.deepEqual([response.status, JSON.parse(body).error.reason], [400, "invalid_request"]);
  } finally {
    routeLogs = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
