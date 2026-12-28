import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3B — Checklists no padrão: cabeçalho da biblioteca, cartões e gráfico que filtram, linha que abre o
// detalhe com as ações, os estados, e o que a pessoa digitou que não se perde quando a recarga falha.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";

const dto = (id: string, name: string, category: string) => ({
  id, tenant_id: "t", code: id, name, title: name, description: `Descrição ${name}`, version: 3, schema_version: "1", status: "active",
  is_required: false, category, work_order_type: "", linked_work_order_type: "", module: "", updated_at: AT,
  items: [{ id: `${id}-c1`, label: "Fotos", type: "photo_upload", required: true, order: 0 }],
});
const AVAILABLE = [dto("a1", "Coleta leve", "towing_collection"), dto("a2", "Coleta pesada", "towing_collection"), dto("a3", "Laudo", "technical_evidence")];

const model = (id: string, name: string, type: string, status: string) => ({
  id, tenantId: "t", name, type, status, version: 1, schema: {}, updatedAt: AT,
  components: [{ id: `${id}-c1`, componentKey: "c1", type: "observation", label: "Observações", required: false, orderIndex: 0, config: {} }],
});
const MODELS = [model("m1", "Vistoria de coleta", "towing_collection", "published"), model("m2", "Bancada", "technical_evidence", "inactive")];

type Mode = "ok" | "fail" | "refused" | "hang";

type Cenario = { permissions: readonly string[]; path: string; route: string; page: "runs" | "models" | "runtime" | "editor"; mode?: Mode; empty?: boolean };

