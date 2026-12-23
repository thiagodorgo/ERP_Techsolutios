import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia S1, E3.r1.2 com a nota E3.r2) — sem a barra de cima, o título visível de /approvals é o do
// próprio conteúdo. A linha do título do `QueueHeader` vira um `h1`, sem mudar o desenho, com a cor pelo token novo
// `--text-strong` (o `#0F172A` do protótipo, J-002) e o tamanho por `--text-xl`.
//   T-S13 existe exatamente um `<h1>` "Fila de Aprovações"; ele não tem `class` nenhuma (nada de `sr-only`, `opmap-sr-only`
//         ou outra classe de ocultação), o estilo não traz declaração que esconde e lê os tokens, sem hexadecimal.
// Molde dos provedores reais: `notifications.smoke.test.tsx:63-87`.

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage,
      addEventListener: (event: string, listener: EventListener) => {
        const set = listeners.get(event) ?? new Set<EventListener>();
        set.add(listener);
        listeners.set(event, set);
      },
      removeEventListener: (event: string, listener: EventListener) => listeners.get(event)?.delete(listener),
      dispatchEvent: () => true,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      setInterval: () => 0,
      clearInterval: () => undefined,
    },
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => null, hidden: false } });
  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

function seedContext(role: string, permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "org-exemplo",
      tenantName: "Organização Exemplo",
      tenantStatus: "active",
      branchId: "fil-1",
      branchName: "Matriz",
      role,
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderApprovals(): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ApprovalsPage } = await import("../src/modules/work-orders/pages/ApprovalsPage");

  setStoredSessionPermissions(mockSessionForEmail("alice.admin@techsolutions.example"), ["work_orders:read"]);
  seedContext("Administrador", ["work_orders:read"]);

  return renderToString(
    <MemoryRouter initialEntries={["/approvals"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <ApprovalsPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("T-S13 /approvals tem um h1 visível 'Fila de Aprovações', sem classe, sem ocultação e com a cor e o tamanho por token", async () => {
  const html = await renderApprovals();
  const h1s = [...html.matchAll(/<h1\b[^>]*>(.*?)<\/h1>/gs)];
  assert.equal(h1s.length, 1, `exatamente um h1 na página; achados: ${h1s.length}`);
  assert.equal(h1s[0][1], "Fila de Aprovações", "o h1 é o título da fila");
  const tag = /<h1\b[^>]*>/.exec(html)?.[0] ?? "";
  // 2. nenhuma classe (pega sr-only, opmap-sr-only e qualquer outra classe de ocultação, de hoje ou futura).
  assert.doesNotMatch(html, /<h1[^>]*\sclass=/i, "o h1 não tem atributo class");
  // 3. nenhuma declaração de ocultação no estilo.
  assert.doesNotMatch(
    html,
    /<h1[^>]*(hidden|display:\s*none|visibility:\s*hidden|clip(-path)?:|opacity:\s*0|width:\s*1px|height:\s*1px|position:\s*absolute)/i,
    "o h1 não se esconde pelo estilo",
  );
  // 4. os tokens, sem hexadecimal.
  assert.match(tag, /font-size:var\(--text-xl\)/, "o tamanho é o token --text-xl");
  assert.match(tag, /color:var\(--text-strong\)/, "a cor é o token --text-strong (o #0F172A do protótipo, J-002)");
  assert.doesNotMatch(html, /<h1[^>]*#[0-9a-fA-F]{3,8}/, "nenhum hexadecimal no h1");
});
