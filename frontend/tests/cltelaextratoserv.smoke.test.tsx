import assert from "node:assert/strict";
import test from "node:test";

import React from "react";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// B-PADRAO-ONDAS-WEB 1E e 1B — Extrato do Profissional e Serviços no padrão: cabeçalho da biblioteca, cartões e gráficos
// que filtram, linha que abre o detalhe com as ações, os cinco estados e as mesmas permissões e somas de antes.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";

type Row = { readonly id: string } & Readonly<Record<string, unknown>>;
type Mode = "ok" | "fail" | "hang" | "refused" | "expired";
type Cenario = { permissions?: readonly string[]; mode?: Mode; items?: readonly Row[]; total?: number; extra?: Readonly<Record<string, unknown>>; url?: string };
type Tela = { readonly api: string; readonly permissions: readonly string[]; readonly items: readonly Row[]; readonly url: string; readonly extra: Readonly<Record<string, unknown>>; readonly render: () => Promise<React.ReactNode> };

// ── Extrato ──
const PROF = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const entry = { operatorProfileId: PROF, currency: "BRL", installmentNumber: 1, installmentTotal: 1, competencia: "2026-06", settledAt: null, sourceType: "manual", createdAt: AT };
const ENTRIES: readonly Row[] = [
  { ...entry, id: "e1", groupId: "g1", entryType: "remuneration", direction: "credit", description: "Comissão de junho", amount: 1000, dueDate: "2026-06-05T12:00:00.000Z", status: "settled", settledAt: "2026-06-06T12:00:00.000Z", runningBalance: 1000 },
  { ...entry, id: "e2", groupId: "g2", entryType: "adjustment", direction: "debit", description: "Adiantamento", amount: 200, installmentTotal: 2, dueDate: "2026-06-10T12:00:00.000Z", status: "pending", runningBalance: 800 },
  { ...entry, id: "e3", groupId: "g2", entryType: "adjustment", direction: "debit", description: "Adiantamento", amount: 200, installmentNumber: 2, installmentTotal: 2, dueDate: "2026-07-10T12:00:00.000Z", status: "pending", runningBalance: 600 },
  { ...entry, id: "e4", groupId: "g4", entryType: "fine", direction: "debit", description: null, amount: 50, dueDate: "2026-07-20T12:00:00.000Z", status: "cancelled", runningBalance: 600 },
];
const EXTRATO: Tela = {
  api: "/professional-statements",
  permissions: ["professional_statements:read", "professional_statements:create", "professional_statements:update"],
  items: ENTRIES,
  url: `/fleet/statement/${PROF}`,
  extra: { operatorProfileId: PROF, professionalName: "Profissional Um", manageable: true, summary: { currentBalance: 600, totalDebits: 400, totalCredits: 1000, count: 4 } },
  render: async () => {
    const { Route, Routes } = await import("react-router-dom");
    const { ExtratoProfissionalPage } = await import("../src/modules/fleet/statement/pages/ExtratoProfissionalPage");
    return (
      <Routes>
        <Route path="/fleet/statement" element={<ExtratoProfissionalPage />} />
        <Route path="/fleet/statement/:operatorProfileId" element={<ExtratoProfissionalPage />} />
      </Routes>
    );
  },
};

// ── Serviços ──
const service = { description: null, serviceType: "reboque", requiresDestination: true, estimatedDurationMinutes: 90, basePrice: 150, pricingMode: "fixed", isVehicleService: true, custodyProfileId: null, custodyProfileName: null, status: "active", isActive: true, createdAt: AT, updatedAt: AT };
const SERVICES: readonly Row[] = [
  { ...service, id: "s1", name: "Guincho leve", category: "Remoção", description: "Descrição sintética inteira", custodyProfileId: "p1", custodyProfileName: "Perfil de custódia" },
  { ...service, id: "s2", name: "Guincho pesado", category: " remoção " },
  { ...service, id: "s3", name: "Troca de pneu", category: "Socorro", serviceType: "socorro", basePrice: null, pricingMode: "on_estimate" },
  { ...service, id: "s4", name: "Serviço antigo", category: null, pricingMode: null, basePrice: null, isActive: false },
];
const SERVICOS: Tela = {
  api: "/service-catalog",
  permissions: ["service_catalog:read", "service_catalog:create", "service_catalog:update"],
  items: SERVICES,
  url: "/cadastros/servicos",
  extra: { hasActiveCustodyLink: true },
  render: async () => {
    const { ServicosPage } = await import("../src/modules/registry/service-catalog/pages/ServicosPage");
    return <ServicosPage />;
  },
};

