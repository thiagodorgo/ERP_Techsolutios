import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// B-PADRAO-ONDAS-WEB 1A (parte) — Etiquetas, Cidades e Pontos de Interesse montadas de verdade no DOM mínimo do
// repositório: cabeçalho da biblioteca; cartões que filtram; gráfico que filtra; linha sem botão que abre o detalhe por
// clique e por teclado; os cinco estados; cada ação de antes com a mesma permissão.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TagsPage } = await import("../src/modules/registry/tags/pages/TagsPage");
const { CitiesPage } = await import("../src/modules/registry/cities/pages/CitiesPage");
const { PontosInteressePage } = await import("../src/modules/registry/pois/pages/PontosInteressePage");

const session = mockSessionForEmail("gestor.web@techsolutions.example");
const AT = "2026-06-01T12:00:00.000Z";

const TAGS = [
  { id: "t1", name: "Alfa", color: "#3b82f6", description: "Descrição longa da etiqueta alfa", isActive: true, createdAt: AT },
  { id: "t2", name: "Beta", color: null, description: null, isActive: true, createdAt: AT },
  { id: "t3", name: "Gama", color: null, description: "outra", isActive: false, createdAt: AT },
];
const CITIES = [
  { id: "c1", kind: "MUNICIPIO", code: "3550308", name: "Campinas Teste", uf: "SP", version: "2024", isAttended: true, createdAt: AT },
  { id: "c2", kind: "MUNICIPIO", code: "3509502", name: "Santos Teste", uf: "SP", version: "2024", isAttended: true, createdAt: AT },
  { id: "c3", kind: "MUNICIPIO", code: "3304557", name: "Niterói Teste", uf: "RJ", version: "2024", isAttended: true, createdAt: AT },
  { id: "c4", kind: "UF", code: "31", name: "Minas Gerais", uf: "MG", version: "2024", isAttended: true, createdAt: AT },
];
const POIS = [
  { id: "p1", name: "Base Norte", category: "Base", latitude: -23.5, longitude: -46.6, address: "Rua Um, 10", isActive: true, createdAt: AT },
  { id: "p2", name: "Posto Sul", category: "Posto", latitude: -23.6, longitude: -46.7, address: null, isActive: true, createdAt: AT },
  { id: "p3", name: "Ponto Solto", category: null, latitude: -23.7, longitude: -46.8, address: "Rua Três, 30", isActive: false, createdAt: AT },
];

type Screen = {
  readonly label: string;
  readonly Page: React.ComponentType;
  readonly route: string;
  readonly api: string;
  readonly data: readonly { readonly id: string; readonly name: string }[];
  readonly read: string;
  readonly createPerm: string;
  readonly updatePerm: string;
  readonly createLabel: string;
  readonly title: string;
  readonly modalTitle: string;
  readonly firstCard: string;
  readonly firstCardNames: readonly string[];
  readonly emptyTitle: string;
  readonly detailLabels: readonly string[];
};

