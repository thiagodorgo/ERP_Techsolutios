import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// Contrato de smoke da tela de Cadastro de Reboques (frota de guinchos) — B-LEG-M09-07.
// T-02/T-05: == lista (DTO) · T-03: recurso HTTP provider-vehicles + suppliers · T-04: corpo sem tenant.
// Modo mock (D-007): lista vazia honesta, sem linha fabricada.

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

async function renderReboques(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ReboquesPage } = await import("../src/modules/fleet/reboques/pages/ReboquesPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/cadastros/reboques"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <ReboquesPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

// DTO único retornado pelo backend (POST/PATCH/GET-by-id) — usado só para o stub de fetch.
const PROVIDER_VEHICLE_SINGLE = {
  id: "pveh-1",
  plate: "AAA1B23",
  kind: "RAMPA",
  supplierId: "sup-1",
  branchId: null,
  isActive: true,
  authorizedUntil: "2027-01-31",
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function respond(url: string, init?: RequestInit): Response {
  if (url.startsWith("/api/v1/suppliers")) {
    return jsonResponse({ items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  }
  if (init?.method === "POST" || init?.method === "PATCH") {
    return jsonResponse(PROVIDER_VEHICLE_SINGLE);
  }
  if (url === "/api/v1/provider-vehicles/pveh-1") {
    return jsonResponse(PROVIDER_VEHICLE_SINGLE);
  }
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

test("[CA-02] lista usa so o DTO de lista (com a validade e a situacao da autorizacao nas colunas)", async () => {
  const { REBOQUES_LIST_COLUMN_KEYS } = await import("../src/modules/fleet/reboques/reboques.service");

  assert.deepEqual([...REBOQUES_LIST_COLUMN_KEYS], ["plate", "kind", "isActive", "supplier", "authorizedUntil", "authorization"]);
  assert.ok(REBOQUES_LIST_COLUMN_KEYS.includes("authorizedUntil"));
  assert.ok(!REBOQUES_LIST_COLUMN_KEYS.includes("branchId" as never));
});

test("[CA-03] CRUD usa o recurso provider-vehicles e suppliers", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const permissions: string[] = ["provider_vehicles:read"];
  const context = { token: "tok", tenantId: "ten-industrial-01", role: "Gestor Operacional", permissions };

  await withFetchStub(async (calls) => {
    const { createReboque, getReboque, listReboquesFromApi, updateReboque } = await import(
      "../src/modules/fleet/reboques/reboques.service"
    );
    const { listSuppliersFromApi } = await import("../src/modules/registry/suppliers/suppliers.service");

    await listReboquesFromApi(context, {});
    const detail = await getReboque(context, "pveh-1");
    await createReboque(context, {
      plate: "AAA1B23",
      kind: "RAMPA",
      isActive: true,
      authorizedUntil: "2027-01-31",
      supplierId: "sup-1",
      yardId: "yard-1",
    });
    await updateReboque(context, "pveh-1", { isActive: false });
    await listSuppliersFromApi(context, {});

    assert.ok(
      calls.some((call) => call.url === "/api/v1/provider-vehicles" && call.init?.method === "GET"),
      "listagem usa GET /provider-vehicles",
    );
    assert.ok(
      calls.some((call) => call.url === "/api/v1/provider-vehicles/pveh-1" && call.init?.method === "GET"),
      "detalhe e edição usam GET /provider-vehicles/:id",
    );
    assert.equal(detail?.authorizedUntil, "2027-01-31");
    assert.ok(
      calls.some((call) => call.url === "/api/v1/provider-vehicles" && call.init?.method === "POST"),
      "criacao usa POST /provider-vehicles",
    );
    assert.ok(
      calls.some((call) => call.url === "/api/v1/provider-vehicles/pveh-1" && call.init?.method === "PATCH"),
      "edicao usa PATCH /provider-vehicles/:id",
    );
    assert.ok(calls.some((call) => call.url.startsWith("/api/v1/suppliers")), "picker usa /suppliers");
  });
});

test("[CA-04] a tela envia o patio em camelCase e nunca tenant_id/yard_id/modulo", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const permissions: string[] = ["provider_vehicles:read", "provider_vehicles:create"];
  const context = { token: "tok", tenantId: "ten-industrial-01", role: "Gestor Operacional", permissions };

  await withFetchStub(async (calls) => {
    const { createReboque } = await import("../src/modules/fleet/reboques/reboques.service");

    await createReboque(context, {
      plate: "AAA1B23",
      kind: "RAMPA",
      isActive: true,
      authorizedUntil: "2027-01-31",
      supplierId: "sup-1",
      yardId: "yard-1",
    });

    const post = calls.find((call) => call.init?.method === "POST");
    assert.ok(post, "houve uma criacao POST");
    const body = JSON.parse(String(post?.init?.body ?? "{}")) as Record<string, unknown>;

    // Pátio é obrigatório no cadastro (linha 14) e vai em camelCase no corpo; nunca no snake_case legado.
    assert.deepEqual(Object.keys(body).sort(), ["authorizedUntil", "isActive", "kind", "plate", "supplierId", "yardId"]);
    for (const forbidden of ["tenant_id", "yard_id", "branchId", "tenantId"]) {
      assert.ok(!(forbidden in body), `corpo nao pode conter ${forbidden}`);
    }
  });
});

test("[CA-05] mock devolve lista vazia honesta (D-007)", async () => {
  // D-007: modo mock nao fabrica linhas. Medido direto no servico porque o renderToString nao roda
  // o useEffect de carga — a renderizacao sozinha nao observaria o corpo do mock (linha fabricada).
  process.env.VITE_USE_MOCKS = "true";
  const { listReboquesFromApi } = await import("../src/modules/fleet/reboques/reboques.service");
  const data = await listReboquesFromApi(
    { token: "tok", tenantId: "ten-industrial-01", role: "Gestor Operacional", permissions: ["provider_vehicles:read"] },
    {},
  );
  assert.equal(data.source, "mock");
  assert.deepEqual(data.items, []);
  assert.equal(data.pagination.total, 0);

  const html = await renderReboques(["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"]);

  assert.match(html, /Reboques/);
  assert.match(html, /Novo reboque/);
  assert.match(html, /Nenhum reboque cadastrado/);
  assert.doesNotMatch(html, /AAA1B23|pveh-1/);
});

test("[CA-06] esconde 'Novo reboque' sem permissao de criacao", async () => {
  const html = await renderReboques(["provider_vehicles:read"]);

  assert.match(html, /Reboques/);
  assert.match(html, /Nenhum reboque cadastrado/);
  assert.doesNotMatch(html, /Novo reboque/);
});

test("[CA-06] sem permissao de leitura a pagina mostra 'Acesso nao permitido'", async () => {
  const html = await renderReboques([]);

  assert.match(html, /Acesso não permitido/);
  assert.doesNotMatch(html, /Nenhum reboque cadastrado/);
});
