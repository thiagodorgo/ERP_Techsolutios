import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";

// B-LEG-M11-06b (T-23, Emenda 4) — a rota web da tela Perfis de acesso deixa entrar exatamente quem gerencia perfis,
// e o cliente manda ao servidor a tela de onde a leitura parte.
//
// O guard, o provedor de permissões, o provedor de sessão e o de organização são os REAIS; só o armazenamento do
// navegador e o transporte (`fetch`) são do teste. Os papéis vêm do catálogo do servidor, nunca de lista fixa.
// O vermelho causal do defeito (403 dos gestores do sistema antigo) é o T-21, no backend; este teste prova a camada web.
const SCREEN_PATH = "/controle/usuarios/perfis";
const ACTION = "roles.manage";
const CHILD_MARK = "FILHO-DA-ROTA-PERFIS";
const ROLES = Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>;

const storage = new Map<string, string>();
const originalGlobals = {
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
  mocks: process.env.VITE_USE_MOCKS,
};

function installBrowser(pathname: string): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { pathname },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
        clear: () => storage.clear(),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    },
  });
}

function restoreGlobals(): void {
  for (const key of ["window", "fetch"] as const) {
    const descriptor = originalGlobals[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  if (originalGlobals.mocks === undefined) delete process.env.VITE_USE_MOCKS;
  else process.env.VITE_USE_MOCKS = originalGlobals.mocks;
  storage.clear();
}

test.after(restoreGlobals);

// Requisito DECLARADO da rota: o primeiro <PermissionGuard permissions={[...]}> depois do `path` da tela no App.tsx.
function routeGuardPermissions(): string[] {
  const appText = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const match = appText.match(
    /path="\/controle\/usuarios\/perfis"([\s\S]{0,400}?)<PermissionGuard permissions=\{\[([^\]]*)\]\}/,
  );
  assert.ok(match, "App.tsx sem PermissionGuard na rota da tela");
  assert.ok(!match[1].includes("<Route"), "o guard encontrado pertence a outra rota");
  return [...match[2].matchAll(/"([^"]+)"/g)].map((found) => found[1]);
}

test("T-23: o PermissionGuard real mostra a tela a quem gerencia perfis e a mais ninguém — todos os papéis do catálogo", async (t) => {
  const guardPermissions = routeGuardPermissions();
  assert.deepEqual(guardPermissions, [ACTION], "a rota web da tela exige gerenciar perfis");

  installBrowser(SCREEN_PATH);
  process.env.VITE_USE_MOCKS = "false";
  const { resolveFrontendPermissionsFromBackend, resolveFrontendRoles } = await import("../src/modules/auth/auth.adapter");
  const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
  const { isPlatformAdmin } = await import("../src/navigation/types");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { PermissionGuard } = await import("../src/guards/PermissionGuard");

  const withAction: string[] = [];
  const seesChild: string[] = [];
  const platformException: string[] = [];
  for (const role of ROLES) {
    const backendPermissions = [...(ROLE_PERMISSIONS[role] as readonly string[])];
    const roles = resolveFrontendRoles([role]);
    const permissions = resolveFrontendPermissionsFromBackend(backendPermissions);
    storage.clear();
    storage.set(
      authSessionStorageKey,
      JSON.stringify({
        user: {
          id: "user-a",
          name: "Pessoa de teste",
          email: "pessoa@teste.example",
          cognitoSubject: "sub-a",
          roles,
          backendRoles: [role],
          permissions,
          status: "active",
        },
        accessToken: "token-de-teste",
        tokenType: "Bearer",
        expiresAt: "2999-01-01T00:00:00.000Z",
        provider: "local-jwt",
      }),
    );
    storage.set(
      "erp-techsolutions.active-context",
      JSON.stringify({
        tenantId: "tenant-a",
        tenantName: "Organização de teste",
        tenantStatus: "active",
        branchId: "filial-a",
        branchName: "Filial de teste",
        role: roles[0] ?? role,
        permissions,
        enabledModules: [],
        scope: "tenant",
      }),
    );

    const html = renderToString(
      <MemoryRouter initialEntries={[SCREEN_PATH]}>
        <AuthProvider>
          <TenantProvider>
            <PermissionProvider>
              <PermissionGuard permissions={guardPermissions}>
                <div>{CHILD_MARK}</div>
              </PermissionGuard>
            </PermissionProvider>
          </TenantProvider>
        </AuthProvider>
      </MemoryRouter>,
    );

    const hasAction = backendPermissions.includes(ACTION);
    const exception = isPlatformAdmin({ roles, permissions });
    const visible = html.includes(CHILD_MARK);
    if (hasAction) withAction.push(role);
    if (visible) seesChild.push(role);
    if (exception) platformException.push(role);
    assert.equal(visible, hasAction || exception, `${role}: guard=${visible} × ação=${hasAction} × plataforma=${exception}`);
    if (!visible) assert.match(html, /Acesso não autorizado/, `${role}: o guard nega com o estado de acesso não permitido`);
  }

  assert.ok(withAction.length > 0 && withAction.length < ROLES.length, "a ação tem de separar os papéis");
  // A exceção de plataforma do provedor existe e continua valendo; no catálogo ela não abre a tela a ninguém sem a ação.
  assert.deepEqual(seesChild, withAction, "quem vê a tela × quem gerencia perfis");
  t.diagnostic(
    `papéis=${ROLES.length} · veem a tela=${seesChild.length} (${seesChild.join(", ")}) · exceção de plataforma=${platformException.join(", ")}`,
  );
});

test("T-23: a leitura dos perfis sai como GET /roles com a tela Perfis de acesso no cabeçalho X-Screen-Path", async () => {
  installBrowser(SCREEN_PATH);
  process.env.VITE_USE_MOCKS = "false";
  const calls: Array<{ url: string; init: RequestInit }> = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ data: [{ role: "tenant_admin", permissions: [ACTION] }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const { listRoleDefinitions } = await import("../src/modules/users/users.service");

  const result = await listRoleDefinitions({ token: "token-de-teste" });

  assert.equal(result.source, "api");
  assert.deepEqual(result.roles, [{ role: "tenant_admin", permissions: [ACTION] }]);
  assert.equal(calls.length, 1, "uma chamada só, e nenhuma externa");
  assert.ok(calls[0].url.endsWith("/roles"), `URL chamada: ${calls[0].url}`);
  assert.ok(calls[0].url.startsWith("/"), "o transporte é relativo à API do próprio sistema");
  assert.equal(calls[0].init.method, "GET");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["X-Screen-Path"], SCREEN_PATH);
});

test("T-23: se a tela muda, o cabeçalho acompanha — o cliente lê a tela real, não um valor fixo", async () => {
  installBrowser("/users");
  process.env.VITE_USE_MOCKS = "false";
  const seen: string[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (_url: string, init: RequestInit = {}) => {
      seen.push((init.headers as Record<string, string>)["X-Screen-Path"]);
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const { listRoleDefinitions } = await import("../src/modules/users/users.service");
  await listRoleDefinitions({ token: "token-de-teste" });
  assert.deepEqual(seen, ["/users"]);
});
