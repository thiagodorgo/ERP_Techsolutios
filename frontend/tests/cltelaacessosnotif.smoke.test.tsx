import assert from "node:assert/strict";
import test from "node:test";

import { fixtureMenuResponse } from "./helpers/fixture-menu";
import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3H — Acessos, Sessões, Notificações, Central e Seleção de organização no padrão: cabeçalho da
// biblioteca, cartões e gráfico que filtram, linha que abre o detalhe e os estados. DOM antes do react-dom.
// `assert.ok` sem mensagem trava ao falhar aqui: use `assert.equal`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();
const confirms: string[] = [];
Object.assign(window, { confirm: (message: string) => (confirms.push(message), true) });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const acessos = [
  { userLabel: "Ana Sintética", lastAccessAt: ago(0) },
  { userLabel: "Bruno Sintético", lastAccessAt: ago(3) },
  { userLabel: "Carla Sintética", lastAccessAt: ago(45) },
];
const sessao = (id: string, userLabel: string, deviceLabel: string, days: number, status = "active") =>
  ({ id, userLabel, deviceLabel, status, loginAt: ago(days), lastActivityAt: ago(days) });
const sessoes = [
  sessao("sess-1", "Ana Sintética", "Navegador de mesa", 0),
  sessao("sess-2", "Bruno Sintético", "Celular", 3),
  sessao("sess-3", "Carla Sintética", "Celular", 20),
];
const aviso = (id: string, title: string, status: string, severity: string, type: string, actionUrl?: string) =>
  ({ id, type, title, message: `mensagem ${id}`, severity, status, actionUrl, createdAt: ago(1), updatedAt: ago(1) });
const avisos = [
  aviso("n-1", "Revisão vencida", "unread", "critical", "maintenance.due", "/work-orders"),
  aviso("n-2", "Multa nova", "read", "warning", "fines.new"),
  aviso("n-3", "Aviso geral", "unread", "info", "system.note"),
];
const agendada = (id: string, title: string, status: string, sourceType: string) =>
  ({ id, title, message: `texto ${id}`, notifyAt: ago(-2), remindBeforeMinutes: 60, visibility: "public", status, sourceType, mine: false });
const agendadas = [agendada("s-1", "Agendada pendente", "pending", "maintenance"), agendada("s-2", "Agendada disparada", "fired", "fine")];
const organizacoes = [
  { tenant: { id: "ten-1", name: "Organização Alfa", status: "active" }, user: { id: "u-1", roles: ["tenant_admin"], status: "active" } },
  { tenant: { id: "ten-2", name: "Organização Beta", status: "suspended" }, user: { id: "u-1", roles: ["tenant_admin"], status: "active" } },
];

type Qual = "acessos" | "sessoes" | "inbox" | "central" | "selecao";
type Resposta = { data?: unknown; status?: number; espera?: Promise<void> };
type Cenario = { permissions?: string[]; responder?: (url: string) => Resposta };

const PADRAO: Record<Qual, { permissions: string[]; path: string }> = {
  acessos: { permissions: ["audit.read"], path: "/controle/usuarios/acessos" },
  sessoes: { permissions: ["sessions:read", "sessions:revoke"], path: "/controle/usuarios/sessoes" },
  inbox: { permissions: ["notifications:read", "notifications:create", "notifications:update"], path: "/notifications" },
  central: { permissions: ["notifications:read", "notifications:create"], path: "/controle/notificacoes" },
  selecao: { permissions: ["notifications:read"], path: "/select-context" },
};

function dados(url: string): Resposta {
  if (url.startsWith("/api/v1/sessions/access-history")) return { data: acessos };
  if (url.startsWith("/api/v1/sessions")) return { data: sessoes };
  if (url.startsWith("/api/v1/notifications/scheduled")) return { data: agendadas };
  if (url.startsWith("/api/v1/notifications")) return { data: avisos };
  if (url.startsWith("/api/v1/me/tenants")) return { data: organizacoes };
  return { data: [] };
}

