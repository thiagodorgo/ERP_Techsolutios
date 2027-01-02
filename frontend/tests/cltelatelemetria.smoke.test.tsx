import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3A (fecho) — Quilometragem, Dispositivos e Rastreamento no padrão: cabeçalho da biblioteca, cartões
// e gráfico que filtram, linha que abre o detalhe (sem botão na linha) e os estados. DOM antes do react-dom.
// `assert.ok` sem mensagem trava ao falhar aqui: use `assert.equal`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ANA = "Ana Sintética";
const profissionais = [
  { id: "op-1", userId: "550e8400-e29b-41d4-a716-446655440001", fullName: ANA, isActive: true, trackingConsent: true, createdAt: "2026-06-01T00:00:00.000Z" },
];

const dia = (day: string, kmTotal: number, pointsUsed: number) => ({ professionalLabel: ANA, day, kmTotal, pointsUsed });
const km = [dia("2026-08-01", 12.3, 40), dia("2026-07-31", 0, 0), dia("2026-07-30", 7.9, 22), dia("2026-07-29", 0.1, 2)];

const aparelho = (professionalLabel: string, deviceLabel: string, appVersion: string | null, lastSeenAt: string) => ({ professionalLabel, deviceLabel, appVersion, lastSeenAt });
const aparelhos = [
  aparelho(ANA, "Android", "2.4.0", "2026-08-01T12:00:00.000Z"),
  aparelho("Bruno Sintético", "Android", "2.4.0", "2026-07-31T12:00:00.000Z"),
  aparelho("Caio Sintético", "iPhone", "2.3.1", "2026-07-30T12:00:00.000Z"),
  aparelho("Caio Sintético", "iPhone", null, "2026-07-29T12:00:00.000Z"),
];

const ponto = (capturedAt: string, accuracyM: number | null, lat: number) => ({ capturedAt, accuracyM, lat, lng: -46.633308 });
const trajeto = [
  ponto("2026-07-31T12:00:00.000Z", 5.073999404907227, -23.55052),
  ponto("2026-07-31T13:00:00.000Z", 8, -23.5511),
  ponto("2026-08-01T12:00:00.000Z", 40, -23.5522),
  ponto("2026-08-01T13:00:00.000Z", null, -23.5533),
];

type Qual = "quilometragem" | "dispositivos" | "rastreamento";
type Resposta = { items?: unknown[]; status?: number; espera?: Promise<void> };

const ROTA = { quilometragem: "/api/v1/telemetry/km", dispositivos: "/api/v1/telemetry/devices", rastreamento: "/api/v1/telemetry/track" } as const;
const REGISTROS = { quilometragem: km, dispositivos: aparelhos, rastreamento: trajeto } as const;
const TITULO = { quilometragem: "Quilometragem", dispositivos: "Dispositivos", rastreamento: "Rastreamento" } as const;