async function montar(alvo: Tela, cenario: Cenario = {}) {
  const server = {
    mode: cenario.mode ?? ("ok" as Mode),
    items: cenario.items ?? alvo.items,
    extra: { ...alvo.extra, ...cenario.extra },
    writes: [] as { url: string; method: string; body: unknown }[],
    write: null as null | (() => Response),
    held: null as null | Promise<void>,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (url.includes("/auth/refresh")) return json({ error: { message: "sessão encerrada" } }, 401);
    if (method !== "GET") {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      server.writes.push({ url, method, body });
      if (server.write) return server.write();
      const id = url.split("/").pop();
      if (method === "DELETE") {
        server.items = server.items.filter((item) => item.groupId !== id);
        return json({ data: null });
      }
      const next = { ...server.items.find((item) => item.id === id)!, ...body };
      server.items = server.items.map((item) => (item.id === id ? next : item));
      return json({ data: next });
    }
    if (!url.includes(alvo.api)) return json({ items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    if (server.mode === "hang") return new Promise<Response>(() => {});
    if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, 403);
    if (server.mode === "expired") return json({ error: { message: "sessão" } }, 401);
    if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
    // A foto da lista é a do momento do pedido.
    const response = json({ ...server.extra, ...(cenario.total ? { items: server.items, pagination: { limit: 100, offset: 0, total: cenario.total } } : pagedList(url, server.items)) });
    if (server.held) await server.held;
    return response;
  }) as unknown as typeof fetch;

  const { act } = React;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter, useNavigate } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");

  const permissions = [...(cenario.permissions ?? alvo.permissions)];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
  }));

  let navigate: (to: string) => void = () => {};
  function Navegador() {
    navigate = useNavigate();
    return null;
  }

  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  const pagina = await alvo.render();
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[cenario.url ?? alvo.url]}>
        <AuthProvider><TenantProvider><PermissionProvider>{pagina}<Navegador /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim() === texto)[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const clicar = async (el: MiniDomElement | undefined) => {
    assert.ok(el, "o alvo do clique existe");
    await act(async () => { el.click(); });
    await esperar();
  };
  const tick = () => act(async () => { for (const interval of intervals) interval.fn?.(); });
  return {
    server, all, byClass, botao, rows, card, clicar, tick, esperar,
    rowKeys: () => rows().map((el) => el.getAttribute("data-row-key")).sort(),
    row: (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!,
    cardValue: (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent.replace(/\s/g, " "),
    bars: () => all((el) => el.getAttribute("data-alvo") !== null),
    slice: (label: string) => byClass("ui-category-donut__item").find((el) => el.textContent.startsWith(label))!,
    state: (name: string) => all((el) => el.getAttribute("data-state") === name).length,
    detail: () => byClass("pat-ab-detail-row")[0],
    forms: () => all((el) => el.localName === "form").length,
    limparFiltro: () => all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0],
    tecla: async (el: MiniDomElement, key: string) => {
      await act(async () => { (propsOf(el).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
      await esperar();
    },
    segundoPlano: async (mode: Mode) => {
      server.mode = mode;
      await tick();
      await esperar();
    },
    irPara: async (to: string) => {
      await act(async () => navigate(to));
      await esperar();
    },
    digitar: async (id: string, value: string) => {
      const input = all((el) => el.getAttribute("id") === id)[0]!;
      await act(async () => { (propsOf(input).onChange as (e: unknown) => void)({ target: { value } }); });
    },
    enviar: async () => {
      const form = all((el) => el.localName === "form")[0]!;
      await act(async () => { await (propsOf(form).onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} }); });
      await esperar();
    },
    fechar: async () => {
      await act(async () => { root.unmount(); });
      doc.body.removeChild(container);
    },
    html: () => serialize(container),
  };
}

// ── O que as duas telas têm em comum ──
const CASOS = [
  { nome: "extrato", tela: EXTRATO, titulo: "Extrato do Profissional", keys: ["e1", "e2", "e3", "e4"], criar: "Novo ajuste", acao: "Retirar", segredo: /Comissão de junho|Novo ajuste/, props: ["Direção", "Crédito", "Saldo após o lançamento", "Competência06/2026", "Liquidado em06/06/2026", "Lançado em01/06/2026", "Comissão de junho", "Única"] },
  { nome: "serviços", tela: SERVICOS, titulo: "Serviços", keys: ["s1", "s2", "s3", "s4"], criar: "Novo serviço", acao: "Editar", segredo: /Guincho leve|Novo serviço/, props: ["Reboque", "É de veículo?Sim", "Perfil de custódia", "Obrigatório", "StatusDisponível", "Preço fixo", "1h30", "Criado em01/06/2026", "Atualizado em01/06/2026", "Descrição sintética inteira"] },
] as const;

for (const caso of CASOS) {
  const [first, second] = caso.keys;

  test(`${caso.nome}: cabeçalho da biblioteca; linha sem botão que abre um detalhe por vez, por clique e teclado`, async () => {
    const tela = await montar(caso.tela);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header__title")[0]?.textContent, caso.titulo);
    assert.deepEqual(tela.rowKeys(), [...caso.keys]);
    assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0));
    assert.doesNotMatch(tela.byClass("pat-ab-table")[0]!.textContent, /Ações/);
    assert.equal(tela.detail(), undefined);
    await tela.clicar(tela.row(first));
    for (const esperado of caso.props) assert.ok(tela.detail()!.textContent.includes(esperado), esperado);
    await tela.clicar(tela.row(first));
    assert.equal(tela.detail(), undefined);
    for (const key of ["Enter", " "]) {
      await tela.tecla(tela.row(first), key);
      assert.ok(tela.detail(), `abre com "${key}"`);
      await tela.tecla(tela.row(first), "Escape");
      assert.equal(tela.detail(), undefined);
    }
    await tela.clicar(tela.row(first));
    await tela.clicar(tela.row(second));
    assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
    await tela.fechar();
  });

  test(`${caso.nome}: cartões em cima, gráficos no meio, lista embaixo; a barra filtra e mostra o chip`, async () => {
    const tela = await montar(caso.tela);
    const html = tela.html();
    assert.equal(tela.byClass("pat-kpi-row--4").length, 1);
    assert.ok(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"));
    assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"));
    const quantos = Number(elements(tela.bars()[0]!, (el) => el.getAttribute("class") === "ui-proportion-bars__value")[0]!.textContent);
    await tela.clicar(tela.bars()[0]);
    assert.equal(tela.rows().length, quantos);
    assert.ok(quantos < caso.keys.length);
    assert.equal(tela.bars()[0]!.getAttribute("aria-pressed"), "true");
    await tela.clicar(tela.limparFiltro());
    assert.equal(tela.rows().length, caso.keys.length);
    assert.equal(tela.limparFiltro(), undefined);
    await tela.fechar();
  });

  test(`${caso.nome}: carregando, vazio, erro, desatualizado e sem permissão`, async () => {
    const carregando = await montar(caso.tela, { mode: "hang" });
    assert.ok(carregando.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
    assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
    await carregando.fechar();

    const vazio = await montar(caso.tela, { items: [] });
    assert.equal(vazio.state("empty"), 1);
    assert.equal(vazio.bars().length, 0);
    await vazio.fechar();

    const erro = await montar(caso.tela, { mode: "fail" });
    assert.equal(erro.state("error"), 1);
    assert.equal(erro.state("empty"), 0);
    assert.ok(erro.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
    erro.server.mode = "ok";
    await erro.clicar(erro.botao("Tentar de novo"));
    assert.equal(erro.rows().length, caso.keys.length);
    await erro.fechar();

    const negado = await montar(caso.tela, { permissions: [] });
    assert.equal(negado.state("forbidden"), 1);
    assert.equal(negado.rows().length, 0);
    assert.equal(negado.botao(caso.criar), undefined);
    await negado.fechar();
  });

  test(`${caso.nome}: a queda mantém os dados com o aviso; a recusa tira lista, números, detalhe e janela`, async () => {
    for (const recusa of ["refused", "expired"] as const) {
      const tela = await montar(caso.tela);
      const antes = tela.byClass("pat-kpi__value").map((el) => el.textContent);
      await tela.clicar(tela.row(first));
      await tela.clicar(tela.botao(caso.criar));
      assert.equal(tela.forms(), 1);

      for (let vez = 0; vez < 2; vez += 1) {
        await tela.segundoPlano("fail");
        assert.equal(tela.state("stale"), 1);
        assert.equal(tela.rows().length, caso.keys.length);
        assert.deepEqual(tela.byClass("pat-kpi__value").map((el) => el.textContent), antes);
        assert.ok(tela.detail());
        assert.equal(tela.forms(), 1);
      }

      // Uma queda de rede depois da recusa não traz nada de volta.
      for (const mode of [recusa, "fail"] as const) {
        await tela.segundoPlano(mode);
        assert.equal(tela.state("forbidden"), 1, mode);
        assert.equal(tela.state("stale"), 0);
        assert.equal(tela.rows().length, 0);
        assert.equal(tela.byClass("pat-kpi").length, 0);
        assert.equal(tela.bars().length, 0);
        assert.equal(tela.detail(), undefined);
        assert.equal(tela.forms(), 0);
        assert.doesNotMatch(tela.html(), caso.segredo);
      }

      // O 403 se desfaz com uma leitura boa; o 401 encerrou a sessão, e nada volta sem entrar de novo.
      await tela.segundoPlano("ok");
      assert.equal(tela.rows().length, recusa === "refused" ? caso.keys.length : 0, recusa);
      assert.equal(tela.state("forbidden"), recusa === "refused" ? 0 : 1, recusa);
      assert.equal(tela.state("stale"), 0);
      assert.equal(tela.detail(), undefined);
      assert.equal(tela.forms(), 0);
      await tela.fechar();
    }
  });
}

// ── Extrato ──
test("extrato: os cartões mostram as somas do servidor e filtram o que entra nelas", async () => {
  const tela = await montar(EXTRATO);
  assert.equal(tela.cardValue("Saldo corrente"), "+ R$ 600,00");
  assert.equal(tela.cardValue("Total de créditos"), "R$ 1.000,00");
  assert.equal(tela.cardValue("Total de débitos"), "R$ 400,00");
  assert.equal(tela.cardValue("Lançamentos"), "4");
  assert.match(tela.card("Saldo corrente").textContent, /A empresa deve ao profissional/);
  assert.equal(tela.card("Lançamentos").getAttribute("aria-pressed"), "true");
  for (const [label, keys, chip] of [["Saldo corrente", ["e1", "e2", "e3"], "Contam no saldo"], ["Total de créditos", ["e1"], "Créditos"], ["Total de débitos", ["e2", "e3"], "Débitos"]] as const) {
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "false");
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.equal(tela.card("Lançamentos").getAttribute("aria-pressed"), "false");
    assert.ok(tela.html().includes(`Filtro: ${chip}`));
    assert.equal(tela.cardValue("Saldo corrente"), "+ R$ 600,00", "o filtro não muda a soma");
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 4);
  }
  await tela.clicar(tela.card("Total de débitos"));
  await tela.clicar(tela.card("Lançamentos"));
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.slice("Cancelados"));
  assert.deepEqual(tela.rowKeys(), ["e4"]);
  assert.match(tela.html(), /Filtro: Cancelados/);
  await tela.clicar(tela.slice("Cancelados"));
  assert.equal(tela.rows().length, 4);
  await tela.fechar();
});

