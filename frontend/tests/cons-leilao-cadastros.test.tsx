import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = (React as unknown as { act: (callback: () => unknown) => Promise<void> }).act;

test("D6: tela abre pelo leilão, mostra lista e esconde escrita pela permissão e pelo alcance", async (t) => {
  const rows = [
    { id: "auctioneer", name: "Leiloeiro sintético", registrationNumber: "123", branchId: "branch", email: "synthetic@example.invalid", status: "ACTIVE", canEdit: true },
    { id: "readonly", name: "Leiloeiro de leitura", registrationNumber: "456", branchId: "branch", status: "ACTIVE", canEdit: false },
  ];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const path = String(url);
    const data = path.endsWith("/auctioneers/branches") ? [{ id: "branch", name: "Filial sintética" }] : path.endsWith("/auctioneers") ? rows : [];
    return new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
  });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => { await act(() => root.unmount()); dom.doc.body.removeChild(container); });
  const mount = async (canWrite: boolean) => {
    const permissions = ["impound:read", ...(canWrite ? ["impound:update"] : [])];
    await act(() => {
    setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], backendRoles: ["manager"], permissions } });
    dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-synthetic", tenantName: "Organização sintética", tenantStatus: "active", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
    root.render(h(MemoryRouter, { key: String(canWrite), initialEntries: ["/patios/leiloes?cadastro=leiloeiros&edital=edict"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LeiloesPage))))));
    });
  };
  await mount(true);
  assert.match(text(container), /Leiloeiro sintético/);
  assert.ok(elements(container, (node) => node.localName === "button" && text(node) === "Cadastrar leiloeiro")[0]);
  const row = elements(container, (node) => node.getAttribute("data-row-key") === "auctioneer")[0]!;
  await act(() => (propsOf(row).onClick as (event: unknown) => void)({ target: row, preventDefault() {}, stopPropagation() {} }));
  assert.match(text(container), /Editar/);
  assert.match(text(container), /Desativar/);
  const link = elements(container, (node) => node.localName === "button" && text(node) === "Vincular ao edital")[0]!;
  await act(() => link.click());
  assert.match(text(container), /Leiloeiro vinculado ao edital/);
  const readonly = elements(container, (node) => node.getAttribute("data-row-key") === "readonly")[0]!;
  await act(() => (propsOf(readonly).onClick as (event: unknown) => void)({ target: readonly, preventDefault() {}, stopPropagation() {} }));
  assert.doesNotMatch(text(container), /Editar|Desativar/);
  assert.doesNotMatch(text(container), /E-mail não informado/);
  await mount(false);
  assert.match(text(container), /Leiloeiro sintético/);
  assert.doesNotMatch(text(container), /Cadastrar leiloeiro|Editar|Desativar|Vincular ao edital/);
});
