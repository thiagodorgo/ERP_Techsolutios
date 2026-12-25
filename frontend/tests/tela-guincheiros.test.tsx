import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-CADASTROS-COMPLETOS (F9, T-14) — tela de Guincheiros (motoristas terceirizados).
// Mesmo esqueleto do smoke de Reboques (tela-modelo). Prova: recurso HTTP /tow-drivers, o corpo
// da criação exige nome+fornecedor+pátio (sem tenant no corpo), e o predicado ÚNICO de acesso
// (tow_drivers:read) esconde menu/pto sem a permissão — mesmo predicado da rota.

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: (event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeEventListener: (event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });
  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderGuincheiros(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { GuincheirosPage } = await import("../src/modules/fleet/guincheiros/pages/GuincheirosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/cadastros/guincheiros"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <GuincheirosPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const TOW_DRIVER_SINGLE = {
  id: "td-1",
  fullName: "Ana Guincheira",
  userId: null,
  supplierId: "sup-1",
  yardId: "yard-1",
  isActive: true,
  createdAt: "2026-12-24T00:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function respond(url: string, init?: RequestInit): Response {
  if (init?.method === "POST" || init?.method === "PATCH") return jsonResponse(TOW_DRIVER_SINGLE);
  if (url === "/api/v1/tow-drivers/td-1") return jsonResponse(TOW_DRIVER_SINGLE);
  if (url.startsWith("/api/v1/suppliers")) return jsonResponse({ items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  if (url.startsWith("/api/v1/yards")) return jsonResponse({ items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  return jsonResponse({ items: [], pagination: { limit: 20, offset: 0, total: 0 } });
}

type StubCall = { url: string; init?: RequestInit };

async function withFetchStub(fn: (calls: StubCall[]) => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  const calls: StubCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test("[CA-F9-1] CRUD usa o recurso /tow-drivers; criação manda nome+fornecedor+pátio e nada de tenant", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const context = { token: "tok", tenantId: "ten-industrial-01", role: "Gestor Operacional", permissions: ["tow_drivers:read", "tow_drivers:create"] };

  await withFetchStub(async (calls) => {
    const { createGuincheiro, getGuincheiro, listGuincheirosFromApi, updateGuincheiro } = await import(
      "../src/modules/fleet/guincheiros/guincheiros.service"
    );

    await listGuincheirosFromApi(context, {});
    await getGuincheiro(context, "td-1");
    await createGuincheiro(context, { fullName: "Ana Guincheira", supplierId: "sup-1", yardId: "yard-1", isActive: true });
    await updateGuincheiro(context, "td-1", { isActive: false });

    assert.ok(calls.some((call) => call.url === "/api/v1/tow-drivers" && call.init?.method === "GET"), "lista usa GET /tow-drivers");
    assert.ok(calls.some((call) => call.url === "/api/v1/tow-drivers/td-1" && call.init?.method === "GET"), "detalhe usa GET /tow-drivers/:id");
    assert.ok(calls.some((call) => call.url === "/api/v1/tow-drivers" && call.init?.method === "POST"), "criação usa POST /tow-drivers");
    assert.ok(calls.some((call) => call.url === "/api/v1/tow-drivers/td-1" && call.init?.method === "PATCH"), "edição usa PATCH /tow-drivers/:id");

    const post = calls.find((call) => call.init?.method === "POST");
    const body = JSON.parse(String(post?.init?.body ?? "{}")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["fullName", "isActive", "supplierId", "yardId"]);
    assert.equal(body.fullName, "Ana Guincheira");
    assert.equal(body.supplierId, "sup-1");
    assert.equal(body.yardId, "yard-1");
    for (const forbidden of ["tenant_id", "tenantId", "branchId", "createdBy"]) {
      assert.ok(!(forbidden in body), `corpo não pode conter ${forbidden}`);
    }
  });
});

test("[T-14] o predicado único de acesso é tow_drivers:read (menu/rota escondem sem permissão)", async () => {
  const { canAccessGuincheiros, computeHiddenNavPaths, MVP_NAV_PATHS } = await import("../src/layouts/appSidebarNav");

  assert.equal(MVP_NAV_PATHS.has("/cadastros/guincheiros"), true, "a rota está na allowlist do menu");
  assert.equal(canAccessGuincheiros(["tow_drivers:read"]), true);
  assert.equal(canAccessGuincheiros(["tow_drivers:create"]), false, "sem read não entra (mesmo predicado da rota)");
  assert.equal(canAccessGuincheiros([]), false);

  const menu = [{ path: "/cadastros/guincheiros" }];
  assert.equal(computeHiddenNavPaths(menu, [], ["tow_drivers:read"], []).has("/cadastros/guincheiros"), false);
  assert.equal(computeHiddenNavPaths(menu, [], [], []).has("/cadastros/guincheiros"), true, "sem tow_drivers:read o item é oculto");
});

test("[CA-F9-1] mock devolve lista vazia honesta e a tela carrega com os 3 critérios no rodapé", async () => {
  process.env.VITE_USE_MOCKS = "true";
  const { listGuincheirosFromApi } = await import("../src/modules/fleet/guincheiros/guincheiros.service");
  const data = await listGuincheirosFromApi(
    { token: "tok", tenantId: "ten-industrial-01", role: "Gestor Operacional", permissions: ["tow_drivers:read"] },
    {},
  );
  assert.equal(data.source, "mock");
  assert.deepEqual(data.items, []);
  assert.equal(data.pagination.total, 0);

  const html = await renderGuincheiros(["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"]);
  assert.match(html, /Guincheiros/);
  assert.match(html, /Novo guincheiro/);
  assert.match(html, /Nenhum guincheiro cadastrado/);
  assert.doesNotMatch(html, /Ana Guincheira|td-1/);
});

test("[T-14] esconde 'Novo guincheiro' sem tow_drivers:create", async () => {
  const html = await renderGuincheiros(["tow_drivers:read"]);
  assert.match(html, /Guincheiros/);
  assert.match(html, /Nenhum guincheiro cadastrado/);
  assert.doesNotMatch(html, /Novo guincheiro/);
});

test("[T-14] sem tow_drivers:read a página mostra 'Acesso não permitido'", async () => {
  const html = await renderGuincheiros([]);
  assert.match(html, /Acesso não permitido/);
  assert.doesNotMatch(html, /Nenhum guincheiro cadastrado/);
});