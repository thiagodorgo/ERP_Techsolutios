import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { authorizedExit, judicialMandado } from "./helpers/exit-authorization.js";

// B-LEG-M01-01a (T-09) - a ROTA de saida para outro destino recusa perfis sem impound:transition e deny
// individual. A autenticacao local (dev) usa os mesmos headers que as rotas exigem; a FONTE da autoridade
// continua sendo o servico/repositorio (T-10/T-12 fazem a contraprova de tenant/RLS no banco).

function buildProcess(tenantId: string, id: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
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

test("T-09: perfis auditor/support e deny individual nao executam a saida; manager executa", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processA = randomUUID();
    const processB = randomUUID();
    const processC = randomUUID();
    const processD = randomUUID();
    const repo = getMemoryImpoundRepositoryForTests();
    for (const [tenantId, processId] of [[seed.tenantA.id, processA], [seed.tenantA.id, processB], [seed.tenantA.id, processC], [seed.tenantA.id, processD]]) {
      repo.seedProcessForTests(buildProcess(tenantId!, processId));
    }

    const document = await authorizedExit({ tenantId: seed.tenantA.id }, processD);
    const route = (processId: string, headers: Record<string, string>) =>
      requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, { method: "POST", headers, body: { ...exitBody(), ...document } });

    const auditor = await route(processA, authHeaders(seed.tenantA, seed.auditorA, "auditor"));
    assert.equal(auditor.status, 403, JSON.stringify(auditor.body));
    assert.equal(auditor.body.error.reason, "permission_required");

    const support = await route(processB, authHeaders(seed.tenantA, seed.supportA, "support"));
    assert.equal(support.status, 403, JSON.stringify(support.body));
    assert.equal(support.body.error.reason, "permission_required");

    const deny = await route(processC, {
      "x-tenant-id": seed.tenantA.id,
      "x-user-id": seed.operatorA.id,
      "x-role": "operator",
      "x-permissions": "",
    });
    assert.equal(deny.status, 403, JSON.stringify(deny.body));
    assert.equal(deny.body.error.reason, "permission_required");

    const manager = await route(processD, authHeaders(seed.tenantA, seed.managerA, "manager"));
    assert.equal(manager.status, 201, JSON.stringify(manager.body));
    assert.equal(manager.body.data.kind, "OTHER_DESTINATION");
  });
});

// B-LEG-M01-01b (T-09) — a rota judicial dedicada exige impound:transition + release:process. auditor/support e
// deny individual recusam (403); manager passa do portão de permissão e chega ao serviço (sem débito apurado →
// 409 charges_missing, NÃO 403). A fonte da autoridade segue sendo o serviço/repositório (T-10 no banco).
test("T-09: perfis auditor/support e deny individual nao executam a saida judicial; manager passa do portão", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processA = randomUUID();
    const processB = randomUUID();
    const processC = randomUUID();
    const processD = randomUUID();
    const repo = getMemoryImpoundRepositoryForTests();
    for (const processId of [processA, processB, processC, processD]) {
      repo.seedProcessForTests(buildProcess(seed.tenantA.id, processId));
    }

    const route = (processId: string, headers: Record<string, string>, documentId?: string) =>
      requestJson(baseUrl, `/api/v1/impound-processes/${processId}/judicial-exit`, { method: "POST", headers, body: judicialBody(documentId) });

    const auditor = await route(processA, authHeaders(seed.tenantA, seed.auditorA, "auditor"));
    assert.equal(auditor.status, 403, JSON.stringify(auditor.body));
    assert.equal(auditor.body.error.reason, "permission_required");

    const support = await route(processB, authHeaders(seed.tenantA, seed.supportA, "support"));
    assert.equal(support.status, 403, JSON.stringify(support.body));
    assert.equal(support.body.error.reason, "permission_required");

    const deny = await route(processC, {
      "x-tenant-id": seed.tenantA.id,
      "x-user-id": seed.operatorA.id,
      "x-role": "operator",
      "x-permissions": "",
    });
    assert.equal(deny.status, 403, JSON.stringify(deny.body));
    assert.equal(deny.body.error.reason, "permission_required");

    const managerDoc = await judicialMandado({ tenantId: seed.tenantA.id }, processD);
    const manager = await route(processD, authHeaders(seed.tenantA, seed.managerA, "manager"), managerDoc.document_id);
    assert.notEqual(manager.status, 403, "manager tem impound:transition + release:process; nao pode ser 403");
    assert.equal(manager.status, 409, JSON.stringify(manager.body));
    assert.equal(manager.body.error.reason, "no_charges_posted");
  });
});

