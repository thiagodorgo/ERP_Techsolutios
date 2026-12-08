import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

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

    const route = (processId: string, headers: Record<string, string>) =>
      requestJson(baseUrl, `/api/v1/impound-processes/${processId}/exits`, { method: "POST", headers, body: exitBody() });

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

function exitBody(): Record<string, unknown> {
  return { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Motivo de teste de permissao" };
}

type SeedData = {
  readonly tenantA: Tenant;
  readonly auditorA: User;
  readonly supportA: User;
  readonly operatorA: User;
  readonly managerA: User;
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
  const auditorA = service.createUser({ tenantId: tenantA.id, name: "Auditor A", email: "impound-exit-auditor-a@example.com", roles: ["auditor"] });
  const supportA = service.createUser({ tenantId: tenantA.id, name: "Support A", email: "impound-exit-support-a@example.com", roles: ["support"] });
  const operatorA = service.createUser({ tenantId: tenantA.id, name: "Operator A", email: "impound-exit-operator-a@example.com", roles: ["operator"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "impound-exit-manager-a@example.com", roles: ["manager"] });
  return { tenantA, auditorA, supportA, operatorA, managerA };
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