test("extrato: com mais de uma página, lê todos os lançamentos, sem aviso de corte, e as somas seguem as do servidor", async () => {
  const items = Array.from({ length: 240 }, (_, index) => ({ ...ENTRIES[index % ENTRIES.length], id: `e-${index}` }));
  const tela = await montar(EXTRATO, { items, extra: { summary: { currentBalance: -5000, totalDebits: 9000, totalCredits: 4000, count: 240 } } });
  assert.doesNotMatch(tela.html(), /nos primeiros/);
  assert.equal(tela.cardValue("Saldo corrente"), "− R$ 5.000,00");
  assert.equal(tela.cardValue("Lançamentos"), "240");
  await tela.fechar();
});

test("extrato: lançar e retirar com a permissão e o alcance de antes", async () => {
  const tela = await montar(EXTRATO);
  await tela.clicar(tela.botao("Novo ajuste"));
  assert.equal(tela.forms(), 1);
  await tela.clicar(tela.botao("Cancelar"));
  await tela.clicar(tela.row("e2"));
  assert.match(tela.detail()!.textContent, /Retira o lançamento inteiro, com as 2 parcelas/);
  await tela.clicar(tela.botao("Retirar"));
  assert.deepEqual(tela.server.writes.map((write) => [write.method, write.url]), [["DELETE", "/api/v1/professional-statements/g2"]]);
  assert.deepEqual(tela.rowKeys(), ["e1", "e4"]);
  assert.match(tela.html(), /Lançamento retirado do extrato/);
  assert.equal(tela.detail(), undefined);
  await tela.fechar();

  const READ = "professional_statements:read";
  for (const [cenario, criar, retirar] of [
    [{ permissions: [READ] }, false, false],
    [{ permissions: [READ, "professional_statements:create"] }, true, false],
    [{ permissions: [READ, "professional_statements:update"] }, false, true],
    [{ extra: { manageable: false } }, false, false],
  ] as const) {
    const outra = await montar(EXTRATO, cenario);
    await outra.clicar(outra.row("e2"));
    assert.ok(outra.detail());
    assert.equal(Boolean(outra.botao("Novo ajuste")), criar, JSON.stringify(cenario));
    assert.equal(Boolean(outra.botao("Retirar")), retirar, JSON.stringify(cenario));
    assert.equal(outra.html().includes("Somente consulta"), "extra" in cenario);
    await outra.fechar();
  }
});

