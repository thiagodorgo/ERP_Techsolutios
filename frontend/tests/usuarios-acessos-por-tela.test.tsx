import assert from "node:assert/strict";
import test from "node:test";
import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const permissions = ["users.read", "users.manage"];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

// Molde da resposta real de readUserScreenAccess (src/modules/core-saas/routes/users-screen-access.ts).
const row = (screenId: string, label: string, over: Record<string, unknown> = {}) => ({
  screenId, label, moduleLabel: "Pátios", adjustable: true, default: "closed", adjustment: "none", adjustmentId: null,
  adjustmentExpiresAt: null, result: "closed", blockedByAction: false, canGrantView: true, canGrantUse: true,
  canBlock: true, canRestore: true, requiresExpiration: true, moduleKeys: ["patios"], ...over,
});

async function mount(role = "tenant_admin", manageable = true, failPost?: { status: number; reason: string }) {
  const tenantId = "org-teste";
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions, backendRoles: [role] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Administrador", permissions, enabledModules: ["users"], scope: "tenant",
  }));
  const posts: unknown[] = [];
  const deletes: { url: string; body: unknown }[] = [];
  let reads = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (/^\/users(\?|$)/.test(url)) {
      return json({ items: [{ id: "operador", name: "Operador", email: "operador@exemplo.invalid", roles: ["operator"], status: "active", manageable, createdAt: "2026-01-01T00:00:00.000Z" }], pagination: { limit: 200, offset: 0, total: 1 } });
    }
    if (url === "/users/operador/screen-access") {
      reads++;
      return json({ data: { target: { state: "active" }, catalogVersion: "teste", screens: [
        row("patios.processes", "Liberações", { default: "open", result: "open" }),
        row("patios.cash", "Caixa do pátio"),
        row("patios.payouts", "Repasses", { adjustment: "disabled", adjustmentId: "g1" }),
        row("patios.audit", "Auditoria"),
        row("finance.audit", "Auditoria", { moduleLabel: "Financeiro" }),
        row("patios.map", "Mapa", { adjustable: false, default: "open", result: "open" }),
      ].map((screen) => manageable ? screen : { ...screen, canGrantView: false, canGrantUse: false, canBlock: false, canRestore: false }) } });
    }
    if (url === "/users/operador/permission-grants" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return failPost ? json({ error: { reason: failPost.reason, message: "x" } }, failPost.status) : json({ data: {} });
    }
    if (url.startsWith("/users/operador/permission-grants/") && init?.method === "DELETE") {
      deletes.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    }
    return json({ data: [] });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/users"] },
      h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(UsersPage))))));
  });
  const [userRow] = elements(container, (el) => hasClass(el, "pat-ab-row"));
  await act(async () => userRow.click());

  const all = () => elements(container, () => true);
  const buttons = (name: string) => all().filter((el) => el.localName === "button" && text(el).trim() === name);
  const click = async (name: string) => { const [button] = buttons(name); assert.ok(button, name); await act(async () => button.click()); };
  const openScreen = async (label: string) => {
    const [line] = all().filter((el) => hasClass(el, "pat-ab-row") && el.getAttribute("aria-label")?.startsWith(`${label} ·`));
    assert.ok(line, label);
    await act(async () => line.click());
  };
  const type = async (inputType: string, value: string) => {
    const [form] = all().filter((el) => hasClass(el, "acessos-tela__form"));
    assert.ok(form, "form");
    const [input] = elements(form, (el) => el.localName === "input" && (propsOf(el).type ?? "text") === inputType);
    assert.ok(input, inputType);
    await act(async () => (propsOf(input).onChange as (e: { target: { value: string } }) => void)({ target: { value } }));
  };
  const submit = async () => {
    const [form] = all().filter((el) => el.localName === "form" && hasClass(el, "acessos-tela__form"));
    assert.ok(form, "form");
    await act(async () => (propsOf(form).onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault() {} }));
  };
  return {
    buttons, click, openScreen, type, submit, posts, deletes, reads: () => reads, content: () => text(container),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

test("Acessos por tela · administrador e gestores de unidade veem o botão", async () => {
  for (const [role, count] of [["tenant_admin", 1], ["legacy_unit_manager", 1], ["legacy_unit_authority_manager", 1], ["manager", 0]] as const) {
    const page = await mount(role);
    try { assert.equal(page.buttons("Acessos por tela").length, count, role); }
    finally { await page.unmount(); }
  }
});

test("Acessos por tela · indicadores filtram a lista e mostram padrão, ajuste e resultado", async () => {
  const page = await mount();
  try {
    await page.click("Acessos por tela");
    assert.match(page.content(), /Liberações/);
    assert.match(page.content(), /Bloqueada por ajuste/);
    const [adjusted] = page.buttons("1Com ajuste individual");
    assert.ok(adjusted);
    await act(async () => adjusted.click());
    assert.match(page.content(), /Repasses/);
    assert.doesNotMatch(page.content(), /Caixa do pátio/);
    assert.match(page.content(), /Filtro: Com ajuste/);
  } finally { await page.unmount(); }
});

test("Acessos por tela · liberar exige motivo, validade e confirmação, e envia a chave da tela", async () => {
  const page = await mount();
  try {
    await page.click("Acessos por tela");
    await page.openScreen("Caixa do pátio");
    await page.submit();
    assert.match(page.content(), /Informe o motivo/);
    await page.type("text", " Cobertura de férias ");
    await page.submit();
    assert.match(page.content(), /Informe até quando/);
    await page.type("date", "2099-01-31");
    await page.submit();
    assert.deepEqual(page.posts, [], "nada vai antes de confirmar");
    await page.click("Confirmar");
    assert.equal(page.posts.length, 1);
    const [body] = page.posts as { permission: string; effect: string; reason: string; expiresAt: string }[];
    assert.equal(body.permission, "screen:patios.cash");
    assert.equal(body.effect, "allow");
    assert.equal(body.reason, "Cobertura de férias");
    assert.ok(body.expiresAt.startsWith("2099-0"));
    assert.equal(page.reads(), 2);
    assert.match(page.content(), /Tela Caixa do pátio liberada até 31\/01\/2099\. A pessoa precisa entrar de novo\./);
  } finally { await page.unmount(); }
});

test("Acessos por tela · nome repetido leva o módulo ao lado; nome único fica como está", async () => {
  const page = await mount();
  try {
    await page.click("Acessos por tela");
    assert.match(page.content(), /Auditoria · Pátios/);
    assert.match(page.content(), /Auditoria · Financeiro/);
    assert.doesNotMatch(page.content(), /Caixa do pátio · Pátios/);
  } finally { await page.unmount(); }
});

test("Acessos por tela · voltar ao padrão apaga o ajuste com o motivo", async () => {
  const page = await mount();
  try {
    await page.click("Acessos por tela");
    await page.openScreen("Repasses");
    await page.type("text", "Voltou à função");
    await page.submit();
    await page.click("Confirmar");
    assert.deepEqual(page.deletes, [{ url: "/users/operador/permission-grants/g1", body: { reason: "Voltou à função" } }]);
    assert.deepEqual(page.posts, []);
    assert.match(page.content(), /Tela Repasses de volta ao padrão do perfil\./);
  } finally { await page.unmount(); }
});

test("Acessos por tela · tela fixa e pessoa não gerenciável não oferecem ação; recusa vira mensagem", async () => {
  const fixed = await mount();
  try {
    await fixed.click("Acessos por tela");
    await fixed.openScreen("Mapa");
    assert.match(fixed.content(), /não aceita ajuste individual/);
    assert.equal(fixed.buttons("Bloquear tela").length, 0);
  } finally { await fixed.unmount(); }
  const readOnly = await mount("tenant_admin", false);
  try {
    await readOnly.click("Acessos por tela");
    await readOnly.openScreen("Caixa do pátio");
    assert.match(readOnly.content(), /só consulta/);
    assert.equal(readOnly.buttons("Liberar tela").length, 0);
  } finally { await readOnly.unmount(); }
  const refused = await mount("tenant_admin", true, { status: 403, reason: "target_not_manageable" });
  try {
    await refused.click("Acessos por tela");
    await refused.openScreen("Liberações");
    await refused.type("text", "Teste");
    await refused.submit();
    await refused.click("Confirmar");
    assert.match(refused.content(), /Você não pode alterar o acesso desta pessoa/);
  } finally { await refused.unmount(); }
});
