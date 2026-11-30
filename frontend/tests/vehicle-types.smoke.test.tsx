import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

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

async function renderVehicleTypes(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { VehicleTypesPage } = await import("../src/modules/registry/vehicle-types/pages/VehicleTypesPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/cadastros/tipos-veiculo"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <VehicleTypesPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("tipos de veiculo renderiza cabecalho padronizado, blocos de situacao, criar e estado vazio (D-007)", async () => {
  const html = await renderVehicleTypes(["vehicle_types:read", "vehicle_types:manage"]);

  // Cabeçalho padronizado (D-OS-CABECALHO-PADRONIZADO): PageHeader com kicker em caixa alta.
  assert.match(html, /pat-page-header/);
  assert.match(html, /Tipos de Veículo/);
  assert.match(html, /nome, categoria fixa e situação/);
  // Ações à direita.
  assert.match(html, /Novo tipo/);
  // Blocos clicáveis de situação (D-PADRAO-BLOCOS-CLICAVEIS).
  assert.match(html, /pat-os-tab/);
  assert.match(html, /Todos/);
  assert.match(html, /Ativos/);
  assert.match(html, /Inativos/);
  // Estado vazio e linguagem de negócio (nunca "tenant").
  assert.match(html, /Nenhum tipo de veículo cadastrado/);
  assert.doesNotMatch(html, /\btenant\b/i);
  // Sem botão de ação na linha (a linha abre o detalhe embaixo).
  assert.doesNotMatch(html, /work-orders-row-actions/);
  // D-007: modo mock nao fabrica linhas.
  assert.doesNotMatch(html, /veiculo-1/);
});

test("tipos de veiculo esconde 'Novo tipo' sem permissao de gerenciamento", async () => {
  const html = await renderVehicleTypes(["vehicle_types:read"]);

  assert.match(html, /Tipos de Veículo/);
  assert.match(html, /Nenhum tipo de veículo cadastrado/);
  assert.doesNotMatch(html, /Novo tipo/);
});