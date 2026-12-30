import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

import { mockSession } from "../src/mocks/auth/context";
import { applyIssuedSession } from "../src/modules/auth/auth.adapter";
import { changeOwnPassword, refreshSession, storeCompletedSecondFactorSession, verifySecondFactor } from "../src/modules/auth/auth.service";
import { authSessionStorageKey, setStoredAuthSession } from "../src/modules/auth/auth.storage";
import { BILLING_REPORT_NAVIGATION, isReportNavigationVisible } from "../src/modules/navigation/report-navigation.access";
import { switchTenantContext } from "../src/modules/context/repository";
import type { TenantContext } from "../src/modules/context/types";
import { useGroupPanelShortcut } from "../src/modules/group-panel/useGroupPanel";
import { useNavigationMenu } from "../src/modules/navigation/useNavigationMenu";
import { AuthProvider, useAuth } from "../src/providers/AuthProvider";
import { TenantProvider, useTenantContext } from "../src/providers/TenantProvider";
import { installMiniDom } from "./helpers/mini-dom";

const dom = installMiniDom();
const contextKey = "erp-techsolutions.active-context";
const permissions = [...BILLING_REPORT_NAVIGATION.permissions];
const billingPath = BILLING_REPORT_NAVIGATION.path;
const billingItem = { id: "reports.billing", label: "Faturamento", group: "finance", path: billingPath, icon: "BarChart3", order: 1, status: "implemented" };

function context(tenantId: string): TenantContext {
  return { tenantId, tenantName: tenantId, tenantStatus: "active", branchId: tenantId, branchName: tenantId, scope: "tenant", role: "Gestor Operacional", permissions, enabledModules: [] };
}

function credentials(tenantId: string, token: string, userId = token) {
  return {
    accessToken: token, refreshToken: "refresh", tokenType: "Bearer", expiresIn: 3600,
    tenant: { id: tenantId, name: tenantId }, user: { ...mockSession.user, id: userId },
    roles: ["manager"], permissions, must_change_password: false,
  };
}

function menuResponse(visible: boolean, tenantId: string) {
  return Response.json({
    data: visible ? [billingItem] : [], tenantId,
    metadata: { governedPaths: [billingPath], enabledModules: visible ? ["finance"] : [] },
  });
}

async function mountMenu(t: TestContext, { authenticated = true, initialBilling = false } = {}) {
  const originalMocks = process.env.VITE_USE_MOCKS;
  process.env.VITE_USE_MOCKS = "false";
  dom.storage.clear();
  if (authenticated) {
    setStoredAuthSession({ ...mockSession, tenant: { id: "org-a", name: "org-a" }, accessToken: "token-a", user: { ...mockSession.user, backendRoles: ["manager"], permissions } });
    dom.storage.set(contextKey, JSON.stringify(context("org-a")));
  }

  const requests: { tenantId: string; token: string | null; signal: AbortSignal | null | undefined }[] = [];
  const pending: { complete: (response: Response) => void }[] = [];
  let deferMenus = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (url.endsWith("/me/tenants")) {
      return Response.json({ data: [{ tenant: { id: "org-b", name: "org-b", status: "active" }, user: { id: "token-b", roles: ["manager"], status: "active" } }] });
    }
    if (url.endsWith("/auth/active-tenant")) return Response.json({ data: credentials("org-b", "token-b") });
    if (url.endsWith("/auth/login") || url.endsWith("/auth/mfa/verify")) {
      return Response.json({ data: { ...credentials("org-a", "login-token"), authenticated: true, roles: [{ key: "manager" }] } });
    }
    if (url.endsWith("/auth/refresh")) return Response.json({ data: credentials("org-a", "renewed-token") });
    if (url.endsWith("/auth/logout") || url.endsWith("/auth/password")) return new Response(null, { status: 204 });
    assert.match(url, /\/navigation\/menu$/);
    const tenantId = headers.get("X-Screen-Organization") ?? "";
    requests.push({ tenantId, token: headers.get("Authorization"), signal: init.signal });
    if (deferMenus) return new Promise<Response>((complete) => pending.push({ complete }));
    return menuResponse(initialBilling || tenantId === "org-b", tenantId);
  });

  type State = { organization: string | undefined; user: string | undefined; loading: boolean; paths: string[]; modules: string[]; governedPaths: string[]; error: Error | null; billing: boolean };
  const renders: State[] = [];
  let controls!: { auth: ReturnType<typeof useAuth>; tenant: ReturnType<typeof useTenantContext>; menu: ReturnType<typeof useNavigationMenu>; group: ReturnType<typeof useGroupPanelShortcut> };
  function MenuProbe() {
    const auth = useAuth();
    const tenant = useTenantContext();
    const menu = useNavigationMenu();
    const group = useGroupPanelShortcut();
    controls = { auth, tenant, menu, group };
    renders.push({
      organization: tenant.activeContext?.tenantId, user: auth.session?.user.id, loading: menu.loading,
      paths: menu.items.map(({ path }) => path), modules: menu.enabledModules, governedPaths: menu.governedPaths, error: menu.error,
      billing: isReportNavigationVisible({ backendRoles: auth.session?.user.backendRoles, permissions: auth.session?.user.permissions ?? [], menu }, BILLING_REPORT_NAVIGATION),
    });
    return null;
  }

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    if (originalMocks === undefined) delete process.env.VITE_USE_MOCKS;
    else process.env.VITE_USE_MOCKS = originalMocks;
  });
  await act(async () => root.render(<MemoryRouter><AuthProvider><TenantProvider><MenuProbe /></TenantProvider></AuthProvider></MemoryRouter>));
  return { requests, pending, renders, state: () => renders.at(-1)!, controls: () => controls, defer: () => { deferMenus = true; } };
}

