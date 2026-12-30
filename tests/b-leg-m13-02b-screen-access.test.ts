import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { deriveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { resetProcessReportRuntimeForTests } from "../src/modules/reports/report.process.service.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "33333333-3333-4333-8333-333333333333";
const MOVEMENTS = "screen:reports.processMovements";
const REMOVALS = "screen:reports.removals";

test("[02b-01] a tela deriva só para quem já tem a chave armazenada (Q5 = A)", () => {
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const derived = deriveScreenPermissions(permissions, ["patios"]);
    assert.equal(derived.includes(MOVEMENTS), permissions.includes(MOVEMENTS), `${role}: movimentos`);
    assert.equal(derived.includes(REMOVALS), permissions.includes(REMOVALS), `${role}: remoções`);
  }
  for (const role of ["finance", "legacy_finance", "inventory", "field_technician", "support"] as const) {
    assert.equal(deriveScreenPermissions(ROLE_PERMISSIONS[role], ["patios"]).includes(MOVEMENTS), false, role);
  }
  assert.equal(deriveScreenPermissions(ROLE_PERMISSIONS.manager, ["patios"]).includes(MOVEMENTS), true);
});

test("[02b-02] as duas entradas do catálogo de telas", () => {
  const expected = [
    { id: "reports.processMovements", path: "/relatorios/entradas-saidas", permission: MOVEMENTS },
    { id: "reports.removals", path: "/relatorios/remocoes", permission: REMOVALS },
  ];
  for (const item of expected) {
    const entry = SCREEN_ACCESS_CATALOG.find((candidate) => candidate.id === item.id);
    assert.ok(entry, item.id);
    assert.equal(entry.path, item.path);
    assert.equal(entry.permission, item.permission);
    assert.deepEqual(entry.gatePermissions, [item.permission]);
    assert.deepEqual(entry.modules, ["patios"]);
    assert.deepEqual(entry.actionPermissions, [item.permission]);
    assert.deepEqual(entry.relatedEndpoints, []);
  }
});

test("[02b-03] API: o perfil do sistema antigo lê pelo equivalente; o financeiro do sistema antigo segue de fora", async () => {
  resetProcessReportRuntimeForTests();
  await withServer(async (base) => {
    assert.notEqual((await request(base, "/api/v1/reports/process-movements", "legacy_yard_operator", "reports:yard_in_out")).status, 403);
    assert.notEqual((await request(base, "/api/v1/reports/removals", "legacy_consultation", "reports:yard_removals")).status, 403);
    await assertForbidden(await request(base, "/api/v1/reports/removals", "legacy_yard_operator", "reports:yard_in_out"));
    await assertForbidden(await request(base, "/api/v1/reports/process-movements/export", "legacy_yard_operator", "reports:yard_in_out"));
    await assertForbidden(await request(base, "/api/v1/reports/process-movements", "legacy_finance", "reports:financial"));
    await assertForbidden(await request(base, "/api/v1/reports/removals", "legacy_finance", "reports:financial"));
    // B-LEG-M10-05 (05f) — as listas dos filtros: uma das duas chaves abre; a de remoções só traz as três listas dela.
    const scopes = async (role: string, permissions: string) => {
      const response = await request(base, "/api/v1/reports/scopes", role, permissions);
      assert.equal(response.status, 200, `${role}: ${permissions}`);
      return Object.keys((await response.json() as { data: object }).data).sort();
    };
    const complete = ["authorities", "branches", "organizationWide", "origins", "uops", "vehicleTypes", "yards"];
    assert.deepEqual(await scopes("legacy_consultation", "reports:yard_removals"), ["origins", "uops", "vehicleTypes"]);
    assert.deepEqual(await scopes("manager", "reports:read"), complete);
    assert.deepEqual(await scopes("manager", "reports:read,reports:yard_removals"), complete);
    await assertForbidden(await request(base, "/api/v1/reports/scopes", "legacy_yard_operator", "reports:yard_in_out"));
    assert.equal((await request(base, "/api/v1/reports/process-movements", "manager", "reports:read")).status, 200);
    assert.equal((await request(base, "/api/v1/reports/removals", "finance", "reports:read")).status, 200);
  });
});

test("[02b-04] menu do servidor: quem vê os dois relatórios", () => {
  const paths = (role: keyof typeof ROLE_PERMISSIONS) => getMenuForCurrentUser({
    userId: USER,
    tenantId: TENANT,
    roles: [role],
    permissions: ROLE_PERMISSIONS[role],
    enabledModules: ["patios"],
  }).map((item) => item.path);
  for (const role of ["manager", "legacy_yard_operator"] as const) {
    assert.equal(paths(role).includes("/relatorios/entradas-saidas"), true, role);
    assert.equal(paths(role).includes("/relatorios/remocoes"), true, role);
  }
  for (const role of ["finance", "legacy_finance"] as const) {
    assert.equal(paths(role).includes("/relatorios/entradas-saidas"), false, role);
    assert.equal(paths(role).includes("/relatorios/remocoes"), false, role);
  }
});

async function request(base: string, path: string, role: string, permissions: string): Promise<Response> {
  return fetch(`${base}${path}`, { headers: { "x-tenant-id": TENANT, "x-user-id": USER, "x-role": role, "x-permissions": permissions } });
}

async function assertForbidden(response: Response): Promise<void> {
  assert.equal(response.status, 403);
  const body = await response.json() as { error?: { reason?: string } };
  assert.equal(body.error?.reason, "permission_required");
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function withServer<T>(run: (base: string) => Promise<T>, enabledModules: readonly string[] = ["patios"]): Promise<T> {
  const service = new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()));
  // Sem reports:read, as listas dos filtros exigem o módulo Pátios da organização.
  service.getTenantForActor = async () => ({ id: TENANT, modules: enabledModules }) as unknown as Awaited<ReturnType<typeof service.getTenantForActor>>;
  const app = createApp(service);
  const server = app.listen(0);
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await close(server);
  }
}