test("extrato: depois de retirar, saldo e linhas antigos não voltam pela recarga que falha nem pela que saiu antes", async () => {
  const falha = await montar(EXTRATO);
  await falha.clicar(falha.row("e2"));
  falha.server.mode = "fail";
  await falha.clicar(falha.botao("Retirar"));
  assert.match(falha.html(), /Lançamento retirado do extrato/);
  assert.equal(falha.state("error"), 1);
  assert.equal(falha.cardValue("Saldo corrente"), "—");
  await falha.fechar();

  const atrasada = await montar(EXTRATO);
  let soltar = () => {};
  atrasada.server.held = new Promise<void>((resolve) => { soltar = resolve; });
  await atrasada.tick();
  atrasada.server.held = null;
  await atrasada.clicar(atrasada.row("e2"));
  await atrasada.clicar(atrasada.botao("Retirar"));
  soltar();
  await atrasada.esperar();
  assert.deepEqual(atrasada.rowKeys(), ["e1", "e4"]);
  await atrasada.fechar();
});

test("extrato: sem profissional pede a escolha, e trocar de profissional nunca mostra o extrato do anterior", async () => {
  const semEscolha = await montar(EXTRATO, { url: "/fleet/statement" });
  assert.equal(semEscolha.state("empty"), 1);
  assert.match(semEscolha.html(), /Escolha um profissional acima/);
  assert.equal(semEscolha.byClass("pat-kpi").length, 0);
  await semEscolha.fechar();

  const tela = await montar(EXTRATO);
  tela.server.mode = "fail";
  await tela.irPara(`/fleet/statement/${OTHER}`);
  assert.equal(tela.state("error"), 1);
  assert.equal(tela.state("stale"), 0);
  assert.equal(tela.rows().length, 0);
  assert.doesNotMatch(tela.html(), /Comissão de junho|600,00/);
  await tela.fechar();
});