function assertLoading(state: ReturnType<Awaited<ReturnType<typeof mountMenu>>["state"]>) {
  assert.deepEqual(
    { loading: state.loading, paths: state.paths, modules: state.modules, governedPaths: state.governedPaths, error: state.error, billing: state.billing },
    { loading: true, paths: [], modules: [], governedPaths: [], error: null, billing: false },
  );
}

test("G-05 Painel do Grupo relê o menu com a sessão e a organização de destino", async (t) => {
  const probe = await mountMenu(t);
  assert.equal(probe.state().billing, false);
  await act(() => probe.controls().group.open("org-b", "finance"));
  assert.deepEqual(probe.requests.map(({ tenantId, token }) => [tenantId, token]), [["org-a", "Bearer token-a"], ["org-b", "Bearer token-b"]]);
  assertLoading(probe.renders.find(({ organization }) => organization === "org-b")!);
  assert.equal(probe.state().billing, true);
});

test("G-05 seletor invalida o menu na troca da sessão antes de ativar o contexto", async (t) => {
  const probe = await mountMenu(t);
  await act(async () => { await switchTenantContext("org-b"); });
  assertLoading(probe.state());
  assert.deepEqual(probe.requests.map(({ tenantId }) => tenantId), ["org-a"]);
  await act(async () => probe.controls().tenant.setActiveContext(context("org-b")));
  assert.deepEqual(probe.requests.map(({ tenantId }) => tenantId), ["org-a", "org-b"]);
  assert.equal(probe.state().billing, true);
});

test("G-05 login espera a seleção de organização e lê com o novo token", async (t) => {
  const probe = await mountMenu(t, { authenticated: false });
  await act(async () => { await probe.controls().auth.signIn({ tenantId: "org-a", email: "gestor@example.test", password: "test" }); });
  assert.equal(probe.requests.length, 0);
  await act(async () => probe.controls().tenant.setActiveContext(context("org-a")));
  assert.deepEqual(probe.requests.map(({ tenantId, token }) => [tenantId, token]), [["org-a", "Bearer login-token"]]);
});

test("G-05 logout descarta resposta em voo e limpa o menu", async (t) => {
  const probe = await mountMenu(t, { initialBilling: true });
  assert.equal(probe.state().billing, true);
  probe.defer();
  await act(async () => { void probe.controls().menu.refetch(); });
  await act(async () => probe.controls().auth.signOut());
  assert.equal(probe.requests[1].signal?.aborted, true);
  await act(async () => probe.pending[0].complete(menuResponse(true, "org-a")));
  assert.equal(probe.state().organization, undefined);
  assert.deepEqual(probe.state().modules, []);
  assert.equal(probe.state().loading, false);
  assert.equal(probe.state().billing, false);
});

test("G-05 renovação relê o menu com o token atualizado e ignora a resposta anterior", async (t) => {
  const probe = await mountMenu(t);
  probe.defer();
  await act(async () => { void probe.controls().menu.refetch(); });
  await act(async () => { await refreshSession(); });
  assert.deepEqual(probe.requests.map(({ token }) => token), ["Bearer token-a", "Bearer token-a", "Bearer renewed-token"]);
  assertLoading(probe.state());
  await act(async () => probe.pending[0].complete(menuResponse(true, "org-a")));
  assertLoading(probe.state());
  await act(async () => probe.pending[1].complete(menuResponse(false, "org-a")));
  assert.equal(probe.state().billing, false);
  assert.equal(probe.state().loading, false);
});

