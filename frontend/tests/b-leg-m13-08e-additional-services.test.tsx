import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M13-08e — "Minha assinatura" mostra o catálogo de serviços adicionais configurado pela plataforma: a mesma seção
// nas 3 composições, preço vindo do texto da API, estados, e resposta atrasada de outra organização descartada.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { MySubscriptionPage } = await import("../src/modules/settings/subscription/MySubscriptionPage");
const { MySubscriptionViewA } = await import("../src/modules/settings/subscription/components/MySubscriptionViewA");
const { MySubscriptionViewB } = await import("../src/modules/settings/subscription/components/MySubscriptionViewB");
const { MySubscriptionViewC } = await import("../src/modules/settings/subscription/components/MySubscriptionViewC");
const { adaptAdditionalServicesResponse } = await import("../src/modules/settings/subscription/my-subscription.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

/** Valores que não existem em nenhuma constante da interface. */
const SERVICE = { code: "svc-teste", label: "Serviço Zeta de teste", description: "Descrição Ômega do serviço de teste.", unitPrice: "4321.09" };
const PRICE_TEXT = /R\$\s4\.321,09/;
const onRetry = () => undefined;
const readyModel = { state: "ready" as const, items: [SERVICE], stale: false, organizationKey: "org-a", onRetry };

const VIEWS = { A: MySubscriptionViewA, B: MySubscriptionViewB, C: MySubscriptionViewC } as const;

test("T-08E-04 as 3 aparências mostram o serviço configurado, com o preço do texto da API e sem botão de pedido", () => {
  for (const [letter, View] of Object.entries(VIEWS)) {
    for (const state of ["ready", "none"] as const) {
      const noop = () => undefined;
      const markup = renderToString(
        h(MemoryRouter, null,
          h(View, { state, screen: null, organizationName: null, stale: false, lastUpdatedAt: null, refreshing: false, open: null, onToggle: noop, onOpen: noop, onClose: noop, onRetry: noop, canSeeUsers: false, copy: null, onCopy: noop, services: readyModel })),
      );
      if (state === "ready") continue; // "ready" sem `screen` não existe na tela; o caso com assinatura é o montado abaixo
      assert.match(markup, /Serviço Zeta de teste/, `${letter} mostra o nome`);
      assert.match(markup, PRICE_TEXT, `${letter} mostra o preço`);
      assert.doesNotMatch(markup, /Solicitar|Contratar|Pedir/, `${letter} sem botão de pedido`);
    }
  }
});

test("T-08E-04 a resposta é lida por allowlist e fora da forma vira erro, nunca lista vazia", () => {
  assert.deepEqual(adaptAdditionalServicesResponse({ data: [{ ...SERVICE, active: true, tenantId: "x" }] }), [SERVICE]);
  assert.deepEqual(adaptAdditionalServicesResponse({ data: [] }), []);
  assert.equal(adaptAdditionalServicesResponse({ data: [{ ...SERVICE, unitPrice: 10 }] }), null);
  assert.equal(adaptAdditionalServicesResponse({}), null);
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const view = {
  period: "2026-11",
  plan: { code: "plus", name: "Plus" },
  usage: { users: { used: 18, included: 20, overLimit: false }, storageGb: { used: 42, included: 50, overLimit: false, measuredAt: "2026-11-13", estimate: true } },
  status: { inGoodStanding: true, overdueSince: null, nextDueDate: null },
  payment: null,
};
const contextFor = (tenantId: string) =>
  JSON.stringify({ tenantId, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions: ["billing:read"], enabledModules: ["dashboard"], scope: "tenant" });

const calls: string[] = [];
function installFetch(services: (count: number) => Response | Promise<Response>) {
  calls.length = 0;
  let count = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/billing/subscription/additional-services")) return services(++count);
    if (url.endsWith("/billing/subscription")) return json(200, { data: view });
    return json(404, {});
  }) as typeof fetch;
}

async function mount(appearance: "A" | "B" | "C") {
  dom.storage.clear();
  dom.intervals.length = 0;
  dom.storage.set(`techsol.aparencia.org-a.${mockSession.user.id}`, JSON.stringify({ "minha-assinatura": appearance }));
  setStoredAuthSession({ ...mockSession, tenant: { id: "org-a", name: "Organização A" }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: ["billing:read"] } });
  dom.storage.set("erp-techsolutions.active-context", contextFor("org-a"));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/administrator/subscription"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(MySubscriptionPage))))));
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const section = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-secao") === "servicos-adicionais")[0];
const row = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-row-key") === SERVICE.code)[0];
const sectionText = (container: MiniDomNode) => text(section(container)).replace(/\u00a0/g, " ");
async function fire(el: MiniDomElement, handler: "onClick" | "onKeyDown", extra: Record<string, unknown> = {}) {
  await act(async () => {
    (propsOf(el)[handler] as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el, ...extra });
  });
  await settle();
}

