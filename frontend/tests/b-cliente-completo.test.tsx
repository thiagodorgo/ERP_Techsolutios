import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// T-44 — o cliente não é enviado sem documento e sem um contato, na página de Clientes e na Nova OS; o documento
// aparece pontuado e, sem mudança, não volta ao servidor na edição. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ClientesPage } = await import("../src/modules/registry/customers/pages/ClientesPage");
const { WorkOrderCreatePage } = await import("../src/modules/work-orders/pages/WorkOrderCreatePage");
const { CustomerFormModal } = await import("../src/modules/registry/customers/components/CustomerFormModal");
const { adaptCustomerResponse } = await import("../src/modules/registry/customers/customers.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

let sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    sent.push({ method, path, body });
    return reply(201, { data: { id: "c-1", name: body.name } });
  }
  return reply(200, { data: [], items: [], pagination: { limit: 20, offset: 0, total: 0 } });
}) as typeof fetch;

const PERMISSIONS = ["customers:read", "customers:create", "customers:update", "work_orders:read", "work_orders:create"];

async function mount(node: React.ReactNode) {
  sent = [];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: PERMISSIONS } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Operação", permissions: PERMISSIONS, enabledModules: ["work-orders", "customers"], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AuthProvider><TenantProvider><PermissionProvider>{node}</PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  return async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  };
}

const all = (match: (el: MiniDomElement) => boolean) => elements(dom.doc.body, match);
const one = (match: (el: MiniDomElement) => boolean, what: string) => {
  const found = all(match)[0];
  assert.ok(found, `${what} na tela: ${text(dom.doc.body)}`);
  return found;
};
const field = (name: string) => one((el) => el.getAttribute("id") === `customer-field-${name}`, `campo ${name}`);
const change = async (name: string, value: string) => {
  await act(async () => (propsOf(field(name)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
};
const click = async (match: (el: MiniDomElement) => boolean, what: string) => {
  await act(async () => (propsOf(one(match, what)).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const submit = async () => {
  const form = one((el) => el.localName === "form" && elements(el, (child) => child.getAttribute("id") === "customer-field-name").length > 0, "formulário do cliente");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const says = (phrase: string) => assert.ok(text(dom.doc.body).includes(phrase), `esperava "${phrase}" em: ${text(dom.doc.body)}`);

async function refusesIncompleteThenSends() {
  await change("name", "Cliente Fictício");
  await submit();
  assert.equal(sent.length, 0, "sem documento e sem contato, nada sai da tela");
  says("Informe o CPF ou o CNPJ.");
  says("Informe um contato (telefone ou e-mail).");
  await change("document", "529.982.247-25");
  await submit();
  assert.equal(sent.length, 0, "sem contato, nada sai da tela");
  await change("document", "");
  await change("email", "c@example.com");
  await submit();
  assert.equal(sent.length, 0, "sem documento, nada sai da tela");
  await change("document", "529.982.247-25");
  await submit();
  assert.deepEqual(sent.map((call) => [call.method, call.path, call.body.document, call.body.email]), [["POST", "/customers", "529.982.247-25", "c@example.com"]]);
}

test("T-44 página de Clientes: não envia cliente incompleto", async () => {
  const unmount = await mount(<ClientesPage />);
  await click((el) => el.localName === "button" && text(el).trim() === "Novo cliente", "botão Novo cliente");
  await refusesIncompleteThenSends();
  await unmount();
});

test("T-44 Nova OS: o cadastro rápido não envia cliente incompleto", async () => {
  const unmount = await mount(<WorkOrderCreatePage />);
  await click((el) => el.getAttribute("aria-label") === "Cadastrar novo cliente", "botão de novo cliente");
  await refusesIncompleteThenSends();
  await unmount();
});

test("T-44 edição: documento pontuado na tela e não reenviado quando não muda", async () => {
  const customer = adaptCustomerResponse({ data: { id: "c-9", name: "Cliente Fictício", document: "12345678000195", phone: "11999990000" } });
  assert.equal(customer?.document, "12.345.678/0001-95");
  const unmount = await mount(<CustomerFormModal customer={customer} context={{ tenantId: "org-a", permissions: PERMISSIONS }} onClose={() => undefined} onSaved={() => undefined} />);
  assert.equal(propsOf(field("document")).value, "12.345.678/0001-95");
  await change("name", "Novo nome");
  await submit();
  assert.deepEqual(sent.map((call) => [call.method, call.body.name, "document" in call.body]), [["PATCH", "Novo nome", false]]);
  await unmount();
});

test("T-44 edição de cliente antigo sem documento nem contato: mudar o nome salva", async () => {
  const customer = adaptCustomerResponse({ data: { id: "c-8", name: "Cliente Antigo" } });
  const unmount = await mount(<CustomerFormModal customer={customer} context={{ tenantId: "org-a", permissions: PERMISSIONS }} onClose={() => undefined} onSaved={() => undefined} />);
  await change("name", "Cliente Antigo 2");
  await submit();
  assert.deepEqual(sent.map((call) => [call.method, call.body.name]), [["PATCH", "Cliente Antigo 2"]]);
  await unmount();
});

test("T-44 edição: apagar o documento ou o último contato é recusado", async () => {
  const customer = adaptCustomerResponse({ data: { id: "c-9", name: "Cliente Fictício", document: "12345678000195", phone: "11999990000" } });
  const unmount = await mount(<CustomerFormModal customer={customer} context={{ tenantId: "org-a", permissions: PERMISSIONS }} onClose={() => undefined} onSaved={() => undefined} />);
  await change("document", "");
  await change("phone", "");
  await submit();
  assert.equal(sent.length, 0);
  says("Informe o CPF ou o CNPJ.");
  says("Informe um contato (telefone ou e-mail).");
  await unmount();
});