async function montar(cenario: Cenario) {
  const server = { mode: cenario.mode ?? ("ok" as Mode), comparison: "ok" as Mode, writes: [] as string[] };
  const fail = (mode: Mode) =>
    mode === "refused" ? json({ error: { message: "sem acesso" } }, 403) : mode === "fail" ? json({ error: { message: "falhou" } }, 500) : null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") server.writes.push(`${method} ${url}`);
    if (url.includes("/comparison")) return fail(server.comparison) ?? json({ data: { run: { id: "r1", status: "in_progress" }, answers: [], attachments: [], markers: [], comparison: { status: "in_progress", divergence: false } } });
    if (server.mode === "hang") return new Promise<Response>(() => {});
    const refused = fail(server.mode);
    if (refused) return refused;
    if (url.includes("/mobile/checklists/available")) return json({ data: cenario.empty ? [] : AVAILABLE });
    if (url.includes("/render")) {
      return json({ data: { id: "a1", name: "Coleta leve", type: "towing_delivery", version: 3, schema: {}, components: [
        { id: "obs", type: "observation", label: "Observações", required: false, orderIndex: 0, config: {} },
        { id: "cmp", type: "comparison", label: "Comparação", required: false, orderIndex: 1, config: {} },
      ] } });
    }
    if (url.includes("/mobile/checklist-runs")) {
      const run = { id: "r1", checklistId: "a1", status: "in_progress", answers: [], attachments: [], markers: [] };
      return json({ data: method === "POST" && url.endsWith("/checklist-runs") ? run : { run, attachments: [], markers: [] } });
    }
    if (url.includes("/tenant/checklist-components")) return json({ data: [] });
    if (/\/tenant\/checklists\/applicability/.test(url)) return json({ data: [] });
    if (/\/tenant\/checklists\/m1/.test(url)) return json({ data: MODELS[0] });
    if (url.includes("/tenant/checklists")) return json({ data: cenario.empty ? [] : MODELS });
    return json({ data: [] });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter, Routes, Route } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const Page = {
    runs: (await import("../src/modules/checklists/pages/ChecklistRunsPage")).ChecklistRunsPage,
    models: (await import("../src/modules/checklists/pages/TenantChecklistsPage")).TenantChecklistsPage,
    runtime: (await import("../src/modules/checklists/pages/ChecklistRuntimePage")).ChecklistRuntimePage,
    editor: (await import("../src/modules/checklists/pages/ChecklistEditorPage")).ChecklistEditorPage,
  }[cenario.page] as () => React.ReactElement;

  const permissions = [...cenario.permissions];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "tenant_checklist"], scope: "branch",
  }));

  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[cenario.path]}>
        <AuthProvider><TenantProvider><PermissionProvider>
          <Routes><Route path={cenario.route} element={<Page />} /></Routes>
        </PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const bar = () => all((el) => el.getAttribute("data-alvo") !== null)[0]!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const clicar = async (alvo: MiniDomElement | undefined) => {
    assert.ok(alvo, "o alvo do clique existe");
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const segundoPlano = async (mode: Mode) => {
    server.mode = mode;
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  const html = () => serialize(container);
  const ordem = (...marcas: string[]) => {
    const texto = html();
    const posicoes = marcas.map((marca) => texto.indexOf(marca));
    assert.ok(posicoes.every((posicao) => posicao >= 0), `blocos presentes: ${posicoes}`);
    assert.deepEqual([...posicoes].sort((a, b) => a - b), posicoes, "cartões, gráfico, lista");
  };
  return { all, act, byClass, botao, rows, row, card, bar, state, clicar, tecla, segundoPlano, esperar, fechar, server, html, ordem };
}

const RUNS = { page: "runs", path: "/operations/checklists", route: "/operations/checklists", permissions: ["checklist_runs:read", "checklist_runs:create"] } as const;
const MODELOS = {
  page: "models", path: "/administrator/checklists", route: "/administrator/checklists",
  permissions: ["tenant_checklists:read", "tenant_checklists:create", "tenant_checklists:update", "checklist_runs:read"],
} as const;

test("operacionais: cabeçalho, ordem dos blocos, linha que abre o detalhe por clique e teclado, cartão, barra e chip", async () => {
  const tela = await montar(RUNS);
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  tela.ordem("pat-kpi-row--5", "ui-proportion-bars", "pat-ab-table");
  assert.equal(tela.rows().length, 3);
  assert.equal(tela.card("Publicados").getAttribute("aria-pressed"), "true");
  assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0));
  assert.equal(tela.botao("Iniciar execução"), undefined);
  await tela.clicar(tela.row("a1"));
  assert.ok(tela.botao("Iniciar execução"));
  assert.match(tela.html(), /Descrição Coleta leve/);
  await tela.tecla(tela.row("a1"), "Escape");
  assert.equal(tela.byClass("pat-ab-detail-row").length, 0);
  await tela.tecla(tela.row("a3"), "Enter");
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1);

  await tela.clicar(tela.card("Evidência técnica"));
  assert.deepEqual(tela.rows().map((el) => el.getAttribute("data-row-key")), ["a3"]);
  assert.equal(tela.card("Evidência técnica").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.bar());
  assert.equal(tela.rows().length, 2);
  assert.match(tela.html(), /Filtro: Guincho — Coleta/);
  await tela.fechar();
});

test("operacionais: sem permissão de iniciar o botão some; vazio; erro; recusa na recarga; desatualizado", async () => {
  const leitura = await montar({ ...RUNS, permissions: ["checklist_runs:read"] });
  await leitura.clicar(leitura.row("a1"));
  assert.equal(leitura.byClass("pat-ab-detail-row").length, 1);
  assert.equal(leitura.botao("Iniciar execução"), undefined);
  await leitura.fechar();

  const vazio = await montar({ ...RUNS, empty: true });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();

  const erro = await montar({ ...RUNS, mode: "fail" });
  assert.equal(erro.state("error"), 1);
  assert.match(erro.card("Publicados").textContent, /—/);
  assert.ok(erro.botao("Tentar de novo"));
  await erro.fechar();

  const tela = await montar(RUNS);
  await tela.segundoPlano("fail");
  assert.equal(tela.state("stale"), 1);
  assert.equal(tela.rows().length, 3);
  await tela.segundoPlano("refused");
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(tela.rows().length, 0);
  assert.equal(tela.byClass("pat-kpi").length, 0);
  await tela.fechar();

  const carregando = await montar({ ...RUNS, mode: "hang" });
  assert.ok(carregando.byClass("ui-skeleton").length > 0);
  await carregando.fechar();
});

