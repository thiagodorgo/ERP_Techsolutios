import assert from "node:assert/strict";
import test from "node:test";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// Quem paga a remuneração precisa ver o nome de quem recebe, mesmo sem ler o cadastro de profissionais nem o de
// usuários; e lista que não carregou nunca vira "nenhum cadastrado".
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PAYER = ["dashboard:read", "commissions:read", "commissions:settle"];
const PEOPLE = [
  { id: "perfil-ana", userId: "u-ana", fullName: "ANA GUINCHEIRA", isActive: true },
  { id: "perfil-bruno", userId: "u-bruno", fullName: "BRUNO DESLIGADO", isActive: false },
];

async function onScreen(
  run: (view: { root: MiniDomElement; paths: string[]; click: (name: string) => Promise<void> }) => Promise<void>,
  options: { permissions?: readonly string[]; profiles?: () => Response } = {},
) {
  const permissions = options.permissions ?? PAYER;
  const paths: string[] = [];
  dom.storage.clear();
  dom.win.localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify({
    ...mockSession, provider: "local-jwt", accessToken: "tok-1", refreshToken: "ref-1",
    tenant: { id: "org-1", name: "Guincho Exemplo" },
    user: { ...mockSession.user, id: "u-1", roles: ["Financeiro"], backendRoles: ["finance"], permissions },
    mustChangePassword: false,
  }));
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Guincho Exemplo", tenantStatus: "active", branchId: "filial-1", branchName: "Matriz",
    role: "Financeiro", permissions, enabledModules: [], scope: "tenant",
  }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
    paths.push(url.pathname);
    if (url.pathname === "/operator-profiles") {
      const items = PEOPLE.filter((person) => url.searchParams.get("is_active") !== "true" || person.isActive);
      return options.profiles?.() ?? json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    if (url.pathname === "/commissions/statements/summary") {
      return json(200, { data: { items: [{ payee_id: "u-ana", total: 900, count: 1 }, { payee_id: "u-bruno", total: 100, count: 1 }], total: 1000 } });
    }
    return json(403, { error: { code: "FORBIDDEN", message: "x" } });
  }) as typeof fetch;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const settle = async (rounds: number) => {
    for (let i = 0; i < rounds; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/finance/commissions"] }, h(App))));
    for (let i = 0; i < 400 && !/Conferir remunerações/.test(text(container)); i++) await settle(1);
    await settle(12);
    const click = async (name: string) => {
      const found = elements(container, (el) => el.localName === "button" && text(el).includes(name));
      assert.equal(found.length, 1, `botão ${name}`);
      await act(async () => found[0].click());
      await settle(12);
    };
    await run({ root: container, paths, click });
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const dialogText = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog").map(text).join(" ");
const rowsText = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("data-row-key") !== null).map(text).join(" | ");

test("P3: quem só paga vê os nomes no extrato, inclusive de quem já saiu, e escolhe só entre os ativos", async () => {
  await onScreen(async ({ root, paths }) => {
    assert.match(rowsText(root), /ANA GUINCHEIRA/);
    assert.match(rowsText(root), /BRUNO DESLIGADO/);
    assert.match(dialogText(root), /ANA GUINCHEIRA/);
    assert.doesNotMatch(dialogText(root), /BRUNO DESLIGADO/);
    assert.ok(!paths.includes("/users/options"), "não pede a lista de usuários que lhe é recusada");
  });
});

test("P3: lista que falhou diz que não carregou e deixa tentar de novo", async () => {
  let broken = true;
  await onScreen(
    async ({ root, click }) => {
      assert.match(dialogText(root), /Não foi possível carregar os profissionais/);
      assert.doesNotMatch(dialogText(root), /Nenhum profissional/);
      broken = false;
      await click("Tentar de novo");
      assert.match(dialogText(root), /ANA GUINCHEIRA/);
      assert.doesNotMatch(dialogText(root), /Não foi possível/);
    },
    { profiles: () => (broken ? json(503, { error: { code: "X", message: "x" } }) : (undefined as never)) },
  );
});

test("P3: lista vazia de verdade diz que não há profissional ativo", async () => {
  await onScreen(async ({ root }) => assert.match(dialogText(root), /Nenhum profissional ativo nesta organização/), {
    profiles: () => json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } }),
  });
});

test("P3: sem nenhuma das duas permissões a tela não pede a lista e diz por quê", async () => {
  await onScreen(
    async ({ root, paths }) => {
      assert.match(dialogText(root), /Seu perfil não permite escolher o profissional/);
      assert.ok(!paths.includes("/operator-profiles"));
    },
    { permissions: ["dashboard:read", "commissions:read"] },
  );
});
