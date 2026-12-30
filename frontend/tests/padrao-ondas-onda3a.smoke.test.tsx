import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3A (parte) — Acessos e Recusas do aplicativo de campo no padrão: cabeçalho da biblioteca, cartões
// e gráfico que filtram, linha que abre o detalhe (sem botão na linha) e os estados. DOM antes do react-dom.
// `assert.ok` sem mensagem trava ao falhar aqui (o Node relê o arquivo inteiro para montar o texto): use `assert.equal`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ANA = "Ana Sintética";
const BRUNO = "Bruno Sintético";
const profissionais = [
  { id: "op-1", userId: "550e8400-e29b-41d4-a716-446655440001", fullName: ANA, isActive: true, trackingConsent: true, createdAt: "2026-06-01T00:00:00.000Z" },
  { id: "op-2", userId: "550e8400-e29b-41d4-a716-446655440002", fullName: BRUNO, isActive: true, trackingConsent: true, createdAt: "2026-06-01T00:00:00.000Z" },
];

// Ordem do servidor: do mais recente para o mais antigo. Vira o mês e traz dois acessos iguais no mesmo minuto.
// Os campos a mais (rede, posição) nunca podem chegar à tela nem ao arquivo.
const vazando = { ip_address: "203.0.113.7", lat: -23.55052, lng: -46.633308 };
const acesso = (event: string, when: string, professionalLabel = ANA) => ({ event, when, professionalLabel, ...vazando });
const acessos = [
  acesso("desconectou", "01/08 18:00"),
  acesso("conectou", "01/08 08:00"),
  acesso("desconectou", "31/07 17:30"),
  acesso("conectou", "31/07 08:05"),
  acesso("conectou", "31/07 08:05"),
];

const MOTIVO_LONGO = "O veículo está em garagem de subsolo com altura menor que a do guincho e o portão não abre por completo para a retirada";
const recusa = (id: string, when: string, reason: string | null, workOrderRef: string | null) => ({ id, when, reason, workOrderRef, professionalLabel: ANA, ...vazando });
const recusas = [
  recusa("rec-1", "01/08 10:00", "Fora de área", "OS-1001"),
  recusa("rec-2", "31/07 16:00", null, null),
  recusa("rec-3", "31/07 15:00", MOTIVO_LONGO, "OS-1002"),
  recusa("rec-4", "31/07 09:00", "Fora de área", null),
];

type Qual = "acessos" | "recusas";
type Resposta = { items?: unknown[]; status?: number; espera?: Promise<void> };
type Cenario = { profissional?: string | null; responder?: (url: string) => Resposta };

const ROTA = { acessos: "/api/v1/telemetry/access", recusas: "/api/v1/telemetry/refusals" } as const;
const REGISTROS = { acessos, recusas } as const;