test("T-08E-04 na tela, escolhas antigas preservam os serviços no desenho B e o detalhe por clique e teclado", async () => {
  for (const letter of ["A", "B", "C"] as const) {
    installFetch(() => json(200, { data: [SERVICE] }));
    const { container, unmount } = await mount(letter);
    try {
      assert.equal(elements(container, (el) => el.hasAttribute("data-aparencia")).length, 1);
      assert.equal(elements(container, (el) => el.getAttribute("data-aparencia") === "B").length, 1, letter);
      assert.ok(section(container), `${letter}: seção presente`);
      assert.match(sectionText(container), /Serviço Zeta de teste.*R\$ 4\.321,09/);
      assert.doesNotMatch(sectionText(container), /Descrição Ômega/);
      await fire(row(container), "onClick");
      assert.match(sectionText(container), /Descrição Ômega/);
      await fire(row(container), "onKeyDown", { key: "Escape" });
      assert.doesNotMatch(sectionText(container), /Descrição Ômega/);
      await fire(row(container), "onKeyDown", { key: "Enter" });
      assert.match(sectionText(container), /Descrição Ômega/);
    } finally {
      await unmount();
    }
  }
});

test("T-08E-04 carregando, vazio, erro com nova tentativa e acesso não permitido", async () => {
  installFetch(() => new Promise<Response>(() => undefined));
  let screen = await mount("A");
  assert.match(sectionText(screen.container), /Carregando os serviços adicionais/);
  await screen.unmount();

  installFetch(() => json(200, { data: [] }));
  screen = await mount("A");
  assert.match(sectionText(screen.container), /Nenhum serviço adicional disponível/);
  await screen.unmount();

  installFetch((count) => (count === 1 ? json(500, {}) : json(200, { data: [SERVICE] })));
  screen = await mount("A");
  assert.match(sectionText(screen.container), /Não foi possível carregar/);
  const [retry] = elements(section(screen.container), (el) => el.localName === "button" && text(el).trim() === "Tentar de novo");
  await fire(retry, "onClick");
  assert.match(sectionText(screen.container), /Serviço Zeta/);
  await screen.unmount();

  installFetch(() => json(403, {}));
  screen = await mount("A");
  assert.match(sectionText(screen.container), /Acesso não permitido/);
  await screen.unmount();
});

test("T-08E-04 resposta atrasada da organização anterior é descartada", async () => {
  const pending: ((response: Response) => void)[] = [];
  installFetch(() => new Promise<Response>((resolve) => pending.push(resolve)));
  const { container, unmount } = await mount("A");
  try {
    assert.equal(pending.length, 1);
    await act(async () => {
      const newValue = contextFor("org-b");
      dom.storage.set("erp-techsolutions.active-context", newValue);
      dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: "erp-techsolutions.active-context", newValue }));
    });
    await settle();
    assert.equal(pending.length, 2, "a troca de organização pede o catálogo de novo");
    await act(async () => pending[1](json(200, { data: [{ ...SERVICE, label: "Serviço da organização B" }] })));
    await act(async () => pending[0](json(200, { data: [{ ...SERVICE, label: "Serviço antigo da organização A" }] })));
    await settle();
    assert.match(sectionText(container), /Serviço da organização B/);
    assert.doesNotMatch(sectionText(container), /Serviço antigo/);
  } finally {
    await unmount();
  }
});
