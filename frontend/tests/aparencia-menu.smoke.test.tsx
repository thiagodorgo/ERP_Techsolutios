import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-APARENCIA-USUARIO — a escolha fica no MENU DO USUÁRIO (D-APARENCIA-RESPOSTAS (c)), aberta a TODO papel:
// é preferência pessoal, não configuração da organização (crítica, ajuste 2: "todo papel vê o item").

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    setInterval: () => 0,
    clearInterval: () => undefined,
  },
});
Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => null, hidden: false } });

// Todos os rótulos de papel do front (UserRole em src/modules/auth/types.ts).
const ROLES = ["Super Admin", "Administrador", "Gestor Operacional", "Operador Logistico", "Operação de Campo", "Supervisor", "Financeiro", "Estoque", "Auditor"] as const;

async function renderShellAs(role: (typeof ROLES)[number]): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  storage.clear();
  const { mockSession } = await import("../src/mocks/auth/context");
  const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { AppShell } = await import("../src/layouts/AppShell");

  // Sem permissão nenhuma: o item não depende de permissão.
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: [role], permissions: [] } });
  storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role, permissions: [], enabledModules: [], scope: "tenant" }),
  );

  return renderToString(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <AppShell />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

// B-CONFIGURACOES-USUARIO (F5): o menu "Aparência das telas" saiu do sistema; a escolha que resta vive em Minhas configurações.
test("o menu antigo de aparência não aparece para nenhum papel", async () => {
  for (const role of ROLES) {
    const html = await renderShellAs(role);
    assert.doesNotMatch(html, /Aparência das telas/, `o papel ${role} ainda vê o menu antigo`);
    assert.match(html, /aria-label="Minhas configurações"/, `o papel ${role} vê a engrenagem`);
  }
});
