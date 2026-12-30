import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// Cadastros no padrão (Equipes, Filiais, Tipos de veículo, Financeiras e Pessoas), cada tela montada de verdade:
// cabeçalho da biblioteca, cartões e barras que filtram, linha que abre o detalhe, os cinco estados e as ações.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";
const listOf = (items: unknown[], total = items.length) => ({ items, pagination: { limit: 100, offset: 0, total } });

const teams = [
  { id: "eq-1", name: "Equipe Alfa", type: "operational", isActive: true, members: [], memberCount: 0, createdAt: AT, updatedAt: AT },
  { id: "eq-2", name: "Departamento Beta", type: "administrative", isActive: true, members: [], memberCount: 0, createdAt: AT, updatedAt: AT },
  { id: "eq-3", name: "Equipe Gama", type: "operational", isActive: false, members: [], memberCount: 0, createdAt: AT, updatedAt: AT },
];
const branches = [
  { id: "fi-1", name: "Matriz Sintética", code: "MTZ", kind: "FILIAL", status: "active", state: "SP", createdAt: AT, updatedAt: AT },
  { id: "fi-2", name: "Filial Norte", code: "NRT", kind: "FILIAL", status: "active", state: "PR", createdAt: AT, updatedAt: AT },
  { id: "fi-3", name: "Filial Sul", code: "SUL", kind: "FILIAL", status: "inactive", state: "SP", createdAt: AT, updatedAt: AT },
];
const vehicleTypes = [
  { id: "tv-1", name: "Carro leve", category: "CAR", isActive: true, createdAt: AT, updatedAt: AT },
  { id: "tv-2", name: "Moto urbana", category: "MOTORCYCLE", isActive: true, createdAt: AT, updatedAt: AT },
  { id: "tv-3", name: "Carro antigo", category: "CAR", isActive: false, createdAt: AT, updatedAt: AT },
];
const financeiras = [
  { id: "bk-1", name: "Banco Um", isActive: true, aliases: [], isGlobal: false, processCount: 3, createdAt: AT },
  { id: "bk-2", name: "Banco Dois", isActive: false, aliases: ["BD"], isGlobal: false, processCount: 0, createdAt: AT },
  { id: "bk-3", name: "Banco Três", isActive: true, aliases: [], isGlobal: true, processCount: 1, createdAt: AT },
];
const party = (id: string, name: string, kinds: string[]) => ({
  id, kind: "PERSON", displayName: name, documentType: "CPF", document: "***.000.000-**", identityConfidence: "CONFIRMED", isActive: true,
  documents: [], contacts: [], kinds, createdAt: AT, updatedAt: AT,
});
const people = [party("pe-1", "Pessoa Um", ["CLIENT"]), { ...party("pe-2", "Pessoa Dois", ["SUPPLIER"]), createdAt: "2026-07-01T00:00:00.000Z" }];
const registry = (url: URL) => {
  const kind = url.searchParams.get("kind");
  const search = url.searchParams.get("search")?.toLowerCase() ?? "";
  const month = url.searchParams.get("month");
  const rows = people
    .filter((item) => !month || item.createdAt.startsWith(month))
    .filter((item) => (!kind || item.kinds.includes(kind)) && item.displayName.toLowerCase().includes(search))
    .map((item) => ({ party: item, processCount: 0, activeProcessCount: 0 }));
  return { data: { rows, total: rows.length, page: 1, pageSize: 25, summary: { active: 2, noDocument: 0, noAddress: 2, withProcess: 0 }, byKind: { CLIENT: 1, SUPPLIER: 1 }, registrationsByMonth: [{ month: "2026-06", total: 1 }, { month: "2026-07", total: 1 }] } };
};

