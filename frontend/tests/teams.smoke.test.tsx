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

async function renderEquipes(permissions: readonly string[]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { EquipesPage } = await import("../src/modules/registry/teams/pages/EquipesPage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  return renderToString(
    <MemoryRouter initialEntries={["/cadastros/equipes"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <EquipesPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("equipes page renderiza cabecalho, acao de criar e estado vazio (D-007)", async () => {
  const html = await renderEquipes(["teams:read", "teams:create", "teams:update"]);

  assert.match(html, /Equipes/);
  assert.match(html, /Nova equipe/);
  assert.match(html, /Nenhuma equipe cadastrada/);
  // D-007: modo mock nao fabrica linhas.
  assert.doesNotMatch(html, /team-1|Guincho Zona Sul/);
});

test("equipes page esconde 'Nova equipe' sem permissao de criacao", async () => {
  const html = await renderEquipes(["teams:read"]);

  assert.match(html, /Equipes/);
  assert.match(html, /Nenhuma equipe cadastrada/);
  assert.doesNotMatch(html, /Nova equipe/);
});

test("detalhe expandido da equipe mostra líder e membros", async () => {
  const { TeamRowDetail } = await import("../src/modules/registry/teams/pages/EquipesPage");
  const html = renderToString(
    <TeamRowDetail
      team={{
        id: "t1",
        name: "Administrativo",
        type: "administrative",
        leaderUserId: "u1",
        status: "active",
        notes: null,
        isActive: true,
        memberCount: 2,
        members: [
          { id: "m1", userId: "u1", userName: "Líder", roleInTeam: "Liderança" },
          { id: "m2", userId: "u2", userName: "Integrante", roleInTeam: null },
        ],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }}
      leaderName="Líder"
    />,
  );

  assert.match(html, /Líder/);
  assert.match(html, /Integrante/);
  assert.match(html, /Liderança/);
});
