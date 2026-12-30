import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, text } from "./helpers/mini-dom";

// B-CADASTROS-COMPLETOS F10: puxar um pátio pela Área de espera, com a página e a rota reais e a rede como único dublê.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
Object.assign(globalThis, { HTMLElement: MiniDomElement });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useSearchParams } = await import("react-router-dom");
const { LegacyHoldsPage } = await import("../src/modules/legacy-archive/pages/LegacyHoldsPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const BATCH = "0c000000-0000-4000-8000-000000000001";
const FULL = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve", "legacy_import:run", "yard:create", "yard:read", "financial_accounts:read"];
const accounts = Array.from({ length: 101 }, (_, index) => ({ id: "conta-" + (index + 1), name: "Conta sintética " + (index + 1), kind: "bank", isActive: true }));
const hold = {
  id: "iss-1", importBatchId: BATCH, sourceTable: "patios", issueCode: "hold_missing_criteria", archiveRecordId: null, state: "open",
  severity: "review", reason: "financial_account_id", createdAt: "2026-12-30T00:00:00Z", resolvedAt: null, resolvedBy: null, resolutionNote: null,
  completion: { label: "Pátio Exemplo", kind: "yard", fields: ["financial_account_id"] },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const mounted: (() => Promise<void>)[] = [];
after(async () => { for (const unmount of mounted) await unmount(); });

async function mount(options: { permissions?: readonly string[]; role?: string; completionPath?: string; refusal?: string; start?: string } = {}) {
  const permissions = [...(options.permissions ?? FULL)];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-teste" }, user: { ...mockSession.user, permissions, backendRoles: [options.role ?? "tenant_admin"] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Administrador", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  let loaded = false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input).replace(/^.*\/api\/v1/, "http://x"));
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push({ path: url.pathname, body });
      if (url.pathname !== "/legacy-import/run") return json({ data: {} });
      if (options.refusal) return json({ error: { code: "X", reason: options.refusal, message: "x" } }, 404);
      if (body.dryRun) return json({ data: { dryRun: true, targetYardLegacyId: "7", tables: [{ sourceTable: "patios", sourceCount: 1, holdCount: 1, holds: [] }] } });
      loaded = true;
      return json({ data: { dryRun: false, targetYardLegacyId: "7", batchId: BATCH, state: "completed", rowsRead: "31", rowsWritten: "30", rowsHeld: "1", rowsSkippedStructureOnly: "0",
        ...(options.completionPath && { completionPath: options.completionPath }) } });
    }
    if (url.pathname === "/legacy-import/issues") return json({ data: loaded || options.start ? [hold] : [] });
    if (url.pathname === "/financial-accounts") {
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const found = accounts.filter(({ name }) => name.includes(url.searchParams.get("search") ?? ""));
      return json({ items: found.slice(offset, offset + limit), pagination: { limit, offset, total: found.length } });
    }
    return json({ items: [] });
  };
  let address = "";
  function Route() {
    const location = useLocation();
    const [search] = useSearchParams();
    address = location.pathname + location.search;
    return h(LegacyHoldsPage, { completionBatchId: search.get("completar") ?? undefined });
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const settle = async (wait = 0) => {
    if (wait) await act(async () => { await new Promise((resolve) => setTimeout(resolve, wait)); });
    for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [options.start ?? "/legacy-import/holds"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Route))))));
  });
  await settle();
  mounted.push(async () => { await act(async () => root.unmount()); });
  const all = (match: (el: MiniDomElement) => boolean) => elements(dom.doc.body, match);
  const button = (name: string) => all((el) => el.localName === "button" && text(el).trim() === name)[0];
  return {
    posts, settle, all, button, address: () => address, content: () => text(dom.doc.body),
    click: async (name: string) => { const el = button(name); assert.ok(el, "botão " + name); await act(async () => el.click()); await settle(); },
    change: async (el: MiniDomElement | undefined, value: string) => {
      assert.ok(el, "campo");
      await act(async () => (propsOf(el).onChange as (e: unknown) => void)({ target: { value } }));
    },
    submit: async () => {
      const [form] = all((el) => hasClass(el, "legacy-criteria-form"));
      assert.ok(form);
      await act(async () => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }));
      await settle();
    },
    finish: async () => { await mounted.pop()!(); dom.doc.body.removeChild(container); },
  };
}
type View = Awaited<ReturnType<typeof mount>>;
const codeField = (view: View) => view.all((el) => el.localName === "input" && propsOf(el).inputMode === "numeric")[0];
async function pull(view: View) {
  await view.click("Puxar pátio");
  await view.change(codeField(view), "7");
  await view.submit();
  assert.deepEqual(view.posts, [{ path: "/legacy-import/run", body: { targetYardLegacyId: "7", dryRun: true } }], "a conferência vem antes e não grava");
  await view.submit();
  assert.deepEqual(view.posts[1], { path: "/legacy-import/run", body: { targetYardLegacyId: "7", dryRun: false } });
}