test("modelos: ordem dos blocos, detalhe com as ações por permissão, cartão, barra e estados", async () => {
  const tela = await montar(MODELOS);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  tela.ordem("pat-kpi-row--4", "ui-proportion-bars", "pat-ab-table");
  assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0));
  await tela.clicar(tela.row("m1"));
  for (const acao of ["Editar modelo", "Inativar modelo", "Duplicar modelo", "Ver execuções deste modelo"]) assert.ok(tela.botao(acao), acao);
  await tela.clicar(tela.card("Inativos"));
  assert.deepEqual(tela.rows().map((el) => el.getAttribute("data-row-key")), ["m2"]);
  assert.equal(tela.card("Inativos").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.card("Inativos"));
  assert.equal(tela.rows().length, 2);
  await tela.clicar(tela.bar());
  assert.deepEqual(tela.rows().map((el) => el.getAttribute("data-row-key")), ["m1"]);
  assert.match(tela.html(), /Filtro: Guincho — Coleta/);
  await tela.segundoPlano("fail");
  assert.equal(tela.state("stale"), 1);
  await tela.segundoPlano("refused");
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(tela.rows().length, 0);
  assert.equal(tela.botao("Novo modelo"), undefined);
  await tela.fechar();

  const leitura = await montar({ ...MODELOS, permissions: ["tenant_checklists:read"] });
  await leitura.clicar(leitura.row("m1"));
  assert.ok(leitura.botao("Ver modelo"));
  for (const acao of ["Editar modelo", "Inativar modelo", "Duplicar modelo", "Ver execuções", "Novo modelo"]) assert.equal(leitura.botao(acao), undefined, acao);
  await leitura.fechar();

  const vazio = await montar({ ...MODELOS, empty: true });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();
  const erro = await montar({ ...MODELOS, mode: "fail" });
  assert.equal(erro.state("error"), 1);
  await erro.fechar();
});

const EXECUCAO = { page: "runtime", path: "/operations/checklists/a1/run", route: "/operations/checklists/:checklistId/run", permissions: ["checklist_runs:create"] } as const;

test("execução: cabeçalho, falha da comparação mantém o rascunho com o aviso, recusa tira tudo", async () => {
  const tela = await montar(EXECUCAO);
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  const campo = () => tela.all((el) => el.localName === "textarea")[0]!;
  await tela.act(async () => { (propsOf(campo()).onChange as (e: unknown) => void)({ target: { value: "texto digitado" } }); });
  tela.server.comparison = "fail";
  await tela.clicar(tela.botao("Salvar rascunho"));
  assert.equal(tela.state("stale"), 1);
  assert.equal(propsOf(campo()).value, "texto digitado");
  tela.server.comparison = "refused";
  await tela.clicar(tela.botao("Tentar novamente"));
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(tela.all((el) => el.localName === "textarea").length, 0);
  await tela.fechar();

  const erro = await montar({ ...EXECUCAO, mode: "fail" });
  assert.equal(erro.state("error"), 1);
  erro.server.mode = "ok";
  await erro.clicar(erro.botao("Tentar de novo"));
  assert.equal(erro.state("error"), 0);
  assert.ok(erro.botao("Salvar rascunho"));
  await erro.fechar();
});

const EDITOR = { page: "editor", path: "/administrator/checklists/m1", route: "/administrator/checklists/:checklistId", permissions: ["tenant_checklists:read", "tenant_checklists:update"] } as const;

test("editor: recarregar com erro mantém o rascunho e avisa; recusa mostra acesso não permitido", async () => {
  const tela = await montar(EDITOR);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  const nome = () => tela.all((el) => el.getAttribute("aria-label") === "Nome do modelo")[0]!;
  await tela.act(async () => { (propsOf(nome()).onChange as (e: unknown) => void)({ target: { value: "Nome digitado" } }); });
  tela.server.mode = "fail";
  // Sem a contagem de vistorias a trava fica "não confirmada" e a tela oferece recarregar.
  await tela.clicar(tela.botao("Recarregar o modelo"));
  assert.equal(tela.state("stale"), 1);
  assert.equal(propsOf(nome()).value, "Nome digitado");
  tela.server.mode = "refused";
  await tela.clicar(tela.botao("Tentar novamente"));
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(nome(), undefined);
  await tela.fechar();

  const erro = await montar({ ...EDITOR, mode: "fail" });
  assert.equal(erro.state("error"), 1);
  await erro.fechar();
});
