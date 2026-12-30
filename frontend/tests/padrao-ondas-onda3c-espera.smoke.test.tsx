import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3C — Área de espera no padrão: cabeçalho da biblioteca, cartões que filtram, os estados, a lista
// mantida com aviso quando a releitura falha, e a decisão só para quem tem a permissão. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc } = installMiniDom();
const { act } = await import("react");

function confere(value: unknown, message = "a condição do teste vale"): asserts value {
  assert.ok(value, message);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";
const issue = (id: string, severity: string, state: string) => ({
  id, importBatchId: "lote-1", sourceTable: "veiculos", issueCode: "DATE_IMPOSSIBLE", severity, state, reason: "placa_fora_do_formato",
  resolutionNote: null, resolvedBy: null, resolvedAt: null, createdAt: AT,
});
const ISSUES = [issue("iss-1", "blocking", "open"), issue("iss-2", "review", "open"), issue("iss-3", "info", "resolved")];

type Mode = "ok" | "fail" | "denied";

async function montar(cenario: { permissions?: readonly string[]; mode?: Mode; issues?: readonly object[] } = {}) {
  const server = { mode: cenario.mode ?? ("ok" as Mode) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      server.mode = "fail";
      return json({ data: {} });
    }
    if (!String(input).includes("/legacy-import/issues")) return json({ items: [] });
    if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
    if (server.mode === "denied") return json({ error: { message: "sem acesso" } }, 403);
    const query = new URL(String(input), "http://servidor").searchParams;
    const all = cenario.issues ?? ISSUES;
    const selected = query.get("situation") === "blocking" ? all.slice(0, 1) : all;
    return json({ data: selected, view: { total: selected.length, open: 2, blocking: 1, review: 1, decided: 1 } });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { LegacyHoldsPage } = await import("../src/modules/legacy-archive/pages/LegacyHoldsPage");

  const permissions = [...(cenario.permissions ?? ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"])];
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
      <MemoryRouter initialEntries={["/legacy-import/holds"]}>
        <AuthProvider><TenantProvider><PermissionProvider><LegacyHoldsPage /></PermissionProvider></TenantProvider></AuthProvider>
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

test("espera: cabeçalho da biblioteca e cartões que contam, filtram e saem com um clique", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  assert.deepEqual(["Abertas", "Bloqueantes", "Para revisão", "Decididas"].map(tela.valor), ["2", "1", "1", "1"]);
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Bloqueantes"));
  assert.equal(tela.rows().length, 1);
  assert.equal(tela.card("Bloqueantes").getAttribute("aria-pressed"), "true");
  const chip = tela.byClass("pat-filtro-chip")[0]!;
  await tela.clicar(elements(chip, (el) => el.localName === "button")[0]);
  assert.equal(tela.rows().length, 3);
  await tela.fechar();
});

test("espera: decidir só aparece para quem tem a permissão", async () => {
  const leitor = await montar({ permissions: ["legacy_import:read"] });
  await leitor.clicar(leitor.rows()[0]);
  confere(leitor.byClass("pat-ab-detail-row")[0]);
  confere(!leitor.botao("Resolver"));
  await leitor.fechar();
  // Sem a chave da fila de espera, a chave de decidir sozinha não basta (mesmo predicado do servidor).
  const semFila = await montar({ permissions: ["legacy_import:read", "legacy_import:hold_resolve"] });
  await semFila.clicar(semFila.rows()[0]);
  confere(!semFila.botao("Resolver"));
  await semFila.fechar();
  const gestor = await montar();
  await gestor.clicar(gestor.rows()[0]);
  confere(gestor.botao("Resolver"));
  confere(gestor.botao("Aceitar no arquivo"));
  await gestor.fechar();
});

test("espera: vazio, erro e sem permissão em painel de estado", async () => {
  const vazio = await montar({ issues: [] });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();

  const erro = await montar({ mode: "fail" });
  assert.equal(erro.state("error"), 1);
  assert.equal(erro.state("empty"), 0);
  assert.equal(erro.valor("Abertas"), "—");
  await erro.fechar();

  const negado = await montar({ mode: "denied" });
  assert.equal(negado.state("forbidden"), 1);
  assert.equal(negado.byClass("pat-kpi").length, 0);
  assert.equal(negado.rows().length, 0);
  await negado.fechar();
});
