import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import { createAuthorityRemovalQueueRouter } from "../src/modules/authority/authority-removal-queue.routes.js";
import type { AuthorityRemovalQueueService } from "../src/modules/authority/authority-removal-queue.service.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { AuthorityUnitService } from "../src/modules/authority/authority-unit.service.js";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import type { PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { createNavigationRouter } from "../src/modules/navigation/navigation.routes.js";

import { signAccessToken } from "../src/modules/auth/index.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("GET /api/v1/navigation/menu exige autenticacao", async () => {
  await withNavigationApi(async ({ baseUrl }) => {
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu");

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "AUTHENTICATION_REQUIRED");
  });
});

test("Platform Admin acessa menu Platform", async () => {
  await withNavigationApi(async ({ baseUrl }) => {
    const token = await signAccessToken({
      user_id: "usr-platform",
      tenant_id: "platform",
      email: "platform@example.com",
      roles: ["platform_admin"],
    });
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=platform", {
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.metadata.scope, "platform");
    assert.equal(response.body.data.length, 0);
  });
});

test("Tenant Admin acessa menu tenant", async () => {
  await withNavigationApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=tenant", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.data.some((item: { id: string }) => item.id === "tenant.checklists"), true);
    assert.equal(response.body.data.some((item: { id: string }) => item.id === "tenant.notifications"), true);
    assert.equal(response.body.data.some((item: { group: string }) => item.group === "platform"), false);
  });
});

test("Operador recebe menu operacional filtrado", async () => {
  await withNavigationApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=operations", {
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.data.some((item: { id: string }) => item.id === "operations.checklists"), true);
    assert.equal(response.body.data.some((item: { id: string }) => item.id === "operations.workOrders"), false);
  });
});

test("Usuario comum nao recebe Billing Cloud Platform", async () => {
  await withNavigationApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.data.some((item: { id: string }) => item.id === "platform.cloudBilling"), false);
  });
});

test("Query scope=platform nao retorna dados para tenant comum", async () => {
  await withNavigationApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=platform", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, []);
  });
});

test("Resposta possui formato esperado", async () => {
  await withNavigationApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=tenant", {
      headers,
    });
    const first = response.body.data[0];

    assert.equal(response.status, 200);
    assert.equal(typeof response.body.metadata.generatedAt, "string");
    assert.equal(Array.isArray(response.body.metadata.groups), true);
    assert.equal(typeof first.id, "string");
    assert.equal(typeof first.label, "string");
    assert.equal(typeof first.path, "string");
    assert.equal(typeof first.icon, "string");
    assert.equal(Array.isArray(first.requiredPermissions), true);

    const platformResponse = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=platform", { headers });
    assert.equal(platformResponse.status, 200);
    assert.deepEqual(platformResponse.body.data, []);
  });
});

test("GET /api/v1/navigation/menu devolve IDs de tela efetivos, inclusive os de rota", async () => {
  let deniedUserId: string;
  await withNavigationApi(async ({ baseUrl, seed }) => {
    async function menuFor(user: User) {
      const token = await signAccessToken({
        user_id: user.id,
        tenant_id: seed.tenantA.id,
        email: user.email,
        roles: ["viewer"],
      });
      const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=tenant", {
        headers: { authorization: `Bearer ${token}` },
      });

      assert.equal(response.status, 200);
      return response.body;
    }

    deniedUserId = seed.viewerA.id;
    const allowed = await menuFor(seed.adminA);
    const denied = await menuFor(seed.viewerA);

    assert.deepEqual(denied.data, allowed.data);
    const items: Array<{ id: string }> = allowed.data;
    assert.ok(items.some((item) => item.id === "tenant.checklists"));
    assert.equal(items.some((item) => item.id === "tenant.checklistEditor"), false);

    for (const { metadata } of [allowed, denied]) {
      assert.equal(metadata.scope, "tenant");
      assert.deepEqual(metadata.groups, ["tenant"]);
      assert.ok(metadata.governedPaths.includes("/administrator/checklists"));
      assert.deepEqual(metadata.enabledModules, seed.tenantA.modules);
      assert.ok(Number.isFinite(Date.parse(metadata.generatedAt)));
    }
    assert.deepEqual(denied.metadata.governedPaths, allowed.metadata.governedPaths);

    const allowedIds: string[] = allowed.metadata.allowedScreenIds;
    assert.ok(Array.isArray(allowedIds), "metadata.allowedScreenIds deve ser um array");
    assert.ok(allowedIds.includes("tenant.checklists"), "ação com módulo ativo deriva o gate da tela");
    assert.ok(allowedIds.includes("tenant.checklistEditor"), "o catálogo inclui a tela só de rota");
    assert.equal(allowedIds.includes("tenant.notifications"), false, "módulo sem ação não deriva o gate");
    assert.equal(allowedIds.includes("operations.workOrderDetail"), false, "ação sem módulo não deriva o gate");
    assert.deepEqual(
      denied.metadata.allowedScreenIds,
      allowedIds.filter((id) => id !== "tenant.checklistEditor"),
      "deny vigente remove o gate derivado da tela só de rota",
    );

    // B-TELAS-PERMISSAO-POR-USUARIO-b — as chaves `screen:*` efetivas são o que a web consulta (deny aplicado,
    // derivação incluída). Elas espelham os ids acima (a chave é `screen:<id>` no caso padrão).
    const allowedPerms: string[] = allowed.metadata.allowedScreenPermissions;
    assert.ok(Array.isArray(allowedPerms), "metadata.allowedScreenPermissions deve ser um array");
    assert.ok(allowedPerms.includes("screen:tenant.checklists"), "chave derivada de tela do menu");
    assert.ok(allowedPerms.includes("screen:tenant.checklistEditor"), "chave derivada da tela só de rota");
    assert.equal(
      denied.metadata.allowedScreenPermissions.includes("screen:tenant.checklistEditor"),
      false,
      "deny vigente remove a chave de tela efetiva",
    );
    assert.deepEqual(
      denied.metadata.allowedScreenPermissions,
      allowedPerms.filter((permission) => permission !== "screen:tenant.checklistEditor"),
    );
  }, async ({ userId }) => ({
    source: "persistent_rbac",
    roles: ["viewer"],
    permissions: ["tenant_checklists:read", "work_orders:read"],
    deniedPermissions: userId === deniedUserId ? ["screen:tenant.checklistEditor"] : [],
  }));
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly adminA: User;
  readonly operatorA: User;
  readonly viewerA: User;
};

type NavigationApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withNavigationApi(
  callback: (context: NavigationApiContext) => Promise<void>,
  resolveAuthorization?: PersistentAuthorizationResolver,
  extraModules: string[] = [],
  reachesWholeOrganization?: (tenantId: string, userId: string) => Promise<boolean>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const { createApp } = await import("../src/app.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(registry, extraModules);
  const service = new MemoryCoreSaasAdapter(registry);
  const app = resolveAuthorization
    ? express()
      .use("/api/v1/navigation", attachAuthenticatedActor(), createNavigationRouter(service, { resolveAuthorization, reachesWholeOrganization }))
      .use("/api/v1", attachAuthenticatedActor(), createAuthorityRemovalQueueRouter(
        async () => ({ list: async () => ({ items: [], total: 0, limit: 50, offset: 0 }) }) as unknown as AuthorityRemovalQueueService,
        resolveAuthorization,
      ))
      .use("/api/v1", attachAuthenticatedActor(), createReportRouter(
        async () => new ReportService(new InMemoryReportRepository(), { listByUserForTenant: async () => [] }),
        undefined, undefined, undefined, undefined,
        { resolveAuthorization, resolveCoreSaasService: async () => service },
      ))
    : createApp(service);
  const server = app.listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
  }
}

function seedCoreSaas(service: CoreSaasRegistry, extraModules: string[]): SeedData {
  const tenantA = service.createTenant({
    name: "Tenant A",
    modules: ["dashboard", "tenant_checklist", "tenant-admin", "users", "audit", "notifications", "finance", ...extraModules],
  });
  const adminA = service.createUser({
    tenantId: tenantA.id,
    name: "Admin A",
    email: "admin-a@example.com",
    roles: ["tenant_admin"],
  });
  const operatorA = service.createUser({
    tenantId: tenantA.id,
    name: "Operator A",
    email: "operator-a@example.com",
    roles: ["operator"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "viewer-a@example.com",
    roles: ["viewer"],
  });

  return { tenantA, adminA, operatorA, viewerA };
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: {
    readonly headers?: Record<string, string>;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();

  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

test("T-58: menu HTTP conserva as demais telas quando a consulta de alcance falha", async (t) => {
  const reach = t.mock.fn(async (_tenantId: string, _userId: string) => true);
  await withNavigationApi(async ({ baseUrl, seed }) => {
    async function menuFor(user: User) {
      const token = await signAccessToken({
        user_id: user.id,
        tenant_id: seed.tenantA.id,
        email: user.email,
        roles: ["viewer"],
      });
      const response = await requestJson(baseUrl, "/api/v1/navigation/menu?scope=tenant", {
        headers: { authorization: `Bearer ${token}` },
      });

      assert.equal(response.status, 200);
      return response.body;
    }

    const id = "patios.authorityUnitYards";
    const allowed = await menuFor(seed.adminA);
    const entry = allowed.data.find((item: { id: string }) => item.id === id);
    assert.ok(entry);
    assert.equal("requiredAccessScope" in entry, false);
    assert.ok(allowed.data.some((item: { id: string }) => item.id === "tenant.checklists"));
    reach.mock.mockImplementation(async () => { throw new Error("alcance indisponível"); });
    const fallback = await menuFor(seed.adminA);
    assert.equal(reach.mock.callCount(), 2);
    assert.deepEqual(fallback.data, allowed.data.filter((item: { id: string }) => item.id !== id));
  }, async () => ({
    source: "persistent_rbac",
    roles: ["viewer"],
    permissions: ["tenant_checklists:read", "authority_units:read", "screen:patios.authorityUnitYards"],
  }), ["patios"], reach);
});

test("T-AC-TRIAGEM · menu e leitura HTTP seguem a negação da tela", async () => {
  const screen = "screen:patios.authorityRemovals";
  const resolveAuthorization: PersistentAuthorizationResolver = async ({ userId }) => ({
    source: "persistent_rbac",
    roles: ["manager"],
    permissions: ["authority_removals:read"],
    deniedPermissions: userId === "triagem-negada" ? [screen] : [],
  });
  await withNavigationApi(async ({ baseUrl, seed }) => {
    for (const allowed of [true, false]) {
      const token = await signAccessToken({
        user_id: allowed ? "triagem-liberada" : "triagem-negada",
        tenant_id: seed.tenantA.id,
        email: "triagem@example.invalid",
        roles: ["manager"],
      });
      const headers = { authorization: `Bearer ${token}` };
      const menu = await requestJson(baseUrl, "/api/v1/navigation/menu", { headers });
      assert.equal(menu.body.data.some(({ id }: { id: string }) => id === "patios.authorityRemovals"), allowed);
      assert.equal(menu.body.metadata.allowedScreenIds.includes("patios.authorityRemovals"), allowed);
      const queue = await requestJson(baseUrl, "/api/v1/authority-removals", { headers });
      assert.equal(queue.status, allowed ? 200 : 403);
      if (!allowed) assert.equal(queue.body.error.reason, "screen_permission_required");
    }
  }, resolveAuthorization, ["patios"]);
});

test("T-AC-ESCOPOS · a chave exclusiva de Remoções exige Pátios; a leitura comum permanece disponível", async () => {
  for (const patios of [false, true]) {
    let generalUser: string;
    await withNavigationApi(async ({ baseUrl, seed }) => {
      generalUser = seed.adminA.id;
      for (const user of [seed.viewerA, seed.adminA]) {
        const token = await signAccessToken({
          user_id: user.id, tenant_id: seed.tenantA.id, email: user.email, roles: ["manager"],
        });
        const response = await requestJson(baseUrl, "/api/v1/reports/scopes", {
          headers: { authorization: `Bearer ${token}` },
        });
        const general = user.id === generalUser;
        assert.equal(response.status, general || patios ? 200 : 403);
        if (!general && !patios) assert.equal(response.body.error.reason, "module_not_enabled");
        if (!general && patios) assert.deepEqual(Object.keys(response.body.data).sort(), ["origins", "uops", "vehicleTypes"]);
        if (general) assert.ok("branches" in response.body.data);
      }
    }, async ({ userId }) => ({
      source: "persistent_rbac",
      roles: ["manager"],
      permissions: [userId === generalUser ? "reports:read" : "reports:yard_removals"],
    }), patios ? ["patios"] : []);
  }
});

test("T-AC-NUCLEO · negar a tela do Painel oculta o menu e classifica sua rota como negada", async () => {
  let deniedUser: string;
  await withNavigationApi(async ({ baseUrl, seed }) => {
    deniedUser = seed.viewerA.id;
    for (const user of [seed.adminA, seed.viewerA]) {
      const token = await signAccessToken({
        user_id: user.id, tenant_id: seed.tenantA.id, email: user.email, roles: ["manager"],
      });
      const response = await requestJson(baseUrl, "/api/v1/navigation/menu", {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      const denied = user.id === deniedUser;
      assert.equal(response.body.data.some(({ id }: { id: string }) => id === "tenant.dashboard"), !denied);
      const gate = response.body.metadata.screenRoutes.find(({ id }: { id: string }) => id === "tenant.dashboard");
      assert.deepEqual(gate?.paths, denied ? ["/dashboard"] : undefined);
      if (denied) assert.equal(response.body.metadata.allowedScreenIds.includes("tenant.dashboard"), false);
    }
  }, async ({ userId }) => ({
    source: "persistent_rbac",
    roles: ["manager"],
    permissions: ["dashboard:read"],
    deniedPermissions: userId === deniedUser ? ["screen:tenant.dashboard"] : [],
  }));
});