async function montar(qual: Qual, cenario: {
  profissional?: null;
  profissionais?: typeof profissionais;
  responder?: () => Resposta;
} = {}) {
  const pedidos: string[] = [];
  const estado = { responder: cenario.responder ?? ((): Resposta => ({ items: [...REGISTROS[qual]] })) };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    pedidos.push(url);
    if (url.startsWith("/api/v1/operator-profiles")) {
      const query = new URL(url, "https://exemplo.invalid").searchParams;
      const limit = Number(query.get("limit") ?? 20);
      const offset = Number(query.get("offset") ?? 0);
      if (limit > 100) return json({ error: { code: "invalid_limit" } }, 400);
      const rows = cenario.profissionais ?? profissionais;
      return json({ items: rows.slice(offset, offset + limit), pagination: { limit, offset, total: rows.length } });
    }
    if (url.startsWith(ROTA[qual])) {
      const resposta = estado.responder();
      if (resposta.espera) await resposta.espera;
      return resposta.status ? json({ error: { message: "falhou" } }, resposta.status) : json({ data: resposta.items });
    }
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (url.startsWith("/api/v1/auth/")) return json({ error: { message: "sessão encerrada" } }, 401);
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
  const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
  const Page = qual === "quilometragem"
    ? (await import("../src/modules/telemetry/pages/QuilometragemPage")).QuilometragemPage
    : qual === "dispositivos"
      ? (await import("../src/modules/telemetry/pages/DispositivosPage")).DispositivosPage
      : (await import("../src/modules/telemetry/pages/RastreamentoPage")).RastreamentoPage;

  // A tela de Rastreamento também confere a própria chave, que vem do menu do servidor.
  const navigation = { allowedScreenPermissions: ["screen:telemetry.rastreamento"], loading: false, error: null, refetch: async () => {} };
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
        <AuthProvider><TenantProvider><PermissionSnapshotProvider navigation={navigation}><Page /></PermissionSnapshotProvider></TenantProvider></AuthProvider>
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
  const escolher = async (value: string) => {
    const campo = all((el) => el.getAttribute("aria-label") === "Profissional" && el.localName === "select")[0]!;
    await act(async () => { (propsOf(campo).onChange as (e: unknown) => void)({ target: { value } }); });
    await esperar();
  };
  const atualizarEmSegundoPlano = async () => {
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const limpar = () => clicar(all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
  if (qual !== "dispositivos" && cenario.profissional !== null) await escolher("op-1");
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, rows, card, cardValue, bar, state, clicar, tecla, escolher, limpar, atualizarEmSegundoPlano, html: () => serialize(container), texto: () => container.textContent, fechar, pedidos, estado };
}

const TOTAL = { quilometragem: 4, dispositivos: 4, rastreamento: 4 } as const;
const VALORES = (tela: Awaited<ReturnType<typeof montar>>) => tela.byClass("pat-kpi__value").map((el) => el.textContent);

test("P-TELEMETRIA-LIMITE-200 — a API aceita as páginas e o seletor apresenta a última profissional", async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    ...profissionais[0],
    id: `op-${index + 1}`,
    fullName: index === 100 ? "Última profissional" : `Profissional de exemplo ${index + 1}`,
  }));
  const tela = await montar("quilometragem", { profissional: null, profissionais: rows });
  try {
    const requests = tela.pedidos.filter((url) => url.startsWith("/api/v1/operator-profiles"));
    assert.deepEqual(requests, [
      "/api/v1/operator-profiles?is_active=true&limit=100",
      "/api/v1/operator-profiles?is_active=true&limit=100&offset=100",
    ]);
    assert.equal(tela.all((el) => el.localName === "option" && el.textContent === "Última profissional").length, 1);
    assert.equal(tela.all((el) => el.getAttribute("aria-label") === "Início do período").length, 0);
    await tela.clicar(tela.botao("Filtrar")!);
    assert.equal(tela.all((el) => el.getAttribute("aria-label") === "Início do período").length, 1);
    await tela.clicar(tela.botao("Filtrar")!);
    assert.equal(tela.all((el) => el.getAttribute("aria-label") === "Início do período").length, 0);
    await tela.escolher("op-101");
    assert.equal(tela.pedidos.some((url) => url === "/api/v1/telemetry/km?professionalId=op-101"), true);
  } finally {
    await tela.fechar();
  }
});