const SCREENS: readonly Screen[] = [
  {
    label: "etiquetas",
    Page: TagsPage,
    route: "/cadastros/tags",
    api: "/tags",
    data: TAGS,
    read: "tags:read",
    createPerm: "tags:create",
    updatePerm: "tags:update",
    createLabel: "Nova etiqueta",
    title: "Etiquetas",
    modalTitle: "Editar etiqueta",
    firstCard: "Ativas",
    firstCardNames: ["Alfa", "Beta"],
    emptyTitle: "Nenhuma etiqueta cadastrada",
    detailLabels: ["Nome", "Cor", "Descrição", "Situação", "Criada em"],
  },
  {
    label: "cidades",
    Page: CitiesPage,
    route: "/cadastros/cidades",
    api: "/geographic-codes",
    data: CITIES,
    read: "geographic:read",
    createPerm: "geographic:manage",
    updatePerm: "geographic:manage",
    createLabel: "Nova cidade",
    title: "Cidades",
    modalTitle: "Editar",
    firstCard: "Cidades",
    firstCardNames: ["Campinas Teste", "Niterói Teste", "Santos Teste"],
    emptyTitle: "Nenhuma cidade atendida",
    detailLabels: ["Nome", "UF", "Código do IBGE", "Versão da tabela", "Atendida", "Cadastrada em"],
  },
  {
    label: "pontos de interesse",
    Page: PontosInteressePage,
    route: "/cadastros/pontos-interesse",
    api: "/pois",
    data: POIS,
    read: "pois:read",
    createPerm: "pois:create",
    updatePerm: "pois:update",
    createLabel: "Novo ponto",
    title: "Pontos de Interesse",
    modalTitle: "Editar ponto de interesse",
    firstCard: "Ativos",
    firstCardNames: ["Base Norte", "Posto Sul"],
    emptyTitle: "Nenhum ponto de interesse cadastrado",
    detailLabels: ["Nome", "Categoria", "Coordenada", "Endereço", "Situação", "Cadastrado em"],
  },
];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Mode = "ok" | "fail" | "hang";

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount(screen: Screen, options: { permissions?: readonly string[]; mode?: Mode; data?: readonly unknown[]; total?: number } = {}) {
  const permissions = options.permissions ?? [screen.read, screen.createPerm, screen.updatePerm];
  const server = { mode: options.mode ?? ("ok" as Mode) };
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...session, user: { ...session.user, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant" }),
  );
  const data = options.data ?? screen.data;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (!url.startsWith(screen.api)) return json(404, {});
    if (server.mode === "hang") return new Promise<Response>(() => undefined);
    if (server.mode === "fail") return json(500, { error: { message: "falhou" } });
    if (options.total) return json(200, { data, pagination: { limit: 100, offset: 0, total: options.total } });
    const page = pagedList(url, data);
    return json(200, { data: page.items, pagination: page.pagination });
  }) as typeof fetch;

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [screen.route] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(screen.Page))))));
  });
  await settle();
  return {
    container,
    server,
    tick: async () => {
      await act(async () => {
        for (const interval of dom.intervals) interval.fn?.();
      });
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const byClass = (root: MiniDomNode, cls: string) => elements(root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes(cls));
const rows = (root: MiniDomNode) => byClass(root, "pat-ab-row");
const details = (root: MiniDomNode) => byClass(root, "pat-ab-detail-row");
const rowNames = (root: MiniDomNode, screen: Screen) => rows(root).map((row) => screen.data.find((item) => text(row).includes(item.name))?.name ?? text(row));
const state = (root: MiniDomNode, tone: string) => elements(root, (el) => el.getAttribute("data-state") === tone);
const buttons = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label);
const card = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === label && el.hasAttribute("aria-pressed") && (el.getAttribute("class") ?? "").includes("pat-kpi"))[0];
const bar = (root: MiniDomNode, key: string) => elements(root, (el) => el.localName === "button" && el.getAttribute("data-alvo") === key)[0];

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => el.click());
  await settle();
}

async function pressKey(el: MiniDomElement, key: string) {
  const onKeyDown = propsOf(el).onKeyDown as (event: unknown) => void;
  await act(async () => onKeyDown({ key, preventDefault() {}, stopPropagation() {} }));
  await settle();
}

