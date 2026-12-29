import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 2A — a vista de pessoas duplicadas nos estados do padrão: sem acesso, vazio, erro,
// desatualizado, e a linha que abre o detalhe por clique e teclado. (Pessoas é coberta em cltelacadequipes.)
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";
const person = (id: string, name: string) => ({
  id, kind: "PERSON", displayName: name, documentType: "CPF", document: "***.000.000-**", identityConfidence: "CONFIRMED", isActive: true,
  documents: [], contacts: [], kinds: ["CLIENT"], createdAt: AT, updatedAt: AT,
});
const par = { target: person("pe-1", "Pessoa Um"), merged: person("pe-2", "Pessoa Um Silva"), signals: ["same_name", "same_phone"] };

type Modo = "ok" | "vazio" | "erro";

async function montar(permissions: string[], inicial: Modo) {
  const servidor = { modo: inicial };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://local");
    if ((init?.method ?? "GET") !== "GET") return json({ data: null });
    if (servidor.modo === "erro") return json({ error: { message: "falhou" } }, 500);
    const vazio = servidor.modo === "vazio";
    if (url.pathname.endsWith("/parties/duplicates")) return json({ data: { rows: vazio ? [] : [par], total: vazio ? 0 : 1, page: 1, pageSize: 25, pending: vazio ? 0 : 1, truncated: false } });
    if (url.pathname.endsWith("/parties/merges")) return json({ data: [] });
    return json({ data: {} });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { PessoasPage } = await import("../src/modules/registry/parties/pages/PessoasPage");

  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", role: "Gestor Operacional", permissions, enabledModules: [], scope: "tenant",
  }));
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/cadastros/pessoas?vista=duplicadas"]}>
        <AuthProvider><TenantProvider><PermissionProvider><PessoasPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim() === texto)[0];
  return {
    container, servidor, state, botao,
    rows: () => all((el) => el.getAttribute("data-row-key") !== null),
    detalhe: () => all((el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-ab-detail-row")).length,
    async clicar(alvo: MiniDomElement | undefined) {
      assert.ok(alvo, "o alvo do clique existe");
      await act(async () => { alvo.click(); });
      await esperar();
    },
    async tecla(alvo: MiniDomElement, key: string) {
      await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
      await esperar();
    },
    async fechar() { await act(async () => { root.unmount(); }); doc.body.removeChild(container); },
  };
}

test("duplicadas: sem parties:merge é o painel de acesso não permitido", async () => {
  const tela = await montar(["parties:read"], "ok");
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(tela.rows().length, 0);
  await tela.fechar();
});

test("duplicadas: fila vazia usa o painel de vazio", async () => {
  const tela = await montar(["parties:read", "parties:merge"], "vazio");
  assert.equal(tela.state("empty"), 1);
  await tela.fechar();
});

test("duplicadas: primeira leitura com 500 é erro com Tentar de novo, sem números nem lista", async () => {
  const tela = await montar(["parties:read", "parties:merge"], "erro");
  assert.equal(tela.state("error"), 1);
  assert.equal(tela.state("empty"), 0);
  assert.equal(tela.rows().length, 0);
  tela.servidor.modo = "ok";
  await tela.clicar(tela.botao("Tentar de novo"));
  assert.equal(tela.state("error"), 0);
  assert.equal(tela.rows().length, 1);
  await tela.fechar();
});

test("duplicadas: linha abre o detalhe por clique e teclado; 500 depois mantém os dados com o aviso", async () => {
  const tela = await montar(["parties:read", "parties:merge"], "ok");
  const linha = tela.rows()[0]!;
  assert.equal(tela.detalhe(), 0);
  await tela.clicar(linha);
  assert.equal(tela.detalhe(), 1);
  await tela.tecla(tela.rows()[0]!, "Enter");
  assert.equal(tela.detalhe(), 0);
  await tela.tecla(tela.rows()[0]!, "Enter");
  assert.equal(tela.detalhe(), 1);
  // A leitura seguinte (depois de unir) falha: a fila fica, com o aviso de dados desatualizados.
  const motivo = elements(tela.container, (el) => el.localName === "input")[0]!;
  await (async () => { const { act } = await import("react"); await act(async () => { (propsOf(motivo).onChange as (e: unknown) => void)({ target: { value: "Conferido" } }); }); })();
  tela.servidor.modo = "erro";
  await tela.clicar(tela.botao("Unir cadastros"));
  assert.equal(tela.state("stale"), 1);
  assert.equal(tela.rows().length, 1);
  await tela.fechar();
});