async function montar(qual: Qual, cenario: Cenario = {}) {
  const pedidos: string[] = [];
  const estado = { responder: cenario.responder ?? ((): Resposta => ({ items: [...REGISTROS[qual]] })) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    pedidos.push(`${init?.method ?? "GET"} ${url}`);
    if (url.startsWith("/api/v1/operator-profiles")) return json({ items: profissionais, pagination: { limit: 200, offset: 0, total: 2 } });
    if (url.startsWith(ROTA[qual])) {
      const resposta = estado.responder(url);
      if (resposta.espera) await resposta.espera;
      return resposta.status ? json({ error: { message: "falhou" } }, resposta.status) : json({ data: resposta.items });
    }
    return json({ error: { message: "rota não prevista" } }, 404);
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
  const Page = qual === "acessos"
    ? (await import("../src/modules/telemetry/pages/AcessosTelemetriaPage")).AcessosTelemetriaPage
    : (await import("../src/modules/telemetry/pages/RecusasPage")).RecusasPage;

  const permissions = ["telemetry:read", "operator_profiles:read"];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "branch",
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
      <MemoryRouter initialEntries={[`/telemetria/${qual}`]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name);
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const mudar = async (rotulo: string, value: string) => {
    const campo = all((el) => el.getAttribute("aria-label") === rotulo && (el.localName === "select" || el.localName === "input"))[0]!;
    await act(async () => { (propsOf(campo).onChange as (e: unknown) => void)({ target: { value } }); });
    await esperar();
  };
  const atualizarEmSegundoPlano = async () => {
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const filtro = botao("Filtrar");
  assert.equal(filtro.getAttribute("aria-expanded"), "false");
  // O seletor de profissional fica sempre à vista; o botão "Filtrar" recolhe só o período.
  assert.equal(all((el) => el.getAttribute("aria-label") === "Profissional" && el.localName === "select").length, 1);
  assert.equal(all((el) => el.localName === "input" && el.getAttribute("type") === "date").length, 0);
  if (cenario.profissional !== null) {
    await clicar(filtro);
    assert.equal(filtro.getAttribute("aria-expanded"), "true");
    await mudar("Profissional", cenario.profissional ?? "op-1");
  }
  const html = () => serialize(container);
  const texto = () => container.textContent;
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, rows, card, cardValue, bar, state, clicar, tecla, mudar, atualizarEmSegundoPlano, html, texto, fechar, pedidos, estado, esperar };
}

const cells = (row: MiniDomElement) => elements(row, (el) => el.localName === "td").map((el) => el.textContent);
const VALORES = (tela: Awaited<ReturnType<typeof montar>>) => tela.byClass("pat-kpi__value").map((el) => el.textContent);

for (const [qual, titulo, total] of [["acessos", "Acessos", 5], ["recusas", "Recusas", 4]] as const) {
  test(`${qual}: cabeçalho da biblioteca e linha sem botão, que abre o detalhe por clique e por teclado`, async () => {
    const tela = await montar(qual);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header__title")[0]!.textContent, titulo);
    assert.equal(tela.rows().length, total);
    assert.equal(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0), true);
    const detail = () => tela.byClass("pat-ab-detail-row");
    assert.equal(detail().length, 0);
    await tela.clicar(tela.rows()[0]!);
    assert.equal(detail().length, 1);
    await tela.clicar(tela.rows()[1]!);
    assert.equal(detail().length, 1, "um detalhe por vez");
    await tela.tecla(tela.rows()[1]!, "Escape");
    assert.equal(detail().length, 0);
    await tela.tecla(tela.rows()[0]!, "Enter");
    assert.equal(detail().length, 1);
    await tela.tecla(tela.rows()[0]!, " ");
    assert.equal(detail().length, 0);
    await tela.fechar();
  });

  test(`${qual}: sem profissional escolhido não há número, gráfico nem consulta`, async () => {
    const tela = await montar(qual, { profissional: null });
    assert.equal(tela.state("empty").length, 1);
    assert.match(tela.texto(), /Escolha um profissional no filtro acima/);
    assert.equal(tela.byClass("pat-kpi").length, 0);
    assert.equal(tela.byClass("ui-proportion-bars").length, 0);
    assert.equal(tela.pedidos.every((pedido) => !pedido.includes("/telemetry/")), true);
    await tela.fechar();
  });

  test(`${qual}: carregando, vazio, erro, dados desatualizados, período longo e sem permissão`, async () => {
    const carregando = await montar(qual, { responder: () => ({ espera: new Promise(() => {}) }) });
    assert.deepEqual(VALORES(carregando), ["—", "—", "—"]);
    assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
    await carregando.fechar();

    const vazio = await montar(qual, { responder: () => ({ items: [] }) });
    assert.equal(vazio.state("empty").length, 1);
    assert.deepEqual(VALORES(vazio), ["0", "0", "0"]);
    assert.equal(vazio.byClass("ui-proportion-bars").length, 0);
    await vazio.fechar();

    const erro = await montar(qual, { responder: () => ({ status: 500 }) });
    assert.equal(erro.state("error").length, 1);
    assert.deepEqual(VALORES(erro), ["—", "—", "—"]);
    erro.estado.responder = () => ({ items: [...REGISTROS[qual]] });
    await erro.clicar(erro.botao("Tentar de novo")!);
    assert.equal(erro.rows().length, total);

    // Falha depois de carregar: os dados ficam, com o aviso, e o arquivo ainda sai.
    erro.estado.responder = () => ({ status: 500 });
    await erro.atualizarEmSegundoPlano();
    await erro.atualizarEmSegundoPlano();
    assert.equal(erro.state("stale").length, 1);
    assert.equal(erro.rows().length, total);
    // Trocar de profissional com o servidor fora: nada do anterior continua na tela.
    await erro.mudar("Profissional", "op-2");
    assert.equal(erro.state("stale").length, 0);
    assert.equal(erro.state("error").length, 1);
    assert.equal(erro.rows().length, 0);
    await erro.fechar();

    const longo = await montar(qual, { responder: () => ({ status: 422 }) });
    assert.match(longo.texto(), /Período muito longo/);
    assert.equal(longo.byClass("pat-kpi").length, 0);
    await longo.fechar();

    const negado = await montar(qual, { responder: () => ({ status: 403 }) });
    assert.equal(negado.state("forbidden").length, 1);
    assert.match(negado.texto(), /Acesso não permitido/);
    assert.equal(negado.byClass("pat-kpi").length, 0);
    assert.equal(negado.botao("Exportar CSV"), undefined);
    await negado.fechar();
  });

  test(`${qual}: resposta atrasada de um profissional não aparece sob o nome de outro`, async () => {
    let soltar = () => {};
    const espera = new Promise<void>((resolve) => { soltar = resolve; });
    const doBruno = REGISTROS[qual].slice(0, 1).map((item) => ({ ...item, professionalLabel: BRUNO }));
    const tela = await montar(qual, { responder: (url) => (url.includes("professionalId=op-1") ? { items: [...REGISTROS[qual]], espera } : { items: doBruno }) });
    await tela.mudar("Profissional", "op-2");
    soltar();
    await tela.esperar();
    assert.deepEqual(tela.rows().map((row) => cells(row)[0]), [BRUNO]);
    await tela.fechar();
  });

  test(`${qual}: cartões, depois gráfico, depois lista; nada de rede nem de posição na tela`, async () => {
    const tela = await montar(qual);
    const html = tela.html();
    assert.equal(tela.byClass("pat-kpi-row--3").length, 1);
    assert.equal(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"), true);
    assert.equal(html.indexOf("ui-proportion-bars") > 0 && html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"), true);
    await tela.clicar(tela.rows()[0]!);
    assert.doesNotMatch(tela.html(), /203\.0\.113\.7|23\.55|46\.63/);
    await tela.fechar();
  });
}

test("acessos: cartões e barra do dia filtram, e o chip tira o filtro", async () => {
  const tela = await montar("acessos");
  assert.deepEqual(["Entradas", "Saídas", "Dias com acesso"].map(tela.cardValue), ["3", "2", "2"]);
  assert.equal(tela.card("Entradas").getAttribute("aria-pressed"), "false");
  await tela.clicar(tela.card("Entradas"));
  assert.equal(tela.card("Entradas").getAttribute("aria-pressed"), "true");
  assert.match(tela.texto(), /Filtro: Entradas/);
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Entradas"));
  assert.equal(tela.rows().length, 5);
  await tela.clicar(tela.card("Saídas"));
  assert.equal(tela.rows().length, 2);
  await tela.clicar(tela.card("Dias com acesso"));
  assert.equal(tela.rows().length, 5);
  assert.equal(tela.card("Dias com acesso").getAttribute("aria-pressed"), "true");

  await tela.clicar(tela.bar("dia:31/07"));
  assert.equal(tela.bar("dia:31/07").getAttribute("aria-pressed"), "true");
  assert.equal(tela.rows().length, 3);
  assert.match(tela.texto(), /Filtro: Dia 31\/07/);
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 5);
  await tela.fechar();
});

test("acessos: dois acessos iguais no mesmo minuto não abrem juntos, e a virada do mês fica em ordem", async () => {
  const tela = await montar("acessos");
  assert.deepEqual(tela.rows().map((row) => cells(row)[2]), acessos.map((item) => item.when));
  const chaves = () => tela.rows().map((row) => row.getAttribute("data-row-key"));
  assert.equal(new Set(chaves()).size, 5);
  const abertas = () => tela.rows().filter((row) => row.getAttribute("aria-expanded") === "true").map((row) => row.getAttribute("data-row-key"));
  await tela.clicar(tela.rows()[4]!);
  const aberta = chaves()[4];
  assert.deepEqual(abertas(), [aberta]);
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
  // Chega mais um acesso igual: o detalhe continua no mesmo registro, agora uma linha abaixo.
  tela.estado.responder = () => ({ items: [...acessos.slice(0, 3), acessos[3], ...acessos.slice(3)] });
  await tela.atualizarEmSegundoPlano();
  assert.equal(tela.rows().length, 6);
  assert.deepEqual(abertas(), [aberta]);
  assert.equal(chaves()[5], aberta);
  await tela.fechar();
});

test("recusas: cartões e barra do motivo filtram; Sem motivo é uma barra; motivo longo sai inteiro no detalhe", async () => {
  const tela = await montar("recusas");
  assert.deepEqual(["Recusas", "Sem motivo informado", "Com ordem de serviço"].map(tela.cardValue), ["4", "1", "2"]);
  assert.equal(tela.card("Recusas").getAttribute("aria-pressed"), "true");
  const chaves = () => tela.rows().map((row) => row.getAttribute("data-row-key"));
  await tela.clicar(tela.card("Com ordem de serviço"));
  assert.deepEqual(chaves(), ["rec-1", "rec-3"]);
  assert.equal(tela.card("Recusas").getAttribute("aria-pressed"), "false");
  await tela.clicar(tela.card("Recusas"));
  assert.equal(chaves().length, 4);
  await tela.clicar(tela.bar("sem-motivo"));
  assert.deepEqual(chaves(), ["rec-2"]);
  assert.equal(tela.card("Sem motivo informado").getAttribute("aria-pressed"), "true");
  assert.match(tela.texto(), /Filtro: Sem motivo informado/);
  await tela.clicar(tela.bar("motivo:Fora de área"));
  assert.deepEqual(chaves(), ["rec-1", "rec-4"]);
  assert.match(tela.texto(), /Filtro: Fora de área/);
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);

  const longa = tela.rows()[2]!;
  assert.equal(elements(longa, (el) => el.localName === "td").some((el) => el.getAttribute("title") === MOTIVO_LONGO), true);
  await tela.clicar(longa);
  assert.equal(tela.byClass("pat-ab-detail-row")[0]!.textContent.includes(MOTIVO_LONGO), true);
  assert.equal(tela.byClass("pat-ab-detail-row")[0]!.textContent.includes("OS-1002"), true);
  await tela.fechar();
});