for (const qual of ["quilometragem", "dispositivos", "rastreamento"] as const) {
  test(`${qual}: cabeçalho da biblioteca e linha sem botão, que abre o detalhe por clique e por teclado`, async () => {
    const tela = await montar(qual);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header__title")[0]!.textContent, TITULO[qual]);
    assert.equal(tela.rows().length, TOTAL[qual]);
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

  test(`${qual}: cartões, depois gráfico, depois lista`, async () => {
    const tela = await montar(qual);
    const html = tela.html();
    assert.equal(tela.byClass("pat-kpi-row--3").length, 1);
    assert.equal(html.indexOf("ui-proportion-bars") > html.indexOf("pat-kpi-row"), true);
    assert.equal(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"), true);
    await tela.fechar();
  });

  test(`${qual}: carregando, vazio, erro, desatualizado, período longo e sem permissão`, async () => {
    const carregando = await montar(qual, { responder: () => ({ espera: new Promise(() => {}) }) });
    assert.deepEqual(VALORES(carregando), ["—", "—", "—"]);
    await carregando.fechar();

    const vazio = await montar(qual, { responder: () => ({ items: [] }) });
    assert.equal(vazio.rows().length, 0);
    assert.equal(vazio.byClass("ui-proportion-bars").length, 0);
    if (qual === "rastreamento") assert.match(vazio.texto(), /Sem pontos de localização no período/);
    else assert.equal(vazio.state("empty").length, 1);
    await vazio.fechar();

    const tela = await montar(qual, { responder: () => ({ status: 500 }) });
    assert.equal(tela.state("error").length, 1);
    assert.deepEqual(VALORES(tela), ["—", "—", "—"]);
    tela.estado.responder = () => ({ items: [...REGISTROS[qual]] });
    await tela.clicar(tela.botao("Tentar de novo")!);
    assert.equal(tela.rows().length, TOTAL[qual]);

    // Queda depois de carregar: os dados ficam, com o aviso.
    tela.estado.responder = () => ({ status: 500 });
    await tela.atualizarEmSegundoPlano();
    assert.equal(tela.state("stale").length, 1);
    assert.equal(tela.rows().length, TOTAL[qual]);

    // Recusa na recarga tira lista, números, gráfico e botões.
    tela.estado.responder = () => ({ status: 403 });
    await tela.atualizarEmSegundoPlano();
    assert.equal(tela.state("forbidden").length, 1);
    assert.equal(tela.rows().length, 0);
    assert.equal(tela.byClass("pat-kpi").length, 0);
    assert.equal(tela.byClass("ui-proportion-bars").length, 0);
    assert.equal(tela.botao("Exportar CSV"), undefined);
    await tela.fechar();

    const semSessao = await montar(qual);
    assert.equal(semSessao.rows().length, TOTAL[qual]);
    semSessao.estado.responder = () => ({ status: 401 });
    await semSessao.atualizarEmSegundoPlano();
    assert.equal(semSessao.rows().length, 0);
    assert.equal(VALORES(semSessao).every((valor) => valor === "—"), true);
    assert.equal(semSessao.byClass("ui-proportion-bars").length, 0);
    await semSessao.fechar();

    const longo = await montar(qual, { responder: () => ({ status: 422 }) });
    assert.match(longo.texto(), /Período muito longo/);
    assert.equal(longo.byClass("pat-kpi").length, 0);
    await longo.fechar();
  });

  if (qual !== "dispositivos") {
    test(`${qual}: sem profissional escolhido não há número, gráfico nem consulta`, async () => {
      const tela = await montar(qual, { profissional: null });
      assert.equal(tela.state("empty").length, 1);
      assert.equal(tela.byClass("pat-kpi").length, 0);
      assert.equal(tela.pedidos.every((pedido) => !pedido.includes("/telemetry/")), true);
      await tela.fechar();
    });
  }
}

test("quilometragem: somas iguais às de antes; cartões e barra filtram e o chip limpa", async () => {
  const tela = await montar("quilometragem");
  assert.deepEqual(["Quilometragem no período", "Dias com deslocamento", "Dias sem deslocamento"].map(tela.cardValue), ["20,3 km", "3", "1"]);
  assert.match(tela.card("Quilometragem no período").textContent, /64 ponto\(s\) usado\(s\)/);
  assert.equal(tela.card("Quilometragem no período").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.card("Dias sem deslocamento"));
  assert.equal(tela.card("Dias sem deslocamento").getAttribute("aria-pressed"), "true");
  assert.equal(tela.rows().length, 1);
  assert.match(tela.texto(), /Filtro: Dias sem deslocamento/);
  await tela.limpar();
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.card("Dias com deslocamento"));
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Dias com deslocamento"));
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.bar("dia:2026-08-01"));
  assert.equal(tela.bar("dia:2026-08-01").getAttribute("aria-pressed"), "true");
  assert.equal(tela.rows().length, 1);
  assert.match(tela.texto(), /Filtro: Dia 01\/08\/2026/);
  assert.equal(tela.cardValue("Quilometragem no período"), "20,3 km", "o total não muda com o filtro");
  await tela.fechar();
});

test("dispositivos: cartões e barra da versão filtram e o chip limpa", async () => {
  const tela = await montar("dispositivos");
  assert.deepEqual(["Dispositivos", "Com versão informada", "Sem versão informada"].map(tela.cardValue), ["4", "3", "1"]);
  assert.equal(tela.card("Dispositivos").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.card("Sem versão informada"));
  assert.equal(tela.card("Sem versão informada").getAttribute("aria-pressed"), "true");
  assert.equal(tela.rows().length, 1);
  await tela.limpar();
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.bar("versao:2.4.0"));
  assert.equal(tela.rows().length, 2);
  assert.match(tela.texto(), /Filtro: Versão 2\.4\.0/);
  await tela.clicar(tela.card("Com versão informada"));
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Dispositivos"));
  assert.equal(tela.rows().length, 4);
  assert.equal(new Set(tela.rows().map((row) => row.getAttribute("data-row-key"))).size, 4);
  await tela.fechar();
});