test("G-05 mudança de usuário na mesma organização ignora resposta atrasada", async (t) => {
  const probe = await mountMenu(t);
  probe.defer();
  await act(async () => { void probe.controls().menu.refetch(); });
  const previous = probe.controls().auth.session!;
  await act(async () => setStoredAuthSession({ ...previous, user: { ...previous.user, id: "outro-usuario" } }));
  assert.equal(probe.requests.length, 3);
  assertLoading(probe.renders.find(({ user }) => user === "outro-usuario")!);
  await act(async () => probe.pending[1].complete(menuResponse(true, "org-a")));
  await act(async () => probe.pending[0].complete(menuResponse(false, "org-a")));
  assert.equal(probe.state().billing, true);
});

test("G-05 troca vindo de outra aba descarta resposta tardia da organização anterior", async (t) => {
  const probe = await mountMenu(t);
  probe.defer();
  await act(async () => { void probe.controls().menu.refetch(); });
  const previous = probe.controls().auth.session!;
  const next = { ...previous, tenant: { id: "org-b", name: "org-b" }, accessToken: "token-b" };
  const contextValue = JSON.stringify(context("org-b"));
  await act(async () => {
    dom.storage.set(authSessionStorageKey, JSON.stringify(next));
    dom.win.dispatchEvent({ type: "storage", key: authSessionStorageKey } as StorageEvent);
  });
  assertLoading(probe.state());
  await act(async () => {
    dom.storage.set(contextKey, contextValue);
    dom.win.dispatchEvent({ type: "storage", key: contextKey, newValue: contextValue } as StorageEvent);
  });
  assert.deepEqual(probe.requests.map(({ tenantId }) => tenantId), ["org-a", "org-a", "org-b"]);
  await act(async () => probe.pending[1].complete(menuResponse(true, "org-b")));
  await act(async () => probe.pending[0].complete(Response.json({}, { status: 401 })));
  assert.equal(probe.state().organization, "org-b");
  assert.equal(probe.state().billing, true);
});

test("G-05 segundo fator limpa o contexto anterior antes de instalar a sessão", async (t) => {
  const probe = await mountMenu(t, { initialBilling: true });
  await act(async () => { await verifySecondFactor("challenge", "123456"); });
  assert.equal(probe.state().organization, undefined);
  assertLoading(probe.state());
  assert.equal(probe.requests.length, 1);
  await act(async () => probe.controls().tenant.setActiveContext(context("org-a")));
  assert.equal(probe.requests[1].token, "Bearer login-token");
});

test("G-05 conclusão do cadastro do segundo fator espera o novo contexto", async (t) => {
  const probe = await mountMenu(t, { initialBilling: true });
  const previous = probe.controls().auth.session!;
  await act(async () => storeCompletedSecondFactorSession({ ...previous, accessToken: "enrollment-token" }));
  assertLoading(probe.state());
  assert.equal(probe.requests.length, 1);
  await act(async () => probe.controls().tenant.setActiveContext(context("org-a")));
  assert.equal(probe.requests[1].token, "Bearer enrollment-token");
});

test("G-05 conclusão dos dados pessoais relê o menu da sessão emitida", async (t) => {
  const probe = await mountMenu(t, { initialBilling: true });
  const previous = probe.controls().auth.session!;
  const updated = applyIssuedSession(previous, credentials("org-a", "personal-data-token"));
  const before = probe.renders.length;
  await act(async () => setStoredAuthSession(updated));
  assertLoading(probe.renders[before]);
  assert.equal(probe.requests[1].token, "Bearer personal-data-token");
  assert.equal(probe.state().billing, true);
});

test("G-05 troca de senha limpa a sessão e o menu", async (t) => {
  const probe = await mountMenu(t, { initialBilling: true });
  await act(async () => changeOwnPassword({ currentPassword: "senha-anterior", newPassword: "senha-nova" }));
  assert.equal(probe.state().organization, undefined);
  assert.deepEqual(probe.state().paths, []);
  assert.equal(probe.state().billing, false);
  assert.equal(probe.requests.length, 1);
});

test("T-AC-MENU-VAZIO · a resposta vazia continua sendo a decisão do servidor", async (t) => {
  const probe = await mountMenu(t);
  assert.deepEqual(probe.state().paths, []);
  assert.deepEqual(probe.state().governedPaths, [billingPath]);

  probe.defer();
  await act(async () => { void probe.controls().menu.refetch(); });
  await act(async () => probe.pending[0].complete(Response.json({ data: [billingItem], metadata: {} })));
  assert.equal(probe.controls().menu.hasMetadata, false);
  assert.equal(probe.state().error, null);
});