type Mode = "ok" | "fail" | "hang" | "refused";
type Screen = {
  readonly path: string;
  readonly load: () => Promise<() => unknown>;
  readonly list: RegExp;
  readonly body: (url: URL, empty: boolean) => unknown;
  readonly permissions: readonly string[];
  readonly firstRow: string;
  readonly rows: number;
  readonly newButton: string;
  readonly editButton: string;
  /** Permissão que dá o botão de criar e o de editar. */
  readonly writeKeys: readonly string[];
  readonly card: { readonly label: string; readonly value: string; readonly rows: number };
  readonly bar: { readonly rows: number };
};

const plain = (items: unknown[]) => (_url: URL, empty: boolean) => listOf(empty ? [] : items);

const SCREENS: Record<string, Screen> = {
  equipes: {
    path: "/cadastros/equipes",
    load: async () => (await import("../src/modules/registry/teams/pages/EquipesPage")).EquipesPage as () => unknown,
    list: /\/api\/v1\/teams$|\/api\/v1\/teams\?/,
    body: plain(teams),
    permissions: ["teams:read", "teams:create", "teams:update"],
    firstRow: "eq-1", rows: 3, newButton: "Nova equipe", editButton: "Editar equipe",
    writeKeys: ["teams:create", "teams:update"],
    card: { label: "Departamentos", value: "1", rows: 1 },
    bar: { rows: 2 },
  },
  filiais: {
    path: "/cadastros/filiais",
    load: async () => (await import("../src/modules/registry/branches/pages/FiliaisPage")).FiliaisPage as () => unknown,
    list: /\/api\/v1\/branches\?/,
    body: (url, empty) => {
      const search = url.searchParams.get("search")?.toLowerCase() ?? "";
      const kind = url.searchParams.get("kind") ?? "FILIAL";
      return listOf(empty || kind !== "FILIAL" ? [] : branches.filter((item) => `${item.name} ${item.code}`.toLowerCase().includes(search)));
    },
    permissions: ["branches:read", "branches:create", "branches:update"],
    firstRow: "fi-1", rows: 3, newButton: "Nova filial", editButton: "Editar dados da empresa",
    writeKeys: ["branches:create", "branches:update"],
    card: { label: "Filiais ativas", value: "2", rows: 2 },
    bar: { rows: 2 },
  },
  tipos: {
    path: "/cadastros/tipos-veiculo",
    load: async () => (await import("../src/modules/registry/vehicle-types/pages/VehicleTypesPage")).VehicleTypesPage as () => unknown,
    list: /\/api\/v1\/vehicle-types\?/,
    body: plain(vehicleTypes),
    permissions: ["vehicle_types:read", "vehicle_types:manage"],
    firstRow: "tv-1", rows: 3, newButton: "Novo tipo", editButton: "Editar tipo",
    writeKeys: ["vehicle_types:manage"],
    card: { label: "Tipos ativos", value: "2", rows: 2 },
    bar: { rows: 2 },
  },
  financeiras: {
    path: "/cadastros/financeiras",
    load: async () => (await import("../src/modules/registry/financial-institutions/pages/FinancialInstitutionsPage")).FinancialInstitutionsPage as () => unknown,
    list: /\/api\/v1\/financial-institutions\?/,
    body: plain(financeiras),
    permissions: ["financial_institutions:read", "financial_institutions:manage"],
    firstRow: "bk-1", rows: 3, newButton: "Nova financeira", editButton: "Editar",
    writeKeys: ["financial_institutions:manage"],
    card: { label: "Ativas", value: "2", rows: 2 },
    bar: { rows: 1 },
  },
  pessoas: {
    path: "/cadastros/pessoas",
    load: async () => (await import("../src/modules/registry/parties/pages/PessoasPage")).PessoasPage as () => unknown,
    list: /\/api\/v1\/parties\/registry\?/,
    body: (url, empty) => (empty ? { data: { ...registry(url).data, rows: [], total: 0, byKind: {} } } : registry(url)),
    permissions: ["parties:read", "parties:create", "parties:update"],
    firstRow: "pe-1", rows: 2, newButton: "Nova pessoa", editButton: "Inativar",
    writeKeys: ["parties:create", "parties:update"],
    card: { label: "Pessoas ativas", value: "2", rows: 2 },
    bar: { rows: 1 },
  },
};