async function pagina(qual: Qual) {
  if (qual === "acessos") return (await import("../src/modules/sessions/pages/AcessosPage")).AcessosPage;
  if (qual === "sessoes") return (await import("../src/modules/sessions/pages/SessoesPage")).SessoesPage;
  if (qual === "inbox") return (await import("../src/modules/notifications/pages/NotificationsPage")).NotificationsPage;
  if (qual === "central") return (await import("../src/modules/notifications/pages/CentralNotificacoesPage")).CentralNotificacoesPage;
  return (await import("../src/pages/ContextSelectionPage")).ContextSelectionPage;
}

async function montar(qual: Qual, cenario: Cenario = {}) {
  const pedidos: string[] = [];
  const estado = { responder: cenario.responder ?? dados };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (url.includes("/auth/refresh")) return json({ error: { message: "sessão encerrada" } }, 401);
    const menu = fixtureMenuResponse(input, method);
    if (menu) return menu;
    pedidos.push(`${method} ${url}`);
    if (method !== "GET") return json({ data: { revoked: true } });
    const resposta = estado.responder(url);
    if (resposta.espera) await resposta.espera;
    return resposta.status ? json({ error: { message: "falhou" } }, resposta.status) : json({ data: resposta.data });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const Page = await pagina(qual);

  const permissions = cenario.permissions ?? PADRAO[qual].permissions;
  window.localStorage.clear();
  const base = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredAuthSession({ ...base, sessionId: "sess-1", user: { ...base.user, permissions: [...permissions] } });
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "branch",
  }));

  intervals.length = 0;
  confirms.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[PADRAO[qual].path]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();
  // A seleção de organização espera 250 ms antes de listar.
  if (qual === "selecao") { await act(async () => { await new Promise((resolve) => globalThis.setTimeout(resolve, 20)); }); await esperar(); }

  const all = (match: (el: MiniDomElement) => boolean) => elements(doc.body, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim().includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const row = (texto: string) => rows().find((el) => el.textContent.includes(texto))!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const values = () => byClass("pat-kpi__value").map((el) => el.textContent);
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name);
  const chip = () => all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0];
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const atualizarEmSegundoPlano = async () => {
    await act(async () => { for (const interval of [...intervals]) interval.fn?.(); });
    await esperar();
  };
  const html = () => serialize(container);
  const texto = () => doc.body.textContent;
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, rows, row, card, cardValue, values, bar, state, chip, clicar, tecla, atualizarEmSegundoPlano, html, texto, fechar, pedidos, estado };
}

type Tela = Awaited<ReturnType<typeof montar>>;
const detalhe = (tela: Tela) => tela.byClass("pat-ab-detail-row");

const LISTAS = [
  // tela, título, total de linhas, cartões, valores esperados, [cartão que filtra, linhas], [barra, linhas]
  ["acessos", "Acessos", 3, ["Usuários", "Hoje", "Últimos 7 dias", "Há mais de 30 dias"], ["3", "1", "2", "1"], ["Há mais de 30 dias", 1], null],
  ["sessoes", "Sessões", 3, ["Sessões", "Usadas hoje", "Abertas hoje", "Sem uso há mais de 7 dias"], ["3", "1", "1", "1"], ["Sem uso há mais de 7 dias", 1], ["Celular", 2]],
  ["inbox", "Notificações", 5, ["Notificações", "Não lidas", "Críticas", "Atenção"], ["3", "2", "1", "1"], ["Críticas", 3], ["maintenance", 3]],
  ["central", "Central de Notificações", 2, ["Total", "Pendentes", "Disparadas", "Canceladas"], ["2", "1", "1", "0"], ["Pendentes", 1], ["fine", 1]],
] as const;