// ── Serviços ──
test("serviços: cada cartão filtra o número que mostra; clicar de novo e o chip tiram", async () => {
  const tela = await montar(SERVICOS);
  for (const [label, keys] of [["Ativos", ["s1", "s2", "s3"]], ["Inativos", ["s4"]], ["Abrem custódia", ["s1"]], ["Cadastro incompleto", ["s4"]]] as const) {
    assert.equal(tela.cardValue(label), String(keys.length));
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "false");
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.ok(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 4);
  }
  // Um cartão por vez: trocar de cartão não soma os filtros.
  await tela.clicar(tela.card("Inativos"));
  await tela.clicar(tela.card("Abrem custódia"));
  assert.deepEqual(tela.rowKeys(), ["s1"]);
  await tela.clicar(tela.limparFiltro());
  assert.equal(tela.rows().length, 4);
  // Os botões Todos/Ativos/Inativos de antes continuam.
  await tela.clicar(tela.all((el) => el.getAttribute("role") === "tab" && el.textContent === "Inativos")[0]);
  assert.deepEqual(tela.rowKeys(), ["s4"]);
  await tela.clicar(tela.row("s4"));
  assert.match(tela.detail()!.textContent, /Falta completarcategoria, forma de preço/);
  await tela.fechar();
});

test('serviços: categoria com caixa e espaço diferentes é uma barra só, e a lista cortada diz "nos primeiros N"', async () => {
  const tela = await montar(SERVICOS, { total: 240 });
  assert.deepEqual(tela.bars().map((bar) => bar.textContent), ["Remoção2", "Sem categoria1", "Socorro1"]);
  assert.ok(tela.byClass("pat-kpi__hint").every((el) => el.textContent === "nos primeiros 4"));
  assert.equal(tela.html().split("nos primeiros 4 de 240").length - 1, 2);
  await tela.clicar(tela.bars()[0]);
  assert.deepEqual(tela.rowKeys(), ["s1", "s2"]);
  assert.match(tela.html(), /Filtro: Remoção/);
  await tela.fechar();
});