// B-LEG-M01-01b (T-25 / EM-3c) — a chave de TELA (screen:patios.judicialRemovals) NÃO basta para ler a fila O.
// legacy_consultation herda a chave de tela (injeção dos principais) mas NÃO a de operação
// (impound:read_judicial_removals): GET ?queue=judicial → 403. O operador de pátio (YARD_WORK) tem a de operação
// → 200. O backend é a autoridade; a tela só habilita menu/rota.
test("T-25: legacy_consultation tem a chave de tela mas nao a de operacao -> GET fila O = 403; operador de patio = 200", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const consultJudicial = await requestJson(baseUrl, "/api/v1/impound-processes?queue=judicial", {
      headers: { ...authHeaders(seed.tenantA, seed.consultationA, "legacy_consultation"), "x-screen-path": "/patios/ordens-judiciais" },
    });
    assert.equal(consultJudicial.status, 403, JSON.stringify(consultJudicial.body));
    assert.equal(consultJudicial.body.error.reason, "permission_required");

    const consultOther = await requestJson(baseUrl, "/api/v1/impound-processes?queue=other_destinations", {
      headers: { ...authHeaders(seed.tenantA, seed.consultationA, "legacy_consultation"), "x-screen-path": "/patios/outros-destinos" },
    });
    assert.equal(consultOther.status, 403, JSON.stringify(consultOther.body));
    assert.equal(consultOther.body.error.reason, "permission_required");

    const yardJudicial = await requestJson(baseUrl, "/api/v1/impound-processes?queue=judicial", {
      headers: { ...authHeaders(seed.tenantA, seed.yardOperatorA, "legacy_yard_operator"), "x-screen-path": "/patios/ordens-judiciais" },
    });
    assert.equal(yardJudicial.status, 200, JSON.stringify(yardJudicial.body));
  });
});

test("T-B2-03: rota real de agregados exige a permissão exata da fila", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const processId = randomUUID();
    const now = new Date();
    const repo = getMemoryImpoundRepositoryForTests();
    repo.seedProcessForTests(buildProcess(seed.tenantA.id, processId, { status: "RELEASED_BY_COURT", enteredAt: new Date(now.getTime() - 12 * 86_400_000) }));
    repo.seedProcessExitForTests({
      id: randomUUID(), tenantId: seed.tenantA.id, processId, kind: "JUDICIAL", destinationType: "AUTHORITY",
      destinationLabel: "Órgão público", exitAt: now, recordedAt: now, courtCaseNumber: "0001", courtName: "1ª Vara", createdAt: now,
    });
    const denied = await requestJson(baseUrl, "/api/v1/impound-processes/exit-aggregates?queue=judicial", {
      headers: { ...authHeaders(seed.tenantA, seed.consultationA, "legacy_consultation"), "x-screen-path": "/patios/ordens-judiciais" },
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));

    const allowed = await requestJson(baseUrl, "/api/v1/impound-processes/exit-aggregates?queue=judicial", {
      headers: { ...authHeaders(seed.tenantA, seed.yardOperatorA, "legacy_yard_operator"), "x-screen-path": "/patios/ordens-judiciais" },
    });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.total, 1);
  });
});

