import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { authorizedExit, judicialMandado } from "./helpers/exit-authorization.js";

// B-LEG-M01-01a (T-03) - a rota HTTP REAL da saida para outro destino: 401/403/404/201 e o DTO do ato
// com destino/data/motivo, sem os campos sensiveis do ato judicial (a fila R/O e da fatia 01b).

function seededProcess(tenantId: string, id: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id,
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 60_000),
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test("T-03/T-13: a rota de saida para outro destino exige contexto/permissao e devolve o ato pelo DTO allowlist", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();
    getMemoryImpoundRepositoryForTests().seedProcessForTests(seededProcess(seed.tenantA.id, processId));

    const semNada = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, { method: "POST", body: exitBody() });
    assert.equal(semNada.status, 403, "sem contexto nao passa do middleware");
    assert.equal(semNada.body.error.reason, "tenant_required");

    const semPermissao = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read"]),
      body: exitBody(),
    });
    assert.equal(semPermissao.status, 403, "sem impound:transition a rota recusa");
    assert.equal(semPermissao.body.error.reason, "permission_required");

    const criada = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:approve"]),
      body: exitBody({ destination_type: "THEFT_REPORT", destination_ref: "BO-2026-0001", ...(await authorizedExit({ tenantId: seed.tenantA.id }, processId, undefined, "POLICE_REPORT")) }),
    });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    assert.equal(criada.body.data.kind, "OTHER_DESTINATION");
    assert.equal(criada.body.data.destinationType, "THEFT_REPORT");
    assert.equal(criada.body.data.processId, processId);
    assert.equal(criada.body.data.destinationRef, "BO-2026-0001");
    assert.equal(typeof criada.body.data.exitAt, "string");
    assert.equal(criada.body.data.authorizationDocumentKind, "POLICE_REPORT");

    // par positivo: quem tem charging:read na mesma rota continua vendo o valor
    const processIdVisivel = randomUUID();
    const visivelDoc = await seedJudicialReadyProcess(seed.tenantA.id, processIdVisivel);
    const comValor = await requestJson(baseUrl, `/api/v1/impound-processes/${processIdVisivel}/judicial-exit`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:process", "charging:read"]),
      body: judicialBody({ document_id: visivelDoc }),
    });
    assert.equal(comValor.status, 201, JSON.stringify(comValor.body));
    assert.equal(comValor.body.data.debtOpenAmount, "150.00");
    assert.equal("reason" in criada.body.data, true, "motivo e permitido no DTO nao-publico da acao");
    assert.equal("courtCaseNumber" in criada.body.data, false, "detalhe 01a nao inventa campo judicial");

    const cross = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.adminB, "tenant_admin", ["impound:read", "impound:transition"]),
      body: exitBody(),
    });
    assert.equal(cross.status, 404, "outra organizacao nao enxerga o processo");
    assert.equal(cross.body.error.reason, "not_found");
  });
});

test("T-03: a rota valida o corpo e a troca de patio exige documento", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();
    getMemoryImpoundRepositoryForTests().seedProcessForTests(seededProcess(seed.tenantA.id, processId));

    const semCorpo = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:approve"]),
      body: {},
    });
    assert.equal(semCorpo.status, 400, JSON.stringify(semCorpo.body));
    assert.equal(semCorpo.body.error.reason, "invalid_destination_type");

    const semVaga = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:approve"]),
      body: exitBody({ destination_type: "SAME_TENANT_YARD", document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-1" }),
    });
    assert.equal(semVaga.status, 422, JSON.stringify(semVaga.body));
    assert.equal(semVaga.body.error.reason, "release_document_required");
  });
});

// B-LEG-M01-01b (T-03) — processo ACTIVE_CUSTODY com débito apurado (encargo manual exigível, sem diária em
// aberto): a rota judicial chega ao 201 e o detalhe autorizado preserva a referência da ordem.
async function seedJudicialReadyProcess(tenantId: string, id: string): Promise<string> {
  getMemoryImpoundRepositoryForTests().seedProcessForTests(seededProcess(tenantId, id));
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId: id,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    occurredAt: new Date(),
  });
  return (await judicialMandado({ tenantId }, id)).document_id;
}

function judicialBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    court_case_number: "0001234-56.2026.8.26.0100",
    court_name: "1a Vara Civel",
    officer_name: "Oficial de Justica",
    officer_functional_id: "FUNC-123",
    order_reference: "Oficio 123/2026",
    exit_at: new Date().toISOString(),
    ...overrides,
  };
}

test("T-03: a rota judicial exige permissao, valida o corpo, isola tenant e devolve o detalhe com a referencia judicial", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();
    const docId = await seedJudicialReadyProcess(seed.tenantA.id, processId);
    const writeHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:process"]);

    const semPermissao = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/judicial-exit`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read"]),
      body: judicialBody(),
    });
    assert.equal(semPermissao.status, 403, JSON.stringify(semPermissao.body));
    assert.equal(semPermissao.body.error.reason, "permission_required");

    const path = `/api/v1/impound-processes/${processId}/judicial-exit`;
    for (const field of ["court_case_number", "court_name", "officer_name", "officer_functional_id", "order_reference", "exit_at"]) {
      const response = await requestJson(baseUrl, path, {
        method: "POST",
        headers: writeHeaders,
        body: judicialBody({ document_id: docId, [field]: undefined }),
      });
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(response.body.error.reason, "required_field", field);
      assert.equal(response.body.error.field, field);
    }

    const semMandado = await requestJson(baseUrl, path, {
      method: "POST",
      headers: writeHeaders,
      body: judicialBody(),
    });
    assert.equal(semMandado.status, 422, JSON.stringify(semMandado.body));
    assert.equal(semMandado.body.error.reason, "judicial_order_document_required");

    const cross = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/judicial-exit`, {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.adminB, "tenant_admin", ["impound:read", "impound:transition", "release:process"]),
      body: judicialBody(),
    });
    assert.equal(cross.status, 404, JSON.stringify(cross.body));
    assert.equal(cross.body.error.reason, "not_found");

    const criada = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/judicial-exit`, {
      method: "POST",
      headers: writeHeaders,
      body: judicialBody({ document_id: docId }),
    });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    assert.equal(criada.body.data.kind, "JUDICIAL");
    assert.equal(criada.body.data.processId, processId);
    assert.equal(criada.body.data.courtCaseNumber, "0001234-56.2026.8.26.0100");
    assert.equal(criada.body.data.courtName, "1a Vara Civel");
    assert.equal(criada.body.data.orderReference, "Oficio 123/2026");
    // sem charging:read o valor do debito nao sai (B-GRV-VALOR-SEM-PERMISSAO); o campo segue presente, como null
    assert.equal(criada.body.data.debtOpenAmount, null);
    assert.equal(typeof criada.body.data.exitAt, "string");
  });
});

test("T-03: GET da fila O exige a chave de operacao impound:read_judicial_removals (M7 morre aqui)", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const semChave = await requestJson(baseUrl, "/api/v1/impound-processes?queue=judicial", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:transition", "release:process"]),
    });
    assert.equal(semChave.status, 403, JSON.stringify(semChave.body));
    assert.equal(semChave.body.error.reason, "permission_required");

    const comChave = await requestJson(baseUrl, "/api/v1/impound-processes?queue=judicial", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:read_judicial_removals"]),
    });
    assert.equal(comChave.status, 200, JSON.stringify(comChave.body));

    const filaR = await requestJson(baseUrl, "/api/v1/impound-processes?queue=other_destinations", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["impound:read", "impound:read_other_destinations"]),
    });
    assert.equal(filaR.status, 200, JSON.stringify(filaR.body));
  });
});

function exitBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    destination_type: "OTHER",
    exit_at: new Date().toISOString(),
    reason: "Motivo de teste da rota",
    ...overrides,
  };
}

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
};

type ExitApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withImpoundExitApi(callback: (context: ExitApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Impound Exit A" });
  const tenantB = service.createTenant({ name: "Tenant Impound Exit B" });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "impound-exit-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Admin B", email: "impound-exit-admin-b@example.com", roles: ["tenant_admin"] });
  return { tenantA, tenantB, adminA, adminB };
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