for (const [qual, titulo, total, cartoes, valores, [filtro, filtradas], barra] of LISTAS) {
  test(`${qual}: cabeçalho, cartões com as somas, gráfico e lista nesta ordem; cartão e barra filtram e o chip limpa`, async () => {
    const tela = await montar(qual);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header__title")[0]!.textContent, titulo);
    assert.deepEqual(cartoes.map((label) => tela.cardValue(label)), [...valores]);
    const html = tela.html();
    const ordem = [html.indexOf("pat-kpi-row"), html.indexOf("ui-proportion-bars"), html.indexOf("pat-ab-table")];
    assert.equal(ordem[0]! >= 0 && ordem[0]! < ordem[1]! && ordem[1]! < ordem[2]!, true, `ordem ${ordem}`);
    assert.equal(tela.rows().length, total);
    assert.equal(tela.card(cartoes[0]).getAttribute("aria-pressed"), "true");

    await tela.clicar(tela.card(filtro));
    assert.equal(tela.rows().length, filtradas);
    assert.equal(tela.card(filtro).getAttribute("aria-pressed"), "true");
    assert.equal(tela.card(cartoes[0]).getAttribute("aria-pressed"), "false");
    assert.match(tela.texto(), /Filtro: /);
    await tela.clicar(tela.chip()!);
    assert.equal(tela.rows().length, total);
    await tela.clicar(tela.card(filtro));
    await tela.clicar(tela.card(filtro));
    assert.equal(tela.rows().length, total, "clicar de novo tira o filtro");

    const [chave, linhas] = barra ?? [tela.all((el) => el.getAttribute("data-alvo") !== null)[0]!.getAttribute("data-alvo")!, 1];
    await tela.clicar(tela.bar(chave));
    assert.equal(tela.rows().length, linhas);
    await tela.clicar(tela.chip()!);
    assert.equal(tela.rows().length, total);
    await tela.fechar();
  });

  test(`${qual}: a linha não tem botão e abre um detalhe por vez, por clique e por teclado`, async () => {
    const tela = await montar(qual);
    assert.equal(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0), true);
    assert.equal(detalhe(tela).length, 0);
    await tela.clicar(tela.rows()[0]!);
    assert.equal(detalhe(tela).length, 1);
    await tela.clicar(tela.rows()[1]!);
    assert.equal(detalhe(tela).length, 1, "um detalhe por vez");
    await tela.tecla(tela.rows()[1]!, "Escape");
    assert.equal(detalhe(tela).length, 0);
    await tela.tecla(tela.rows()[0]!, "Enter");
    assert.equal(detalhe(tela).length, 1);
    await tela.tecla(tela.rows()[0]!, " ");
    assert.equal(detalhe(tela).length, 0);
    await tela.fechar();
  });

  test(`${qual}: carregando, erro com nova tentativa, desatualizado e sem permissão na recarga`, async () => {
    const carregando = await montar(qual, { responder: () => ({ espera: new Promise(() => {}) }) });
    assert.deepEqual(carregando.values(), ["—", "—", "—", "—"]);
    assert.equal(carregando.byClass("pat-skel").length > 0 || carregando.byClass("ui-skeleton").length > 0, true);
    await carregando.fechar();

    const tela = await montar(qual, { responder: () => ({ status: 500 }) });
    assert.equal(tela.state("error").length >= 1, true);
    assert.deepEqual(tela.values(), ["—", "—", "—", "—"]);
    assert.equal(tela.rows().length, 0);
    tela.estado.responder = dados;
    for (let i = 0; i < 2; i += 1) { const retry = tela.botao("Tentar de novo"); if (retry) await tela.clicar(retry); }
    assert.equal(tela.rows().length, total);

    tela.estado.responder = () => ({ status: 500 });
    await tela.atualizarEmSegundoPlano();
    assert.equal(tela.state("stale").length >= 1, true);
    assert.equal(tela.rows().length > 0, true);
    assert.deepEqual(cartoes.map((label) => tela.cardValue(label)), [...valores]);

    for (const status of [403, 401]) {
      tela.estado.responder = dados;
      await tela.atualizarEmSegundoPlano();
      if (status === 403 && tela.rows().length === 0) break;
      tela.estado.responder = () => ({ status });
      await tela.atualizarEmSegundoPlano();
      assert.equal(tela.state("forbidden").length >= 1, true, `recusa ${status}`);
      assert.equal(tela.rows().length, 0);
      assert.equal(tela.byClass("pat-kpi").length, 0);
      break;
    }
    await tela.fechar();
  });

  test(`${qual}: recusa 401 na primeira carga mostra acesso não permitido; vazio mostra o estado vazio`, async () => {
    const recusada = await montar(qual, { responder: () => ({ status: 401 }) });
    assert.equal(recusada.state("forbidden").length >= 1, true);
    assert.equal(recusada.rows().length, 0);
    assert.equal(recusada.byClass("pat-kpi").length, 0);
    await recusada.fechar();

    const vazio = await montar(qual, { responder: () => ({ data: [] }) });
    assert.equal(vazio.state("empty").length >= 1, true);
    assert.deepEqual(vazio.values(), ["0", "0", "0", "0"]);
    assert.equal(vazio.byClass("ui-proportion-bars").length, 0);
    await vazio.fechar();
  });
}