test("T-B2-03b: agregado mantém a permissão da fila e isola os números por organização", async () => {
  await withImpoundExitApi(async ({ baseUrl, seed }) => {
    const repo = getMemoryImpoundRepositoryForTests();
    const seedOtherDestination = (tenantId: string, count: number) => {
      for (let index = 0; index < count; index += 1) {
        const processId = randomUUID();
        const exitAt = new Date(`2026-12-${String(10 + index).padStart(2, "0")}T12:00:00Z`);
        repo.seedProcessForTests(buildProcess(tenantId, processId, {
          status: "TRANSFERRED_OUT",
          enteredAt: new Date(exitAt.getTime() - 12 * 86_400_000),
        }));
        repo.seedProcessExitForTests({
          id: randomUUID(), tenantId, processId, kind: "OTHER_DESTINATION", destinationType: "OTHER",
          destinationLabel: "Outro destino", exitAt, recordedAt: exitAt, createdAt: exitAt,
        });
      }
    };
    seedOtherDestination(seed.tenantA.id, 1);
    seedOtherDestination(seed.tenantB.id, 2);

    const otherOnlyPermissions = [
      "impound:read",
      "impound:read_other_destinations",
      "screen:patios.otherDestinations",
      "screen:patios.judicialRemovals",
    ];
    const tenantAHeaders = authHeaders(seed.tenantA, seed.yardOperatorA, "legacy_yard_operator", otherOnlyPermissions);
    const service = new ImpoundService(repo);
    await assert.rejects(
      () => service.exitAggregates({
        tenantId: seed.tenantA.id,
        userId: seed.yardOperatorA.id,
        roles: ["legacy_yard_operator"],
        permissions: otherOnlyPermissions,
      }, { queue: "judicial" }),
      (error: any) => error.reason === "judicial_queue_forbidden",
    );
    const deniedJudicial = await requestJson(baseUrl, "/api/v1/impound-processes/exit-aggregates?queue=judicial", {
      headers: { ...tenantAHeaders, "x-screen-path": "/patios/ordens-judiciais" },
    });
    assert.equal(deniedJudicial.status, 403, JSON.stringify(deniedJudicial.body));
    assert.equal(deniedJudicial.body.error.reason, "permission_required");

    const tenantAResult = await requestJson(baseUrl, "/api/v1/impound-processes/exit-aggregates?queue=other_destinations", {
      headers: { ...tenantAHeaders, "x-screen-path": "/patios/outros-destinos" },
    });
    assert.equal(tenantAResult.status, 200, JSON.stringify(tenantAResult.body));
    assert.equal(tenantAResult.body.total, 1);

    const tenantBHeaders = authHeaders(seed.tenantB, seed.yardOperatorB, "legacy_yard_operator", otherOnlyPermissions);
    const tenantBResult = await requestJson(baseUrl, "/api/v1/impound-processes/exit-aggregates?queue=other_destinations", {
      headers: { ...tenantBHeaders, "x-screen-path": "/patios/outros-destinos" },
    });
    assert.equal(tenantBResult.status, 200, JSON.stringify(tenantBResult.body));
    assert.equal(tenantBResult.body.total, 2);
  });
});

function judicialBody(documentId?: string): Record<string, unknown> {
  return {
    court_case_number: "0001234-56.2026.8.26.0100",
    court_name: "1a Vara Civel",
    officer_name: "Oficial de Justica",
    officer_functional_id: "FUNC-123",
    order_reference: "Oficio 123/2026",
    ...(documentId ? { document_id: documentId } : {}),
    exit_at: new Date().toISOString(),
  };
}

function exitBody(): Record<string, unknown> {
  return { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Motivo de teste de permissao" };
}

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly auditorA: User;
  readonly supportA: User;
  readonly operatorA: User;
  readonly managerA: User;
  readonly consultationA: User;
  readonly yardOperatorA: User;
  readonly yardOperatorB: User;
};

type ExitApiContext = { readonly baseUrl: string; readonly seed: SeedData };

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
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Impound Exit Perm A" });
  const tenantB = service.createTenant({ name: "Tenant Impound Exit Perm B" });
  const auditorA = service.createUser({ tenantId: tenantA.id, name: "Auditor A", email: "impound-exit-auditor-a@example.com", roles: ["auditor"] });
  const supportA = service.createUser({ tenantId: tenantA.id, name: "Support A", email: "impound-exit-support-a@example.com", roles: ["support"] });
  const operatorA = service.createUser({ tenantId: tenantA.id, name: "Operator A", email: "impound-exit-operator-a@example.com", roles: ["operator"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "impound-exit-manager-a@example.com", roles: ["manager"] });
  const consultationA = service.createUser({ tenantId: tenantA.id, name: "Consultation A", email: "impound-exit-consultation-a@example.com", roles: ["legacy_consultation"] });
  const yardOperatorA = service.createUser({ tenantId: tenantA.id, name: "Yard Operator A", email: "impound-exit-yard-operator-a@example.com", roles: ["legacy_yard_operator"] });
  const yardOperatorB = service.createUser({ tenantId: tenantB.id, name: "Yard Operator B", email: "impound-exit-yard-operator-b@example.com", roles: ["legacy_yard_operator"] });
  return { tenantA, tenantB, auditorA, supportA, operatorA, managerA, consultationA, yardOperatorA, yardOperatorB };
}

function authHeaders(tenant: Tenant, user: User, role = "manager", permissions?: readonly string[]): Record<string, string> {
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
