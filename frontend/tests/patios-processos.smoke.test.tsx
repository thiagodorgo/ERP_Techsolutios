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

const TENANT_ID = "ten-industrial-01";
const BRANCH_ID = "fil-sp-01";

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: BRANCH_ID,
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderProcessos(permissions: readonly string[], initialEntry = "/patios/processos"): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <ProcessosPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("processos renderiza cabeçalho, subtítulo, filtros e estado vazio honesto (D-007)", async () => {
  const html = await renderProcessos(["impound:read", "impound:create"]);

  // B-LEG-M01-04 (04b): título e subtítulo da referência aprovada (`processos-3opcoes.reference.html`).
  assert.match(html, /<h1[^>]*>Processos<\/h1>/);
  assert.match(html, /Veículos sob custódia nos pátios da organização/);
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*aria-controls="processos-filtros"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg>\s+Filtrar<\/button>/);
  assert.match(html, /<div id="processos-filtros" hidden="">/);
  assert.match(html, /Situação/);
  assert.match(html, /Pátio/);
  assert.doesNotMatch(html, /Buscar por placa, chassi, RENAVAM, documento, fabricante, modelo ou cor/);
  assert.match(html, /Tipo de veículo/);
  // D-007: modo mock não fabrica linhas.
  assert.match(html, /Nenhum processo de custódia/);
  assert.doesNotMatch(html, /ABC-?1234|proc-1/);
});

test("a lista de Processos usa o painel de estado vazio de custódia", async () => {
  const html = await renderProcessos(["impound:read"]);
  assert.match(html, /data-state="empty"[\s\S]*?Nenhum processo de custódia/);
  assert.match(html, /Os processos nascem da solicitação de remoção da autoridade/);
  assert.doesNotMatch(html, /<tr[^>]*aria-expanded="(?:true|false)"/);
});

test("processos mostra 'Novo processo' com impound:create", async () => {
  const html = await renderProcessos(["impound:read", "impound:create"]);
  assert.match(html, /Novo processo/);
});

test("processos esconde 'Novo processo' sem impound:create (a UI só molda; backend é a autoridade)", async () => {
  const html = await renderProcessos(["impound:read"]);
  assert.match(html, /<h1[^>]*>Processos<\/h1>/);
  assert.match(html, /Nenhum processo de custódia/);
  assert.doesNotMatch(html, /Novo processo/);
});

test("processos: linguagem white-label — nunca 'tenant' nem 'polícia'; §allowlist não vaza tenant_id/branchId", async () => {
  const html = await renderProcessos(["impound:read", "impound:create"]);

  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
  assert.doesNotMatch(html, new RegExp(TENANT_ID));
  assert.doesNotMatch(html, new RegExp(BRANCH_ID));
});

// ── B-LEG-M01-02 (VOLTA cl-14, F3): a fila de liberados sem período avisa a janela padrão de 3 meses ─────────────
test("processos: fila Liberados (link ?fila=liberados) avisa a janela padrão de 3 meses", async () => {
  const html = await renderProcessos(["impound:read"], "/patios/processos?fila=liberados");
  assert.match(html, /mostra as saídas dos últimos 3 meses por padrão/);
});

test("processos: sem a fila Liberados, o aviso da janela não aparece", async () => {
  const html = await renderProcessos(["impound:read"]);
  assert.doesNotMatch(html, /últimos 3 meses/);
  const inYard = await renderProcessos(["impound:read"], "/patios/processos?fila=em-patio");
  assert.doesNotMatch(inYard, /últimos 3 meses/);
});

test("processos: seletor de colunas da biblioteca está na tela (colunas lembradas por usuário)", async () => {
  const html = await renderProcessos(["impound:read"]);
  assert.match(html, /aria-label="Selecionar colunas visíveis"/);
  assert.match(html, />\s*Colunas\s*</);
});