test("sessões: revogar pede confirmação, não envia duas vezes, e só existe com a permissão; a própria é marcada", async () => {
  const tela = await montar("sessoes");
  assert.match(tela.row("Ana Sintética").textContent, /Esta sessão/);
  assert.doesNotMatch(tela.row("Bruno Sintético").textContent, /Esta sessão/);
  await tela.clicar(tela.row("Bruno Sintético"));
  const revogar = tela.all((el) => el.getAttribute("aria-label") === "Revogar a sessão de Bruno Sintético (Celular)")[0]!;
  await tela.clicar(revogar);
  assert.equal(tela.pedidos.filter((p) => p.startsWith("POST")).length, 0, "só confirma antes de enviar");
  const confirmar = tela.all((el) => el.localName === "button" && el.textContent.trim() === "Revogar sessão")[0]!;
  const enviar = propsOf(confirmar).onClick as () => void;
  enviar();
  enviar();
  await tela.atualizarEmSegundoPlano();
  assert.deepEqual(tela.pedidos.filter((p) => p.startsWith("POST")), ["POST /api/v1/sessions/sess-2/revoke"]);
  await tela.fechar();

  const semRevogar = await montar("sessoes", { permissions: ["sessions:read"] });
  await semRevogar.clicar(semRevogar.row("Bruno Sintético"));
  assert.equal(detalhe(semRevogar).length, 1);
  assert.equal(semRevogar.botao("Revogar"), undefined);
  assert.match(semRevogar.texto(), /revogação é restrita a administradores/);
  await semRevogar.fechar();
});

test("notificações: Abrir, Marcar como lida, Arquivar e Cancelar ficam no detalhe; criar e gerar seguem a permissão", async () => {
  const tela = await montar("inbox");
  for (const nome of ["Nova notificação", "Gerar alertas", "Marcar todas como lidas"]) assert.equal(tela.botao(nome) !== undefined, true, nome);
  assert.equal(tela.botao("Marcar como lida"), undefined);
  await tela.clicar(tela.row("Revisão vencida"));
  for (const nome of ["Abrir", "Marcar como lida", "Arquivar"]) assert.equal(elements(detalhe(tela)[0]!, (el) => el.localName === "button" && el.textContent.includes(nome)).length, 1, nome);
  await tela.clicar(tela.botao("Marcar como lida")!);
  assert.equal(tela.pedidos.some((p) => p.includes("/notifications/n-1/read")), true);
  await tela.clicar(tela.botao("Arquivar")!);
  assert.equal(tela.pedidos.some((p) => p.includes("/notifications/n-1/archive")), true);
  await tela.clicar(tela.row("Agendada pendente"));
  await tela.clicar(tela.botao("Cancelar")!);
  assert.deepEqual(confirms, ["Cancelar esta notificação agendada?"]);
  assert.equal(tela.pedidos.includes("DELETE /api/v1/notifications/scheduled/s-1"), true);
  await tela.fechar();

  const soLe = await montar("inbox", { permissions: ["notifications:read"] });
  for (const nome of ["Nova notificação", "Gerar alertas"]) assert.equal(soLe.botao(nome), undefined, nome);
  assert.equal(soLe.botao("Marcar todas como lidas"), undefined);
  assert.doesNotMatch(soLe.texto(), /Notificações agendadas/);
  assert.equal(soLe.rows().length, 3);
  await soLe.fechar();
});