async function montar(screen: Screen, cenario: { permissions?: readonly string[]; mode?: Mode; empty?: boolean } = {}) {
  const server = { mode: cenario.mode ?? ("ok" as Mode), writes: 0 };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://local");
    if ((init?.method ?? "GET") !== "GET") {
      server.writes += 1;
      return json({ data: null });
    }
    if (screen.list.test(url.pathname + url.search)) {
      if (server.mode === "hang") return new Promise<Response>(() => {});
      if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, 403);
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      return json(screen.body(url, cenario.empty === true));
    }
    if (url.pathname.endsWith("/me")) return json({ data: { accessScope: { organizationWide: true } } });
    if (url.pathname.endsWith("/users/options")) return json({ data: [{ id: "u-1", name: "Usuário Um", active: true, hasTeam: false }] });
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
  const Page = (await screen.load()) as () => null;

  const permissions = [...(cenario.permissions ?? screen.permissions)];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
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
      <MemoryRouter initialEntries={[screen.path]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim() === texto)[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const bars = () => all((el) => el.getAttribute("data-alvo") !== null);
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const chips = () => byClass("pat-filtro-chip");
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
  return { all, byClass, botao, rows, row, card, cardValue, bars, state, detail, chips, clicar, tecla, segundoPlano, fechar, server, html: () => serialize(container), esperar, act };
}

for (const [nome, screen] of Object.entries(SCREENS)) {
  test(`${nome}: cabeçalho da biblioteca; linha sem botão que abre o detalhe por clique e teclado, um por vez`, async () => {
    const tela = await montar(screen);
    assert.equal(tela.byClass("pat-page-header").length, 1);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.rows().length, screen.rows);
    assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0), "linha 213: condição esperada");
    assert.equal(tela.detail() !== undefined, false, "não devia existir");
    await tela.clicar(tela.row(screen.firstRow));
    assert.ok(tela.detail(), "linha 216: condição esperada");
    assert.ok(tela.byClass("pat-ab-detail-row").length === 1, "linha 217: condição esperada");
    await tela.clicar(tela.row(screen.firstRow));
    assert.equal(tela.detail() !== undefined, false, "não devia existir");
    await tela.tecla(tela.row(screen.firstRow), "Enter");
    assert.ok(tela.detail(), "linha 221: condição esperada");
    await tela.tecla(tela.row(screen.firstRow), " ");
    assert.equal(tela.detail() !== undefined, false, "não devia existir");
    await tela.fechar();
  });

  test(`${nome}: cartões, gráfico e lista nesta ordem; cartão filtra o número que mostra e o chip limpa; a barra filtra`, async () => {
    const tela = await montar(screen);
    const html = tela.html();
    assert.ok(html.indexOf("pat-kpi-row") >= 0 && html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"), "linha 230: condição esperada");
    assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"), "linha 231: condição esperada");
    assert.equal(tela.cardValue(screen.card.label), screen.card.value);
    assert.equal(tela.chips().length, 0);
    await tela.clicar(tela.card(screen.card.label));
    assert.equal(tela.card(screen.card.label).getAttribute("aria-pressed"), "true");
    assert.equal(tela.rows().length, screen.card.rows);
    assert.equal(tela.chips().length, 1);
    await tela.clicar(tela.card(screen.card.label));
    assert.equal(tela.rows().length, screen.rows);
    assert.equal(tela.chips().length, 0);
    await tela.clicar(tela.card(screen.card.label));
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(tela.rows().length, screen.rows);

    await tela.clicar(tela.bars()[0]);
    assert.equal(tela.bars()[0]!.getAttribute("aria-pressed"), "true");
    assert.equal(tela.rows().length, screen.bar.rows);
    assert.equal(tela.chips().length, 1);
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(tela.rows().length, screen.rows);
    await tela.fechar();
  });

  test(`${nome}: carregando, vazio, erro com "Tentar de novo" e sem permissão`, async () => {
    const carregando = await montar(screen, { mode: "hang" });
    assert.ok(carregando.byClass("ui-skeleton").length + carregando.byClass("pat-skel").length > 0, "linha 256: condição esperada");
    assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
    await carregando.fechar();

    const vazio = await montar(screen, { empty: true });
    assert.equal(vazio.state("empty"), 1);
    assert.equal(vazio.state("error"), 0);
    await vazio.fechar();

    const erro = await montar(screen, { mode: "fail" });
    assert.equal(erro.state("error"), 1);
    assert.equal(erro.state("empty"), 0);
    assert.equal(erro.cardValue(screen.card.label), "—");
    erro.server.mode = "ok";
    await erro.clicar(erro.botao("Tentar de novo"));
    assert.equal(erro.rows().length, screen.rows);
    assert.equal(erro.state("error"), 0);
    await erro.fechar();

    const negado = await montar(screen, { permissions: [] });
    assert.equal(negado.state("forbidden"), 1);
    assert.equal(negado.rows().length, 0);
    assert.equal(negado.botao(screen.newButton) !== undefined, false, "não devia existir");
    await negado.fechar();

    const recusado = await montar(screen, { mode: "refused" });
    assert.equal(recusado.state("forbidden"), 1);
    assert.equal(recusado.byClass("pat-kpi").length, 0);
    assert.equal(recusado.botao(screen.newButton) !== undefined, false, "não devia existir");
    await recusado.fechar();
  });

  test(`${nome}: criar e editar seguem com a permissão de antes, e só com ela`, async () => {
    const tela = await montar(screen);
    assert.ok(tela.botao(screen.newButton), "linha 290: condição esperada");
    await tela.clicar(tela.row(screen.firstRow));
    assert.ok(tela.botao(screen.editButton), "linha 292: condição esperada");
    await tela.fechar();

    const leitura = await montar(screen, { permissions: screen.permissions.filter((key) => !screen.writeKeys.includes(key)) });
    assert.equal(leitura.botao(screen.newButton) !== undefined, false, "não devia existir");
    await leitura.clicar(leitura.row(screen.firstRow));
    assert.ok(leitura.detail(), "linha 298: condição esperada");
    assert.equal(leitura.botao(screen.editButton) !== undefined, false, "não devia existir");
    await leitura.fechar();
  });
}