test("serviços: criar, editar, desativar e reativar com a permissão de antes", async () => {
  const tela = await montar(SERVICOS);
  await tela.clicar(tela.botao("Novo serviço"));
  assert.equal(tela.forms(), 1);
  await tela.clicar(tela.botao("Cancelar"));
  await tela.clicar(tela.row("s1"));
  await tela.clicar(tela.botao("Editar"));
  assert.match(tela.html(), /Editar serviço/);
  await tela.clicar(tela.botao("Cancelar"));
  await tela.clicar(tela.botao("Desativar"));
  await tela.clicar(tela.botao("Reativar"));
  assert.deepEqual(tela.server.writes, [
    { method: "PATCH", url: "/api/v1/service-catalog/s1", body: { isActive: false } },
    { method: "PATCH", url: "/api/v1/service-catalog/s1", body: { isActive: true } },
  ]);
  await tela.fechar();

  const READ = "service_catalog:read";
  for (const [permissions, criar, alterar] of [[[READ], false, false], [[READ, "service_catalog:create"], true, false], [[READ, "service_catalog:update"], false, true]] as const) {
    const outra = await montar(SERVICOS, { permissions });
    await outra.clicar(outra.row("s1"));
    assert.ok(outra.detail());
    assert.equal(Boolean(outra.botao("Novo serviço")), criar);
    for (const acao of ["Editar", "Desativar"]) assert.equal(Boolean(outra.botao(acao)), alterar, acao);
    await outra.fechar();
  }
});

