import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M01-07 (conserto V2) — as 7 rotas de documento/QR são atravessadas de ponta a ponta no app REAL
// (memória): 401 (token inválido), 403 (tenant/role/permissão), happy path de cada rota e cross-tenant 404.
// Antes do conserto, NENHUM teste do bloco tocava as rotas (só o serviço).

test("rotas de documento exigem autenticação, contexto e permissão (401/403)", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();

    const semNada = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`);
    assert.equal(semNada.status, 403);
    assert.equal(semNada.body.error.reason, "tenant_required");

    const tokenInvalido = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      headers: { authorization: "Bearer invalido" },
    });
    assert.equal(tokenInvalido.status, 401);
    assert.equal(tokenInvalido.body.error.code, "INVALID_TOKEN");

    // GET exige impound:read — tenant_admin estreitado ao perm set sem impound:read é recusado.
    const semPermissao = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
    });
    assert.equal(semPermissao.status, 403);
    assert.equal(semPermissao.body.error.reason, "permission_required");

    const criarSemPermissao = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: { documentType: "RELEASE_RECEIPT", title: "Termo de liberação" },
    });
    assert.equal(criarSemPermissao.status, 403);
    assert.equal(criarSemPermissao.body.error.reason, "permission_required");
  });
});

test("rotas de documento: 403 por permissão em cada rota (cada gate no lugar certo)", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();
    const documentId = randomUUID();
    const semLeitura = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]);
    const soLeitura = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read"]);

    // Rotas de LEITURA (impound:read): ator só com release:process é recusado.
    const ler = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}`, { headers: semLeitura });
    assert.equal(ler.status, 403);
    assert.equal(ler.body.error.reason, "permission_required");

    const versoes = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}/versions`, { headers: semLeitura });
    assert.equal(versoes.status, 403);
    assert.equal(versoes.body.error.reason, "permission_required");

    const qr = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/qr-label`, { headers: semLeitura });
    assert.equal(qr.status, 403);
    assert.equal(qr.body.error.reason, "permission_required");

    const resolver = await requestJson(baseUrl, `/api/v1/impound-qr/qualquer`, { headers: semLeitura });
    assert.equal(resolver.status, 403);
    assert.equal(resolver.body.error.reason, "permission_required");

    // Rota de ESCRITA (release:process): ator só com impound:read é recusado. Se POST /versions fosse
    // rebaixado para impound:read, este ator passaria e o 403 sumiria — o teste fica vermelho.
    const versionar = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}/versions`, {
      method: "POST",
      headers: soLeitura,
      body: { reason: "Correção de grafia" },
    });
    assert.equal(versionar.status, 403);
    assert.equal(versionar.body.error.reason, "permission_required");
  });
});

test("rota QR de emissão exige impound:read independentemente", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, `/api/v1/impound-processes/${randomUUID()}/qr-label`, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
    });
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "permission_required");
  });
});

test("rota QR de resolução exige impound:read independentemente", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/impound-qr/qualquer", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
    });
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "permission_required");
  });
});

test("rotas de documento: fluxo feliz das 7 rotas e cross-tenant 404", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed, registerProcess, registerRelease }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const listar = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      headers: authHeaders(seed.tenantA, seed.adminA),
    });
    assert.equal(listar.status, 200);
    assert.equal(listar.body.items.length, 0);

    const criar = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA),
      body: { documentType: "RELEASE_RECEIPT", title: "Termo de liberação", payload: { recipientName: "INJETADO", settledTotal: "0.01" } },
    });
    assert.equal(criar.status, 201);
    assert.equal(criar.body.data.documentType, "RELEASE_RECEIPT");
    assert.equal(criar.body.data.documentTypeLabel, "Termo de liberação");
    assert.equal(criar.body.data.payload.recipientName, "MARIA SOUZA");
    assert.equal(criar.body.data.payload.settledTotal, "120.50");
    const documentId = criar.body.data.documentId as string;

    const ler = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}`, {
      headers: authHeaders(seed.tenantA, seed.adminA),
    });
    assert.equal(ler.status, 200);
    assert.equal(ler.body.data.id, criar.body.data.id);

    const versoes = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}/versions`, {
      headers: authHeaders(seed.tenantA, seed.adminA),
    });
    assert.equal(versoes.status, 200);
    assert.equal(versoes.body.versions.length, 1);

    const versionar = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/${documentId}/versions`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA),
      body: { reason: "Correção de grafia" },
    });
    assert.equal(versionar.status, 201);
    assert.equal(versionar.body.data.version, 2);

    const qr = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/qr-label`, {
      headers: authHeaders(seed.tenantA, seed.adminA),
    });
    assert.equal(qr.status, 200);
    assert.match(qr.body.data.code, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const resolver = await requestJson(baseUrl, `/api/v1/impound-qr/${qr.body.data.code}`, {
      headers: authHeaders(seed.tenantA, seed.adminA),
    });
    assert.equal(resolver.status, 200);
    assert.equal(resolver.body.data.processId, processId);

    // Cross-tenant: o processo de A não existe para B → 404 (nunca vaza existência).
    const cross = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      headers: authHeaders(seed.tenantB, seed.adminB),
    });
    assert.equal(cross.status, 404);
    assert.equal(cross.body.error.reason, "process_not_found");
  });
});

test("rotas de documento: criar termo SEM liberação é 409 process_not_released (V1 na rota)", async () => {
  await withImpoundDocumentApi(async ({ baseUrl, seed, registerProcess }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);

    const criar = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA),
      body: { documentType: "RELEASE_RECEIPT", title: "Termo de liberação" },
    });
    assert.equal(criar.status, 409);
    assert.equal(criar.body.error.reason, "process_not_released");
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
  readonly operatorA: User;
};

type ImpoundDocumentApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly registerProcess: (tenantId: string, processId: string) => void;
  readonly registerRelease: (tenantId: string, processId: string) => void;
};

async function withImpoundDocumentApi(callback: (context: ImpoundDocumentApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { createApp },
    { getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/impound/impound.document.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetImpoundDocumentRuntimeForTests();
  const repository = getMemoryImpoundDocumentRepositoryForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  // O alcance em memória é o mesmo cadastro das outras rotas: sem ele, a pessoa não enxerga processo nenhum.
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  for (const user of [seed.adminA, seed.adminB]) {
    await getMemoryUserAccessScopeStoreForTests().replace({
      tenantId: user.tenantId, userId: user.id, actorUserId: user.id,
      scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
    });
  }
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({
      baseUrl,
      seed,
      registerProcess: (tenantId, processId) => repository.registerProcessForTests(tenantId, processId),
      registerRelease: (tenantId, processId) =>
        repository.registerCompletedReleaseForTests(tenantId, processId, {
          recipientName: "MARIA SOUZA",
          releasedAt: new Date("2026-11-29T10:00:00.000Z"),
          settledTotal: "120.50",
        }),
    });
  } finally {
    await closeServer(server);
    resetImpoundDocumentRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Impound Docs A" });
  const tenantB = service.createTenant({ name: "Tenant Impound Docs B" });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "impound-docs-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Admin B", email: "impound-docs-admin-b@example.com", roles: ["tenant_admin"] });
  const operatorA = service.createUser({ tenantId: tenantA.id, name: "Operator A", email: "impound-docs-operator-a@example.com", roles: ["operator"] });

  return { tenantA, tenantB, adminA, adminB, operatorA };
}

function authHeaders(tenant: Tenant, user: User, role = "tenant_admin", permissions?: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