for (const screen of SCREENS) {
  test(`${screen.label}: cabeçalho da biblioteca`, async () => {
    const view = await mount(screen);
    try {
      assert.equal(byClass(view.container, "pat-page-header").length, 1);
      assert.equal(byClass(view.container, "page-heading").length, 0);
      assert.equal(text(byClass(view.container, "pat-page-header__title")[0]), screen.title);
      assert.equal(buttons(view.container, screen.createLabel).length, 1);
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: a linha abre o detalhe por clique e teclado, sem botão na linha`, async () => {
    const view = await mount(screen);
    try {
      assert.equal(rows(view.container).length, screen.data.length, serialize(view.container).slice(0, 300));
      assert.equal(rows(view.container).flatMap((row) => elements(row, (el) => el.localName === "button")).length, 0);
      await press(rows(view.container)[0]);
      assert.equal(details(view.container).length, 1);
      for (const label of screen.detailLabels) assert.ok(byClass(details(view.container)[0], "pat-ab-detail-label").some((el) => text(el) === label), `propriedade ${label}`);
      await pressKey(rows(view.container)[1], "Enter");
      assert.equal(details(view.container).length, 1, "um detalhe por vez");
      assert.equal(rows(view.container)[1].getAttribute("aria-expanded"), "true");
      await pressKey(rows(view.container)[1], " ");
      assert.equal(details(view.container).length, 0);
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: cartão filtra, marca pressionado, e o chip limpa`, async () => {
    const view = await mount(screen);
    try {
      await press(card(view.container, screen.firstCard));
      assert.equal(card(view.container, screen.firstCard).getAttribute("aria-pressed"), "true");
      assert.deepEqual(rowNames(view.container, screen).sort(), [...screen.firstCardNames].sort());
      assert.match(text(view.container), new RegExp(`Filtro: ${screen.firstCard}`));
      await press(elements(view.container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
      assert.equal(rows(view.container).length, screen.data.length);
      assert.equal(card(view.container, screen.firstCard).getAttribute("aria-pressed"), "false");
      await press(card(view.container, screen.firstCard));
      await press(card(view.container, screen.firstCard));
      assert.equal(rows(view.container).length, screen.data.length, "segundo clique tira o filtro");
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: carregando e vazio`, async () => {
    const loading = await mount(screen, { mode: "hang" });
    try {
      assert.ok(byClass(loading.container, "ui-skeleton").length > 0, serialize(loading.container).slice(0, 600));
    } finally {
      await loading.unmount();
    }
    const empty = await mount(screen, { data: [] });
    try {
      assert.equal(state(empty.container, "empty").length, 1);
      assert.match(text(empty.container), new RegExp(screen.emptyTitle));
    } finally {
      await empty.unmount();
    }
  });

  test(`${screen.label}: erro sem dado mostra "—" e tentar de novo`, async () => {
    const view = await mount(screen, { mode: "fail" });
    try {
      assert.equal(state(view.container, "error").length, 1);
      assert.equal(state(view.container, "stale").length, 0);
      assert.equal(state(view.container, "empty").length, 0);
      assert.ok(byClass(view.container, "pat-kpi__value").every((el) => text(el) === "—"), "nunca zero em erro");
      view.server.mode = "ok";
      await press(buttons(view.container, "Tentar de novo")[0]);
      assert.equal(rows(view.container).length, screen.data.length);
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: falha na atualização mantém o dado, com a faixa de desatualizado`, async () => {
    const view = await mount(screen);
    try {
      view.server.mode = "fail";
      await view.tick();
      assert.equal(state(view.container, "stale").length, 1);
      assert.equal(state(view.container, "error").length, 0);
      assert.equal(rows(view.container).length, screen.data.length);
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: sem permissão de leitura`, async () => {
    const view = await mount(screen, { permissions: ["dashboard:read"] });
    try {
      assert.equal(state(view.container, "forbidden").length, 1);
      assert.equal(rows(view.container).length, 0);
      assert.equal(buttons(view.container, screen.createLabel).length, 0);
    } finally {
      await view.unmount();
    }
  });

  test(`${screen.label}: editar e cadastrar seguem a permissão de antes`, async () => {
    const allowed = await mount(screen);
    try {
      await press(rows(allowed.container)[0]);
      await press(buttons(details(allowed.container)[0], "Editar")[0]);
      assert.match(text(allowed.container), new RegExp(screen.modalTitle));
    } finally {
      await allowed.unmount();
    }
    const readOnly = await mount(screen, { permissions: [screen.read] });
    try {
      assert.equal(buttons(readOnly.container, screen.createLabel).length, 0);
      await press(rows(readOnly.container)[0]);
      assert.equal(details(readOnly.container).length, 1);
      assert.equal(buttons(readOnly.container, "Editar").length, 0);
    } finally {
      await readOnly.unmount();
    }
  });

  // As cidades são lidas por inteiro; etiquetas e pontos leem uma janela e dizem o corte.
  if (screen.api === "/geographic-codes") test("cidades: lista maior que uma página é lida inteira, sem aviso de corte", async () => {
    const view = await mount(screen, { data: Array.from({ length: 150 }, (_, index) => ({ ...CITIES[0], id: `c-${index}`, name: `Vila ${index}` })) });
    try {
      assert.match(text(view.container), /150Cidades/);
      assert.doesNotMatch(text(view.container), /nos primeiros/);
    } finally {
      await view.unmount();
    }
  });
  else test(`${screen.label}: lista cortada diz "nos primeiros N"`, async () => {
    const view = await mount(screen, { total: 500 });
    try {
      assert.match(text(view.container), new RegExp(`nos primeiros ${screen.data.length}`));
    } finally {
      await view.unmount();
    }
  });
}

test("cidades: o gráfico por UF filtra a lista", async () => {
  const view = await mount(SCREENS[1]);
  try {
    await press(bar(view.container, "SP"));
    assert.deepEqual(rowNames(view.container, SCREENS[1]).sort(), ["Campinas Teste", "Santos Teste"]);
    assert.equal(bar(view.container, "SP").getAttribute("aria-pressed"), "true");
    assert.match(text(view.container), /Filtro: UF SP/);
    await press(bar(view.container, "SP"));
    assert.equal(rows(view.container).length, CITIES.length);
  } finally {
    await view.unmount();
  }
});

test("pontos de interesse: o gráfico por categoria filtra a lista", async () => {
  const view = await mount(SCREENS[2]);
  try {
    await press(bar(view.container, "Posto"));
    assert.deepEqual(rowNames(view.container, SCREENS[2]), ["Posto Sul"]);
    assert.match(text(view.container), /Filtro: Categoria Posto/);
    await press(elements(view.container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(rows(view.container).length, POIS.length);
  } finally {
    await view.unmount();
  }
});

// G1 — gravação confirmada + falha ao recarregar a lista: a edição seguinte parte do registro devolvido ao salvar.
const EDITS = [
  { screen: SCREENS[0], prefix: "tag", other: "description", value: "Segunda edição" },
  { screen: SCREENS[1], prefix: "city", other: "uf", value: "MG" },
  { screen: SCREENS[2], prefix: "poi", other: "category", value: "Pátio" },
] as const;

for (const { screen, prefix, other, value } of EDITS) {
  test(`${screen.label}: a segunda edição preserva a primeira depois da falha de listagem`, async () => {
    const view = await mount(screen);
    const listFetch = globalThis.fetch;
    const persisted: Record<string, unknown> = { ...screen.data[0] };
    const patches: Record<string, unknown>[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "PATCH") return listFetch(input, init);
      const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
      patches.push(patch);
      Object.assign(persisted, patch);
      view.server.mode = "fail";
      return json(200, { data: persisted });
    }) as typeof fetch;

    const form = () => elements(view.container, (el) => el.localName === "form" && typeof propsOf(el).onSubmit === "function")[0];
    async function edit(change: () => void) {
      await press(buttons(details(view.container)[0], "Editar")[0]);
      await act(async () => change());
      await act(async () => (propsOf(form()).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
      await settle();
    }
    const type = (field: string, next: string) => () => {
      const input = elements(view.container, (el) => el.getAttribute("id") === `${prefix}-field-${field}`)[0];
      (propsOf(input).onChange as (event: unknown) => void)({ target: { value: next } });
    };

    try {
      const row = () => rows(view.container).find((el) => text(el).includes("Revisada"));
      await press(rows(view.container).find((el) => text(el).includes(screen.data[0].name)));
      await edit(type("name", "Revisada"));
      assert.equal(state(view.container, "stale").length, 1);
      assert.ok(row(), "a lista passa a mostrar o registro devolvido ao salvar");
      await edit(type(other, value));
      assert.equal(patches.length, 2);
      assert.equal(persisted.name, "Revisada", "a segunda edição só alterou outro campo");
      assert.deepEqual(patches, [{ name: "Revisada" }, { [other]: value }], "o PATCH leva só o que mudou");
      assert.match(text(row()!) + text(details(view.container)[0]), new RegExp(value));

      // Ligar/desligar a situação segue a mesma regra (cidade deixa de ser atendida e sai da lista).
      await edit(() => {
        const box = elements(form(), (el) => el.localName === "input" && (propsOf(el).type as string) === "checkbox")[0];
        (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: false } });
      });
      assert.equal(Object.keys(patches[2]).join(), "isActive" in persisted && prefix !== "city" ? "isActive" : "isAttended");
      assert.equal(persisted.name, "Revisada");
      if (prefix === "city") assert.equal(row(), undefined);
      else assert.match(text(row()!), /Inativ/);
    } finally {
      globalThis.fetch = listFetch;
      await view.unmount();
    }
  });
}

// D-BUSCA-PADRAO: a busca do cadastro usa a barra lateral e abre a linha encontrada.
for (const screen of SCREENS) {
  test("sidebar das ondas: " + screen.label + " encontra e abre sem busca própria", async () => {
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const view = await mount(screen);
    try {
      assert.equal(elements(view.container, (el) => el.localName === "input" && (el.getAttribute("type") === "search" || (el.getAttribute("placeholder") ?? "").startsWith("Buscar"))).length, 0);
      const target = screen.data[screen.data.length - 1]!;
      const found = await findPaletteItems(target.name);
      assert.equal(found.length, 1, "a busca da sidebar encontra o cadastro carregado");
      assert.equal(found[0]!.id, target.id);
      await act(async () => found[0]!.open());
      await settle();
      assert.equal(rows(view.container).length, 1);
      assert.ok(text(details(view.container)[0]!).includes(target.name), "a escolha abre o detalhe certo");
      assert.ok(text(view.container).includes("Filtro:"), "o recorte da busca fica visível e removível");
    } finally { await view.unmount(); }
    assert.deepEqual(await findPaletteItems(screen.data[0]!.name), [], "sair da tela retira a fonte");
    const denied = await mount(screen, { permissions: [] });
    try { assert.deepEqual(await findPaletteItems(screen.data[0]!.name), []); }
    finally { await denied.unmount(); }
  });
}