test("CA-F10-3: ao terminar a carga, a janela de completar cadastro abre", async () => {
  const path = "/legacy-import/holds?completar=" + BATCH;
  const view = await mount({ completionPath: path });
  await pull(view);
  assert.equal(view.address(), path);
  assert.ok(view.button("Completar e entrar"), "a janela de completar abriu");
  assert.match(view.content(), /Pátio Exemplo/);
  await view.finish();
});

test("CA-F10-3: retomar a mesma carga abre a janela de novo", async () => {
  const path = "/legacy-import/holds?completar=" + BATCH;
  const view = await mount({ completionPath: path, start: path });
  await view.click("Cancelar");
  assert.equal(view.button("Completar e entrar"), undefined);
  await pull(view);
  assert.ok(view.button("Completar e entrar"));
  await view.finish();
});

test("CA-F10-3: sem o caminho do servidor, a carga mostra o resultado e não abre a janela", async () => {
  const view = await mount({ permissions: FULL.filter((key) => key !== "legacy_import:hold_resolve") });
  await pull(view);
  assert.equal(view.address(), "/legacy-import/holds");
  assert.match(view.content(), /Gravados\s*30/);
  assert.equal(view.button("Completar e entrar"), undefined);
  await view.finish();
});

test("CA-F10-3: puxar pátio só aparece para quem tem o papel e a chave da carga", async () => {
  for (const options of [{ permissions: FULL.filter((key) => key !== "legacy_import:run") }, { role: "manager" }, { role: "platform_admin" }]) {
    const view = await mount(options);
    assert.equal(view.button("Puxar pátio"), undefined, JSON.stringify(options));
    await view.finish();
  }
});

test("a recusa da carga fica em português e mantém a janela", async () => {
  const view = await mount({ refusal: "legacy_import_yard_target_not_found" });
  await view.click("Puxar pátio");
  await view.change(codeField(view), "7");
  await view.submit();
  assert.match(view.content(), /Nenhum pátio com este código no sistema antigo\./);
  assert.ok(view.button("Conferir sem gravar"));
  await view.finish();
});

test("a escolha da conta alcança a 101ª pela busca no servidor", async () => {
  const view = await mount({ start: "/legacy-import/holds?completar=" + BATCH });
  const options = () => view.all((el) => el.localName === "option" && String(propsOf(el).value).startsWith("conta-")).map((el) => propsOf(el).value);
  assert.equal(options().length, 100);
  await view.change(view.all((el) => el.localName === "input" && propsOf(el).type === "search")[0], "sintética 101");
  await view.settle(350);
  assert.deepEqual(options(), ["conta-101"]);
  await view.change(view.all((el) => el.localName === "select" && propsOf(el).required === true)[0], "conta-101");
  await view.submit();
  assert.deepEqual(view.posts, [{ path: "/legacy-import/holds/iss-1/complete", body: { answers: { financial_account_id: "conta-101" }, confirmSharedAccount: false } }]);
  await view.finish();
});
