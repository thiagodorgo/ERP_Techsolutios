import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { resolveKnownRolePermissions } from "../src/modules/auth/auth-runtime.js";
import { ADMIN_EXPLICIT_GRANTS, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { deriveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { resetReportRuntimeForTests } from "../src/modules/reports/report.service.js";

// B-LEG-M13-03 F2 (emendas 03f2-ULT-2112 e R1; resposta do dono RODADA-11, item 3): a tela Estoque em custódia abre para
// administrador da organização, gestor, financeiro e auditor, e para mais ninguém.
const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "33333333-3333-4333-8333-333333333333";
const SCREEN = "screen:reports.stock";
const PATH = "/relatorios/estoque";
const WHO = ["auditor", "finance", "manager", "tenant_admin"];
const ROLES = Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[];

test("[F2-01] screen:reports.stock no catálogo, concedida só aos quatro que o dono nomeou", () => {
  assert.ok((PERMISSION_CATALOG as readonly string[]).includes(SCREEN));
  assert.deepEqual(ROLES.filter((role) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(SCREEN)).sort(), WHO);
  const grants = ADMIN_EXPLICIT_GRANTS.filter((grant) => grant.permission === SCREEN);
  assert.deepEqual(grants.map((grant) => [...grant.roles]), [["tenant_admin"]], "os administradores da plataforma não foram citados pelo dono");
});

test("[F2-02] a tela deriva só para quem tem a chave, com o Financeiro ativo, e o menu do servidor concorda", () => {
  const derives = (modules: readonly string[]) => ROLES.filter((role) => deriveScreenPermissions(ROLE_PERMISSIONS[role], modules).includes(SCREEN)).sort();
  assert.deepEqual(derives(["finance"]), WHO);
  assert.deepEqual(derives(["patios"]), []);
  assert.deepEqual(derives([]), []);

  const entry = SCREEN_ACCESS_CATALOG.find((candidate) => candidate.id === "reports.stock");
  assert.ok(entry, "sem a entrada reports.stock no registro");
  assert.equal(entry.path, PATH);
  assert.equal(entry.permission, SCREEN);
  assert.deepEqual(entry.gatePermissions, [SCREEN]);
  assert.deepEqual(entry.modules, ["finance"]);
  assert.deepEqual(entry.actionPermissions, [SCREEN]);

  const offers = (role: keyof typeof ROLE_PERMISSIONS, enabledModules: string[]) =>
    getMenuForCurrentUser({ userId: USER, tenantId: TENANT, roles: [role], permissions: ROLE_PERMISSIONS[role], enabledModules }).some((item) => item.path === PATH);
  assert.deepEqual(ROLES.filter((role) => offers(role, ["finance"])).sort(), WHO);
  assert.equal(offers("manager", ["patios"]), false, "sem o módulo Financeiro o item não aparece");
});

test("[F2-05b] a sessão de login abre a tela só para P-C747-01", () => {
  // A web decide pela sessão, que nasce de `resolveKnownRolePermissions` no login e na renovação (GRAVE-01 da crítica).
  const opens = ROLES.filter((role) => {
    const session = resolveKnownRolePermissions([role]);
    return ["reports:read", "reports:money:read", SCREEN].every((permission) => session.includes(permission));
  }).sort();
  assert.deepEqual(opens, WHO);
  assert.deepEqual(opens, ROLES.filter((role) => deriveScreenPermissions(ROLE_PERMISSIONS[role], ["finance"]).includes(SCREEN)).sort());
});

test("[F2-03] GET /api/v1/reports/stock não depende da chave de tela e segue recusando quem não vê valores", async () => {
  resetReportRuntimeForTests();
  await withServer(async (base) => {
    const get = (role: string, permissions?: string) =>
      fetch(`${base}/api/v1/reports/stock`, {
        headers: { "x-tenant-id": TENANT, "x-user-id": USER, "x-role": role, "x-screen-path": PATH, ...(permissions ? { "x-permissions": permissions } : {}) },
      });
    for (const role of ["manager", "finance", "auditor"]) {
      assert.equal((await get(role, "reports:read,reports:money:read")).status, 200, role);
    }
    for (const [role, permissions] of [["operator", undefined], ["inventory", undefined], ["manager", `reports:read,${SCREEN}`]] as const) {
      const response = await get(role, permissions);
      assert.equal(response.status, 403, role);
      assert.equal((await response.json() as { error?: { reason?: string } }).error?.reason, "permission_required", role);
    }
  });
});

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server: Server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}