// Recarga em segundo plano: queda mantém os dados com aviso; recusa tira tudo, e uma queda depois não devolve.
for (const [nome, screen] of Object.entries(SCREENS).filter(([key]) => key !== "pessoas")) {
  test(`${nome}: 500 na recarga mantém os dados com o aviso; 403 tira lista, números e detalhe`, async () => {
    const tela = await montar(screen);
    await tela.clicar(tela.row(screen.firstRow));
    await tela.segundoPlano("fail");
    assert.equal(tela.state("stale"), 1);
    assert.equal(tela.rows().length, screen.rows);
    assert.ok(tela.detail(), "linha 312: condição esperada");
    assert.equal(tela.cardValue(screen.card.label), screen.card.value);
    for (const mode of ["refused", "fail"] as const) {
      await tela.segundoPlano(mode);
      assert.equal(tela.state("forbidden"), 1, mode);
      assert.equal(tela.rows().length, 0, mode);
      assert.equal(tela.byClass("pat-kpi").length, 0, mode);
      assert.equal(tela.detail() !== undefined, false, mode);
      assert.equal(tela.botao(screen.newButton) !== undefined, false, mode);
    }
    await tela.segundoPlano("ok");
    assert.equal(tela.rows().length, screen.rows);
    assert.equal(tela.detail() !== undefined, false, "não devia existir");
    await tela.fechar();
  });
}

