import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3E — Operadores de Campo no padrão: cabeçalho da biblioteca, cartões que filtram, linha que abre o
// detalhe, os estados e nenhuma coordenada na tela. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const { act } = await import("react");

function confere(value: unknown, message = "a condição do teste vale"): asserts value {
  assert.ok(value, message);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const LOCATIONS = ["available", "on_route", "paused"].map((status, i) => ({
  id: `loc-${i}`, operatorUserId: `user-${i}`, displayName: `Pessoa de Campo ${i}`, teamName: "Equipe Um", status,
  latitude: -23.55052, longitude: -46.63331, capturedAt: new Date(Date.now() - 60_000).toISOString(),
}));

type Mode = "ok" | "fail";

async function montar(cenario: { permissions?: readonly string[]; mode?: Mode; locations?: readonly object[] } = {}) {
  const server = { mode: cenario.mode ?? ("ok" as Mode) };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes("/field-locations/latest")) return json({ data: [] });
    if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
    return json({ data: cenario.locations ?? LOCATIONS });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { FieldOperatorsPage } = await import("../src/modules/dispatch/pages/FieldOperatorsPage");

  const permissions = [...(cenario.permissions ?? ["field_dispatch:read", "field_location:read"])];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "branch",
  }));

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/field-operators"]}>
        <AuthProvider><TenantProvider><PermissionProvider><FieldOperatorsPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const valor = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const botao = (texto: string) => elements(doc.body, (el) => el.localName === "button" && el.textContent.trim() === texto)[0];
  const clicar = async (el: MiniDomElement | undefined) => {
    confere(el, "o alvo do clique existe");
    await act(async () => { el.click(); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { byClass, rows, card, valor, state, botao, clicar, fechar };
}

test("operadores: cabeçalho da biblioteca, cartões que filtram e linha que abre o detalhe sem coordenada", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("pat-page-header").length, 1);
  assert.deepEqual(["Disponíveis", "Em atendimento", "Em pausa", "Fora de operação"].map(tela.valor), ["1", "1", "1", "0"]);
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Em pausa"));
  assert.equal(tela.rows().length, 1);
  assert.equal(tela.card("Em pausa").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.rows()[0]);
  const detalhe = tela.byClass("pat-ab-detail-row")[0]!.textContent;
  confere(detalhe.includes("Equipe Um"));
  assert.doesNotMatch(detalhe, /23[.,]55|46[.,]63/);
  await tela.fechar();
});

test("operadores: vazio, erro e sem acesso à localização em painel de estado", async () => {
  const vazio = await montar({ locations: [] });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();

  const erro = await montar({ mode: "fail" });
  assert.equal(erro.state("error"), 1);
  assert.equal(erro.valor("Disponíveis"), "—");
  await erro.fechar();

  const negado = await montar({ mode: "fail", permissions: ["field_dispatch:read"] });
  assert.equal(negado.state("forbidden"), 1);
  assert.equal(negado.byClass("pat-kpi").length, 0);
  await negado.fechar();
});

test("sidebar das ondas: operadores abre o resultado sem campo próprio", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const tela = await montar();
  try {
    assert.equal(elements(doc.body, (el) => el.localName === "input" && el.getAttribute("type") === "search").length, 0);
    const found = await findPaletteItems("Pessoa de Campo 2");
    assert.equal(found.length, 1);
    await act(async () => found[0]!.open());
    assert.equal(tela.rows().length, 1);
    assert.ok(tela.byClass("pat-ab-detail-row")[0]?.textContent.includes("Pessoa de Campo 2"));
    assert.ok(tela.byClass("pat-filtro-chip").length > 0);
  } finally { await tela.fechar(); }
  const denied = await montar({ permissions: [] });
  try { assert.deepEqual(await findPaletteItems("Pessoa de Campo 2"), []); }
  finally { await denied.fechar(); }
});

test("operadores: cartões, gráfico e lista nessa ordem; barra filtra e segundo clique limpa", async () => {
  const tela = await montar();
  try {
    const groups = elements(doc.body, (el) => /\bpat-kpi-row\b/.test(el.getAttribute("class") ?? "") || el.getAttribute("aria-label") === "Quantidade de operadores por situação" || el.getAttribute("class") === "pat-ab-table");
    assert.deepEqual(groups.map((el) => el.localName === "table" ? "lista" : el.getAttribute("aria-label") ? "gráfico" : "cartões"), ["cartões", "gráfico", "lista"]);
    const bars = elements(doc.body, (el) => el.localName === "button" && el.getAttribute("data-alvo") === "engaged");
    assert.equal(bars.length, 1);
    await tela.clicar(bars[0]);
    assert.equal(tela.rows().length, 1);
    assert.equal(bars[0]!.getAttribute("aria-pressed"), "true");
    assert.ok(tela.byClass("pat-filtro-chip").length > 0);
    await tela.clicar(bars[0]);
    assert.equal(tela.rows().length, 3);
    assert.equal(bars[0]!.getAttribute("aria-pressed"), "false");
  } finally { await tela.fechar(); }
});

test("operadores: sem leitura das posições esconde dados e exportação", async () => {
  const tela = await montar({ permissions: ["field_dispatch:read"] });
  try {
    assert.equal(tela.state("forbidden"), 1);
    assert.equal(tela.rows().length, 0);
    assert.equal(tela.botao("Exportar CSV"), undefined);
    assert.equal(elements(doc.body, (el) => el.getAttribute("aria-label") === "Quantidade de operadores por situação").length, 0);
  } finally { await tela.fechar(); }
});