test("rastreamento: cartões e barra do dia filtram; nenhuma coordenada na tela", async () => {
  const tela = await montar("rastreamento");
  assert.deepEqual(["Pontos no período", "Menos precisos que a média", "Sem precisão informada"].map(tela.cardValue), ["4", "1", "1"]);
  assert.match(tela.card("Pontos no período").textContent, /precisão média 18 m/);
  assert.doesNotMatch(document.body.textContent ?? "", /\d[.,]\d{3,} m/, "a precisão aparece em metros inteiros");
  assert.equal(tela.card("Pontos no período").getAttribute("aria-pressed"), "true");
  await tela.clicar(tela.card("Menos precisos que a média"));
  assert.equal(tela.card("Menos precisos que a média").getAttribute("aria-pressed"), "true");
  assert.equal(tela.rows().length, 1);
  await tela.limpar();
  await tela.clicar(tela.card("Sem precisão informada"));
  assert.equal(tela.rows().length, 1);
  await tela.clicar(tela.card("Pontos no período"));
  await tela.clicar(tela.bar("dia:31/07/26"));
  assert.equal(tela.rows().length, 2);
  assert.match(tela.texto(), /Filtro: Dia 31\/07\/26/);
  await tela.clicar(tela.rows()[0]!);
  assert.doesNotMatch(tela.html(), /23\.55|46\.63/);
  await tela.fechar();
});

const ARQUIVO = {
  quilometragem: ["Profissional;Dia;Quilometragem;Pontos usados", `${ANA};01/08/2026;12,3 km;40`, `${ANA};31/07/2026;0,0 km;0`, `${ANA};30/07/2026;7,9 km;22`, `${ANA};29/07/2026;0,1 km;2`],
  dispositivos: 5,
} as const;

for (const qual of ["quilometragem", "dispositivos"] as const) {
  test(`${qual}: Exportar CSV sai com tudo o que foi carregado, mesmo com filtro`, async () => {
    const original = URL.createObjectURL;
    const criarElemento = doc.createElement.bind(doc);
    const arquivos: Blob[] = [];
    doc.createElement = ((nome: string) => (nome === "a" ? { click() {} } : criarElemento(nome))) as typeof doc.createElement;
    URL.createObjectURL = ((blob: Blob) => { arquivos.push(blob); return "blob:teste"; }) as typeof URL.createObjectURL;
    try {
      const tela = await montar(qual);
      await tela.clicar(tela.all((el) => el.getAttribute("data-alvo") !== null)[0]!);
      await tela.clicar(tela.botao("Exportar CSV")!);
      const linhas = (await arquivos[0]!.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
      if (qual === "quilometragem") assert.deepEqual(linhas, ARQUIVO.quilometragem);
      else assert.equal(linhas.length, ARQUIVO.dispositivos);
      await tela.fechar();
    } finally {
      URL.createObjectURL = original;
      doc.createElement = criarElemento;
    }
  });
}