// Pessoas não se atualiza sozinha: a falha e a recusa chegam na consulta seguinte (um filtro).
test("pessoas: 500 na consulta seguinte mantém os dados com o aviso; 403 tira lista, números e detalhe", async () => {
  const screen = SCREENS.pessoas!;
  const tela = await montar(screen);
  await tela.clicar(tela.row("pe-1"));
  tela.server.mode = "fail";
  await tela.clicar(tela.card("Pessoas ativas"));
  assert.equal(tela.state("stale"), 1);
  assert.equal(tela.rows().length, 2);
  tela.server.mode = "refused";
  await tela.clicar(tela.card("Pessoas ativas"));
  assert.equal(tela.state("forbidden"), 1);
  assert.equal(tela.rows().length, 0);
  assert.equal(tela.byClass("pat-kpi").length, 0);
  assert.equal(tela.detail() !== undefined, false, "não devia existir");
  await tela.fechar();
});

for (const [nome, botao] of [["equipes", "Desativar"], ["financeiras", "Inativar"]] as const) {
  test(`${nome}: ${botao} pede confirmação e o clique duplo envia uma vez só`, async () => {
    const screen = SCREENS[nome]!;
    const tela = await montar(screen);
    await tela.clicar(tela.row(screen.firstRow));
    let resposta = false;
    let perguntas = 0;
    (window as unknown as { confirm: () => boolean }).confirm = () => { perguntas += 1; return resposta; };
    await tela.clicar(tela.botao(botao));
    assert.equal(perguntas, 1);
    assert.equal(tela.server.writes, 0);
    resposta = true;
    const alvo = tela.botao(botao)!;
    const { act } = await import("react");
    await act(async () => { alvo.click(); alvo.click(); });
    await tela.clicar(tela.row(screen.firstRow));
    assert.equal(tela.server.writes, 1);
    await tela.fechar();
  });
}

for (const [nome, query, id] of [
  ["tipos", "Moto urbana", "tv-2"],
  ["financeiras", "Banco Dois", "bk-2"],
  ["equipes", "Equipe Gama", "eq-3"],
  ["filiais", "NRT", "fi-2"],
  ["pessoas", "Pessoa Dois", "pe-2"],
] as const) {
  test(`D-BUSCA-PADRAO: ${nome} abre o resultado da barra lateral sem campo próprio`, async () => {
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const tela = await montar(SCREENS[nome]!);
    try {
      assert.equal(tela.all((el) => el.localName === "input" && (el.getAttribute("type") === "search" || el.getAttribute("placeholder")?.startsWith("Buscar") === true)).length, 0);
      const found = await findPaletteItems(query);
      assert.deepEqual(found.map((item) => item.id), [id]);
      await tela.act(() => found[0]!.open());
      await tela.esperar();
      assert.equal(tela.row(id)?.getAttribute("aria-expanded"), "true");
      assert.equal(tela.chips().length, 1);
      await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
      assert.equal(tela.rows().length, SCREENS[nome]!.rows);
    } finally {
      await tela.fechar();
    }
    const negado = await montar(SCREENS[nome]!, { permissions: [] });
    try {
      assert.deepEqual(await findPaletteItems(query), []);
    } finally {
      await negado.fechar();
    }
  });
}

test("P-ONDAS-ACABAMENTO: o mês em Pessoas é exibido em português", async () => {
  const tela = await montar(SCREENS.pessoas!);
  try {
    assert.match(tela.html(), /junho de 2026/);
    assert.doesNotMatch(tela.html(), />2026-06</);
  } finally {
    await tela.fechar();
  }
});

test("a barra de mês em Pessoas recorta a lista e o chip limpa o recorte", async () => {
  const tela = await montar(SCREENS.pessoas!);
  try {
    const june = () => tela.bars().find((bar) => bar.getAttribute("data-alvo") === "2026-06");
    await tela.clicar(june());
    assert.deepEqual(tela.rows().map((row) => row.getAttribute("data-row-key")), ["pe-1"]);
    assert.equal(june()?.getAttribute("aria-pressed"), "true");
    assert.match(tela.chips()[0]?.textContent ?? "", /junho de 2026/);
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(tela.rows().length, 2);
    assert.equal(june()?.getAttribute("aria-pressed"), "false");
  } finally {
    await tela.fechar();
  }
});
