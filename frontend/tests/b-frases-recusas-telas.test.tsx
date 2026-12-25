import assert from "node:assert/strict";
import test, { after } from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { SupplierFormModal } = await import("../src/modules/registry/suppliers/components/SupplierFormModal");
const { ReboqueFormModal } = await import("../src/modules/fleet/reboques/components/ReboqueFormModal");
const { UserFormModal } = await import("../src/modules/users/components/UserFormModal");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;
const errors: string[] = [];
const originalError = console.error;
console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
after(() => { console.error = originalError; assert.deepEqual(errors, []); });
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const permissions = ["users.read", "users.manage", "suppliers:read", "suppliers:update", "provider_vehicles:read", "provider_vehicles:update", "yards:read", "branches:read"];
let requests: { method: string; url: string }[] = [];
function serve(reason: string, status: number) {
  requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    requests.push({ method, url });
    const body = method === "GET" ? { data: { items: [], pagination: { limit: 20, offset: 0, total: 0 } } } : { error: { code: "RECUSA", reason, message: "CORPO CRU NAO EXIBIR" } };
    return new Response(JSON.stringify(body), { status: method === "GET" ? 200 : status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
async function mount(element: React.ReactNode) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org", tenantName: "Organização", tenantStatus: "active", branchId: "fil", branchName: "Filial", role: "Gestor", permissions, enabledModules: ["dashboard"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, element))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); } };
}
async function change(container: MiniDomElement, id: string, value: string) {
  const el = elements(container, (x) => x.getAttribute("id") === id)[0];
  assert.ok(el, `campo ${id}`);
  const handler = propsOf(el).onChange as (event: unknown) => void;
  assert.equal(typeof handler, "function");
  await act(async () => handler({ target: { value } }));
  await settle();
}
async function submit(container: MiniDomElement) {
  const form = elements(container, (el) => el.localName === "form")[0];
  assert.ok(form);
  const handler = propsOf(form).onSubmit as (event: unknown) => void;
  assert.equal(typeof handler, "function");
  await act(async () => handler({ preventDefault() {} }));
  await settle();
}
const supplier = { id: "sup-1", name: "Fornecedor", document: "12345678000190", email: "contato@exemplo.test", phone: null, address: null, category: null, notes: null, isActive: true, status: "active", accessScopes: [{ type: "YARD", resourceId: "yard-1" }], createdAt: "2026-01-01T00:00:00Z" };
const reboque = { id: "reb-1", plate: "ABC1D23", kind: "RAMPA", isActive: true, supplierId: "sup-1", yardId: "yard-1", branchId: null, authorizedUntil: "2026-12-31", createdAt: "2026-01-01T00:00:00Z" };
const user = { id: "usr-1", name: "Administrador", email: "adm@exemplo.test", roles: ["tenant_admin"], branchIds: [], status: "active", createdAt: "2026-01-01T00:00:00Z" };
const context = { token: "token", tenantId: "org", permissions };
for (const [reason, expected] of [
  ["access_scope_requires_yard_or_branch", "Mantenha pelo menos um pátio ou filial vinculado ao fornecedor."],
] as const) {
  test(`formulário de fornecedor mostra ${reason}`, async () => {
    serve(reason, 422);
    const m = await mount(h(SupplierFormModal, { supplier: supplier as never, context, onClose() {}, onSaved() { throw new Error("salvou"); } }));
    try {
      await change(m.container, "supplier-field-name", "Fornecedor atualizado");
      await submit(m.container);
      assert.ok(requests.some((r) => r.method === "PATCH" && r.url.includes("/suppliers/")));
      assert.ok(text(m.container).includes(expected));
      assert.doesNotMatch(text(m.container), /Não foi possível concluir a operação|CORPO CRU NAO EXIBIR|supplier_incomplete|access_scope_requires_yard_or_branch/);
    } finally { await m.unmount(); }
  });
}
for (const [reason, expected] of [
  ["provider_vehicle_incomplete", "Confira o fornecedor e o pátio. No cadastro novo, informe também a validade da autorização."],
  ["branch_yard_mismatch", "A filial não corresponde ao pátio informado. Escolha uma filial do pátio selecionado."],
] as const) {
  test(`formulário de reboque mostra ${reason}`, async () => {
    serve(reason, 422);
    const m = await mount(h(ReboqueFormModal, { reboque: reboque as never, context, onClose() {}, onSaved() { throw new Error("salvou"); } }));
    try {
      await change(m.container, "reboque-plate", "ABC1D24");
      await submit(m.container);
      assert.ok(requests.some((r) => r.method === "PATCH" && r.url.includes("/provider-vehicles/")));
      assert.ok(text(m.container).includes(expected));
      assert.doesNotMatch(text(m.container), /Não foi possível concluir a operação|CORPO CRU NAO EXIBIR|provider_vehicle_incomplete|branch_yard_mismatch/);
    } finally { await m.unmount(); }
  });
}
test("formulário de usuário mostra last_org_wide_admin", async () => {
  serve("last_org_wide_admin", 409);
  const m = await mount(h(UserFormModal, { user: user as never, context, onClose() {}, onSaved() { throw new Error("salvou"); } }));
  try {
    await submit(m.container);
    assert.ok(requests.some((r) => r.method === "PATCH" && r.url.includes("/users/")));
    assert.match(text(m.container), /Esta pessoa é a única que administra a empresa inteira\. Dê esse acesso a outra pessoa antes de alterar seu cadastro\./);
    assert.doesNotMatch(text(m.container), /Conflito de dados\. Recarregue|CORPO CRU NAO EXIBIR|last_org_wide_admin/);
  } finally { await m.unmount(); }
});

async function toggle(container: MiniDomElement, id: string) {
  const el = elements(container, (x) => x.getAttribute("id") === id)[0];
  assert.ok(el, `campo ${id}`);
  const handler = propsOf(el).onChange as (event: unknown) => void;
  assert.equal(typeof handler, "function");
  await act(async () => handler({ target: { checked: true } }));
  await settle();
}

test("criação de pessoa mostra scope_type_not_allowed", async () => {
  serve("scope_type_not_allowed", 422);
  const m = await mount(h(UserFormModal, { user: null, context, wholeCompany: true, onClose() {}, onSaved() { throw new Error("salvou"); } }));
  try {
    await change(m.container, "user-field-name", "Pessoa Exemplo");
    await change(m.container, "user-field-email", "pessoa@exemplo.test");
    await change(m.container, "user-field-cpf", "52998224725");
    await toggle(m.container, "user-field-roles");
    await toggle(m.container, "user-field-scope-organization");
    await submit(m.container);
    assert.ok(requests.some((r) => r.method === "POST" && /\/users$/.test(r.url)));
    assert.match(text(m.container), /Ao criar a pessoa, escolha empresa inteira, filial ou pátio\. Outros locais podem ser escolhidos depois, na edição\./);
    assert.doesNotMatch(text(m.container), /Não foi possível concluir a operação|CORPO CRU NAO EXIBIR|scope_type_not_allowed/);
  } finally { await m.unmount(); }
});

test("edição do alcance mostra last_org_wide_admin", async () => {
  requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    requests.push({ method, url });
    const isPut = method === "PUT";
    const body = isPut ? { error: { code: "CONFLICT", reason: "last_org_wide_admin", message: "CORPO CRU NAO EXIBIR" } }
      : method === "PATCH" ? { data: user }
      : url.includes("/access-scope") ? { data: { scopes: [] } }
      : { data: { items: [], pagination: { limit: 20, offset: 0, total: 0 } } };
    return new Response(JSON.stringify(body), { status: isPut ? 409 : 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const m = await mount(h(UserFormModal, { user: user as never, context, wholeCompany: true, onClose() {}, onSaved() { throw new Error("salvou"); } }));
  try {
    const btn = elements(m.container, (el) => el.localName === "button" && /Ajustar escopo de acesso/.test(text(el)))[0];
    assert.ok(btn);
    const click = propsOf(btn).onClick as () => void;
    await act(async () => click());
    await settle();
    await submit(m.container);
    assert.ok(requests.some((r) => r.method === "PUT" && r.url.includes("/access-scope")));
    assert.match(text(m.container), /Esta pessoa é a única que administra a empresa inteira\. Dê esse acesso a outra pessoa antes de alterar seu acesso\./);
    assert.doesNotMatch(text(m.container), /Não foi possível salvar o escopo de acesso|CORPO CRU NAO EXIBIR|last_org_wide_admin/);
  } finally { await m.unmount(); }
});

test("cadastro de fornecedor mostra supplier_incomplete", async () => {
  requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    requests.push({ method, url });
    const items = /\/yards(?:\?|$)/.test(url) ? [{ id: "yard-1", name: "Pátio teste" }] : [];
    const body = method === "GET" ? { data: { items, pagination: { limit: 20, offset: 0, total: items.length } } }
      : { error: { code: "SUPPLIER_INVALID", reason: "supplier_incomplete", message: "CORPO CRU NAO EXIBIR" } };
    return new Response(JSON.stringify(body), { status: method === "GET" ? 200 : 422, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const m = await mount(h(SupplierFormModal, { supplier: null, context, onClose() {}, onSaved() { throw new Error("salvou"); } }));
  try {
    await change(m.container, "supplier-field-name", "Fornecedor teste");
    await change(m.container, "supplier-field-document", "12345678000190");
    await change(m.container, "supplier-field-email", "teste@exemplo.test");
    const label = elements(m.container, (el) => el.localName === "label" && text(el).includes("Pátio teste"))[0];
    assert.ok(label, "opção de pátio carregada");
    const checkbox = elements(label, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
    assert.ok(checkbox);
    const handler = propsOf(checkbox).onChange as (event: unknown) => void;
    await act(async () => handler({ target: { checked: true } }));
    await settle();
    await submit(m.container);
    assert.ok(requests.some((r) => r.method === "POST" && /\/suppliers$/.test(r.url)));
    assert.match(text(m.container), /Informe o documento e pelo menos um contato: telefone ou e-mail\./);
    assert.doesNotMatch(text(m.container), /Não foi possível concluir a operação|CORPO CRU NAO EXIBIR|supplier_incomplete/);
  } finally { await m.unmount(); }
});
