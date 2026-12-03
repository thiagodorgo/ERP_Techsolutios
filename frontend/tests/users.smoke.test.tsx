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
      role: "Administrador",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "tenant",
    }),
  );
}

async function renderUsers(permissions: readonly string[], appearance: "A" | "B" | "C" = "A"): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { UsersPage } = await import("../src/modules/users/pages/UsersPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);
  browser.localStorage.setItem("techsol.aparencia.ten-industrial-01.usr-ops-01", JSON.stringify({ usuarios: appearance }));

  return renderToString(
    <MemoryRouter initialEntries={["/users"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <UsersPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("users page renderiza cabeçalho, KPIs reais, ação de criar e estado vazio (D-007)", async () => {
  const html = await renderUsers(["users.read", "users.manage", "audit.read"]);

  assert.match(html, /Usuários/);
  assert.match(html, /Novo usuário/);
  // KPIs reais do padrão sc_users (PR-C TELAS PADRONIZADAS) — rótulos sempre presentes;
  // valores vêm dos dados, não fixos. "Convites pendentes" do design → "Inativos"
  // (o enum real é active|inactive — degradação honesta declarada).
  assert.match(html, /Usuários com acesso/);
  assert.match(html, /Ativos/);
  assert.match(html, /Inativos/);
  assert.match(html, /Com acesso total/);
  // "Criado em" substitui "último acesso" — este campo não existe no contrato e nunca aparece.
  assert.match(html, /CRIADO EM/);
  assert.doesNotMatch(html, /[úu]ltimo acesso/i);
  // Estado vazio real (modo mock não fabrica linhas).
  assert.match(html, /Nenhum usu[áa]rio encontrado/);
  // D-007: nenhum dado fabricado do shell antigo pode aparecer.
  assert.doesNotMatch(html, /Rafael Souza/);
  assert.doesNotMatch(html, /Beatriz Lima/);
  assert.doesNotMatch(html, /"138"|>138</);
});

test("users page esconde 'Novo usuário' sem permissão de gestão", async () => {
  const html = await renderUsers(["users.read"]);

  assert.match(html, /Usuários/);
  assert.match(html, /Nenhum usu[áa]rio encontrado/);
  assert.doesNotMatch(html, /Novo usuário/);
});

test("B-LEG-M11-06: aparências B e C chegam à tela operacional sem inventar métricas", async () => {
  const analytic = await renderUsers(["users.read"], "B");
  assert.match(analytic, /data-aparencia="B"/);
  assert.match(analytic, /Perfis de acesso/);
  assert.match(analytic, /criados em 30 dias/);

  const health = await renderUsers(["users.read"], "C");
  assert.match(health, /data-aparencia="C"/);
  assert.match(health, /cadastros para revisar/);
  assert.match(health, /sem equipe/);
  assert.doesNotMatch(health, /score|pontua[çc][ãa]o/i);
});