const ARQUIVO = {
  acessos: ["Profissional;Evento;Quando", ...acessos.map((item) => `${ANA};${item.event};${item.when}`)],
  recusas: ["Profissional;Quando;Motivo;Ordem de Serviço", ...recusas.map((item) => `${ANA};${item.when};${item.reason ?? "—"};${item.workOrderRef ?? "—"}`)],
} as const;

for (const qual of ["acessos", "recusas"] as const) {
  test(`${qual}: Exportar CSV sai igual ao de antes, com tudo o que foi carregado`, async () => {
    const original = URL.createObjectURL;
    const criarElemento = doc.createElement.bind(doc);
    const arquivos: Blob[] = [];
    // O link do arquivo nasce fora do React: o clique dele não faz nada aqui.
    doc.createElement = ((nome: string) => (nome === "a" ? { click() {} } : criarElemento(nome))) as typeof doc.createElement;
    URL.createObjectURL = ((blob: Blob) => { arquivos.push(blob); return "blob:teste"; }) as typeof URL.createObjectURL;
    try {
      const tela = await montar(qual);
      const barra = tela.all((el) => el.getAttribute("data-alvo") !== null)[0];
      if (barra) await tela.clicar(barra); // o filtro da lista não corta o arquivo
      await tela.clicar(tela.botao("Exportar CSV")!);
      assert.equal(arquivos.length, 1);
      const linhas = (await arquivos[0]!.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
      assert.deepEqual(linhas, ARQUIVO[qual]);
      await tela.fechar();
    } finally {
      URL.createObjectURL = original;
      doc.createElement = criarElemento;
    }
  });
}