test("serviços: o que foi salvo não se desfaz pela recarga que falha nem pela que saiu antes; o aviso de custódia segue", async () => {
  const tela = await montar(SERVICOS, { extra: { hasActiveCustodyLink: false } });
  assert.match(tela.html(), /Nenhum serviço abre custódia/);
  await tela.clicar(tela.row("s1"));
  tela.server.mode = "fail";
  await tela.clicar(tela.botao("Desativar"));
  assert.equal(tela.state("stale"), 1);
  assert.match(tela.row("s1").textContent, /Inativo/);
  assert.equal(tela.cardValue("Inativos"), "2");
  await tela.clicar(tela.botao("Editar"));
  await tela.digitar("service-field-name", "Guincho revisado");
  await tela.enviar();
  assert.match(tela.row("s1").textContent, /Guincho revisado.*Inativo/);

  tela.server.mode = "ok";
  let soltar = () => {};
  tela.server.held = new Promise<void>((resolve) => { soltar = resolve; });
  await tela.tick();
  tela.server.held = null;
  await tela.clicar(tela.botao("Reativar"));
  soltar();
  await tela.esperar();
  assert.match(tela.row("s1").textContent, /Guincho revisado.*Ativo/);
  assert.doesNotMatch(tela.row("s1").textContent, /Inativo/);

  tela.server.write = () => json({ error: { message: "falhou" } }, 500);
  await tela.clicar(tela.botao("Desativar"));
  assert.match(tela.html(), /Não foi possível desativar o serviço Guincho revisado/);
  await tela.fechar();
});

test("serviços: o serviço que cobra a diária não se desativa; o aviso cita os perfis e leva até lá só quem pode ler", async () => {
  for (const podeLer of [true, false]) {
    const tela = await montar(SERVICOS, { permissions: [...SERVICOS.permissions, ...(podeLer ? ["jurisdiction:read"] : [])] });
    const link = () => tela.all((el) => el.localName === "a" && el.getAttribute("href") === "/patios/perfis");
    await tela.clicar(tela.row("s1"));
    assert.equal(link().length, 0);
    tela.server.write = () => json({ error: { code: "CONFLICT", reason: "service_used_as_daily", message: "technical message", details: { profiles: [{ id: "p1", name: "Convênio Um", active: true }, { id: "p2", name: "Convênio Dois", active: false }] } } }, 409);
    await tela.clicar(tela.botao("Desativar"));
    assert.match(tela.html(), /destes perfis: Convênio Um, Convênio Dois \(inativo\)\. Troque antes/);
    assert.doesNotMatch(tela.html(), /Tente novamente|technical message/);
    assert.deepEqual(link().map((el) => el.textContent), podeLer ? ["Abrir Perfis Normativos"] : []);
    assert.doesNotMatch(tela.row("s1").textContent, /Inativo/);

    // Outra falha depois não herda o caminho da diária; o que dá certo tira o aviso.
    tela.server.write = () => json({ error: { message: "falhou" } }, 500);
    await tela.clicar(tela.botao("Desativar"));
    assert.match(tela.html(), /Não foi possível desativar o serviço Guincho leve/);
    assert.equal(link().length, 0);
    tela.server.write = null;
    await tela.clicar(tela.botao("Desativar"));
    assert.doesNotMatch(tela.html(), /Ação não concluída/);
    await tela.fechar();
  }
});

test("D-BUSCA-PADRAO: Serviços abre o detalhe pela busca lateral", async () => {
  const { act } = await import("react");
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const tela = await montar(SERVICOS);
  try {
    assert.equal(tela.all((el) => el.localName === "input" && (el.getAttribute("type") === "search" || el.getAttribute("placeholder")?.startsWith("Buscar") === true)).length, 0);
    const found = await findPaletteItems("guincho pesado");
    assert.deepEqual(found.map((result) => result.id), ["s2"]);
    await act(() => found[0]!.open());
    await tela.esperar();
    assert.deepEqual(tela.rowKeys(), ["s2"]);
    assert.equal(tela.row("s2")?.getAttribute("aria-expanded"), "true");
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
    assert.equal(tela.rowKeys().length, 4);
  } finally {
    await tela.fechar();
  }
});