test("Central: a situação na linha usa o selo compacto das listas", async () => {
  const cancelada = agendada("s-3", "Agendada cancelada", "cancelled", "fine");
  const tela = await montar("central", {
    responder: (url) => url.startsWith("/api/v1/notifications/scheduled/central")
      ? { data: [...agendadas, cancelada] }
      : dados(url),
  });
  try {
    for (const [titulo, situacao] of [
      ["Agendada pendente", "Pendente"],
      ["Agendada disparada", "Disparada"],
      ["Agendada cancelada", "Cancelada"],
    ]) {
      const linha = tela.row(titulo);
      assert.ok(linha, `a lista deve conter "${titulo}"`);
      const selos = elements(linha, (el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-pill"));
      assert.deepEqual(selos.map((selo) => selo.textContent), [situacao], titulo);
      assert.ok(selos[0]?.getAttribute("class")?.split(" ").includes("pat-pill--sm"), `selo compacto: ${titulo}`);
    }
  } finally {
    await tela.fechar();
  }
});

test("central: Excluir só no detalhe da pendente, com confirmação; cadastrar segue a permissão", async () => {
  const tela = await montar("central");
  assert.equal(tela.botao("Cadastrar notificação") !== undefined, true);
  assert.equal(tela.botao("Excluir"), undefined);
  await tela.clicar(tela.row("Agendada disparada"));
  assert.equal(tela.botao("Excluir"), undefined);
  await tela.clicar(tela.row("Agendada pendente"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Excluir notificação: Agendada pendente")[0]!);
  assert.deepEqual(confirms, ["Excluir esta notificação agendada?"]);
  assert.equal(tela.pedidos.includes("DELETE /api/v1/notifications/scheduled/central/s-1"), true);
  await tela.fechar();

  const semCriar = await montar("central", { permissions: ["notifications:read"] });
  assert.equal(semCriar.botao("Cadastrar notificação"), undefined);
  await semCriar.fechar();
});

test("seleção de organização: estados do padrão, sem cartão nem gráfico, e o acesso de antes", async () => {
  const tela = await montar("selecao");
  assert.equal(tela.byClass("pat-page-header__title")[0]!.textContent, "Selecione a organização");
  assert.equal(tela.byClass("pat-kpi").length + tela.byClass("ui-proportion-bars").length, 0);
  assert.equal(tela.botao("Organização Alfa")!.getAttribute("disabled"), null);
  assert.equal(tela.botao("Organização Beta")!.getAttribute("disabled") !== null, true);
  await tela.fechar();

  const vazio = await montar("selecao", { responder: () => ({ data: [] }) });
  assert.equal(vazio.state("empty").length, 1);
  assert.match(vazio.texto(), /Nenhuma organização liberada/);
  await vazio.fechar();

  for (const status of [401, 403]) {
    const recusada = await montar("selecao", { responder: () => ({ status }) });
    assert.equal(recusada.state("forbidden").length, 1);
    assert.equal(recusada.botao("Acessar"), undefined);
    await recusada.fechar();
  }

  const semRede = await montar("selecao", { responder: () => { throw new Error("rede"); } });
  assert.equal(semRede.state("error").length, 1);
  semRede.estado.responder = dados;
  await semRede.clicar(semRede.botao("Tentar de novo")!);
  await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
  await semRede.atualizarEmSegundoPlano();
  assert.equal(semRede.botao("Organização Alfa") !== undefined, true);
  await semRede.fechar();

  const antiga = await montar("selecao", { responder: () => ({ status: 500 }) });
  assert.equal(antiga.state("stale").length, 1, "5xx mantém a organização da sessão com o aviso");
  await antiga.fechar();
});

test("notificações: uma fileira de abas (assunto); a situação filtra, aparece acima da lista e sai com um clique", async () => {
  const tela = await montar("inbox");
  assert.equal(tela.byClass("ui-tabs").length, 0);
  assert.equal(tela.byClass("pat-os-tabs").length, 1);
  assert.equal(tela.byClass("pat-btn--primary").length, 1);
  const select = tela.all((el) => el.localName === "select")[0]!;
  const mudar = propsOf(select).onChange as (e: unknown) => void;
  const { act } = await import("react");
  await act(async () => { mudar({ target: { value: "read" } }); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(tela.pedidos.some((p) => p.includes("status=read")), true);
  assert.match(tela.texto(), /Filtro: Situação: Lidas/);
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar situação")[0]!);
  assert.doesNotMatch(tela.texto(), /Filtro: Situação/);
  await tela.fechar();
});
