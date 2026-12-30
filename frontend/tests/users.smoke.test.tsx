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
  assert.doesNotMatch(html, /Novo usuário/, "aguarda os perfis atribuíveis antes de oferecer a criação");
  // O desenho único é o analítico: os 5 indicadores de acesso, com a lista logo abaixo.
  assert.match(html, /Acessaram hoje/);
  assert.match(html, /Ativos nos últimos 7 dias/);
  assert.match(html, /Sem acesso há 30\+ dias/);
  assert.match(html, /Sessões abertas agora/);
  assert.doesNotMatch(html, /Usuários com acesso/);
  assert.match(html, /Ativos/);
  assert.match(html, /Inativos/);
  assert.match(html, /Nunca acessaram/);
  assert.match(html, /Com acesso total/);
  // A coluna é ÚLTIMO ACESSO (de /sessions/access-history); "Criado em" foi para o detalhe.
  assert.match(html, /ÚLTIMO ACESSO/);
  assert.doesNotMatch(html, /CRIADO EM/);
  // Em demonstração o histórico de acessos não existe: o número sai "—" com o motivo, nunca zero.
  assert.match(html, /histórico de acessos indisponível/);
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
  // Sem audit.read, o último acesso não é consultado e a tela diz por quê.
  assert.match(html, /seu perfil não vê o histórico de acessos/);
});

test("B-LEG-M11-06: o desenho único chega à tela operacional sem inventar métricas", async () => {
  const analytic = await renderUsers(["users.read", "audit.read"], "B");
  assert.match(analytic, /data-aparencia="B"/);
  assert.match(analytic, /VISÃO ANALÍTICA/);
  assert.match(analytic, /Acessaram hoje/);
  assert.match(analytic, /Sessões abertas agora/);
  assert.match(analytic, /SESSÕES/);
  assert.doesNotMatch(analytic, /Convites pendentes|Entradas por dia/);

  // Quem tinha escolhido A ou C abre o mesmo desenho.
  for (const old of ["A", "C"] as const) {
    const html = await renderUsers(["users.read"], old);
    assert.match(html, /data-aparencia="B"/, old);
    assert.doesNotMatch(html, /score|pontua[çc][ãa]o|de 100/i);
  }
});
