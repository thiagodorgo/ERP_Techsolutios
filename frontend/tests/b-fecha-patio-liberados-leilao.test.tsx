import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, serialize, text, type MiniDomNode } from "./helpers/mini-dom";
import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail, eventLots } from "./helpers/leiloes-aparencias.fixture";

// B-FECHA-PATIO-QR-LEILAO (Fatia 06L) — a aba "Liberados por leilão" de Leilões, no DOM mínimo da trilha, com a
// página REAL (`LeiloesPage`), os provedores reais, o hook real e o `fetch` como único dublê. Prende:
//   T-LL-01  a aba existe nas aparências A, B e C, abre por ?aba=liberados e traz a contagem da etapa AUCTION_CLOSED;
//   T-LL-02  a lista pede só AUCTION_CLOSED ao servidor, 20 por página, com offset, e não filtra no navegador;
//   T-LL-03  linha sem botão, detalhe com "Abrir dossiê", sem proprietário e sem a palavra do edital NA ABA;
//   T-LL-04  carregando, vazio, erro, acesso não permitido e dados desatualizados.
// (A asserção "sem edital" olha só a aba — lista e detalhe —, porque o cartão lateral da aparência C desenha a data
// do edital em todas as abas.)
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route } = await import("react-router-dom");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-liberados-leilao";
const BRANCH_ID = "fil-matriz-01";
const PERMISSIONS = ["impound:read", "auction:manage"];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls: string[] = [];

// A resposta do servidor para a fila de leilão com status=AUCTION_CLOSED (os bytes da lista de processos). Traz de
// propósito campos de proprietário que a tela NÃO pode mostrar.
const releasedItem = (n: number) => ({
  id: `proc-lib-${n}`,
  vehiclePlate: `LIB${n}A23`,
  sealNumber: `LAC-${1000 + n}`,
  vehicleBrand: "Fiat",
  vehicleModel: "Uno",
  vehicleColor: "Prata",
  vehicleUnidentified: false,
  status: "AUCTION_CLOSED",
  statusLabel: "Leilão concluído",
  activeAuctionEvent: n % 2 === 0 ? { id: "evt-pub", name: "Leilão de abril" } : null,
  enteredAt: "2026-01-10T08:00:00.000Z",
  releasedAt: null,
  branchName: "Matriz",
  uopName: "Pátio Norte",
  originAuthority: "Autoridade solicitante municipal",
  ownerName: "Proprietario Sigiloso Silva",
  owner_name: "Proprietario Sigiloso Silva",
});
const releasedPage = (offset: number, total: number, count: number) => ({
  items: Array.from({ length: count }, (_, i) => releasedItem(offset + i + 1)),
  pagination: { limit: 20, offset, total },
});

type Mode = { released: (url: URL, call: number) => Response | Promise<Response> };
let mode: Mode = { released: (url) => json(200, releasedPage(Number(url.searchParams.get("offset") ?? 0), 45, Math.min(20, 45 - Number(url.searchParams.get("offset") ?? 0)))) };
let releasedCalls = 0;

let summaryForbidden = false;

function installFetch() {
  calls.length = 0;
  releasedCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    const id = /^\/auction-events\/([^/?]+)/.exec(url)?.[1];
    if (/^\/auction-events\/summary$/.test(url)) return summaryForbidden ? json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "sem permissão" } }) : json(200, AUCTION_SUMMARY);
    if (id && /\/lots(\?|$)/.test(url)) return json(200, eventLots(id));
    if (id && /^\/auction-events\/[^/?]+(\?|$)/.test(url)) return json(200, eventDetail(id));
    if (/^\/auction-events(\?|$)/.test(url)) return json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length });
    if (/^\/impound-processes\/auction-funnel(\?|$)/.test(url)) return json(200, AUCTION_FUNNEL);
    if (/^\/impound-processes\?/.test(url)) {
      const parsed = new URL(url, "http://x");
      if (parsed.searchParams.get("status") === "AUCTION_CLOSED" || parsed.searchParams.has("offset")) {
        releasedCalls += 1;
        return mode.released(parsed, releasedCalls);
      }
      return json(200, AUCTION_FUNNEL_PROCESSES);
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seedSessionAndContext() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: BRANCH_ID, branchName: "Matriz", role: "Gestor Operacional", permissions: PERMISSIONS, enabledModules: ["patios"], scope: "tenant" }),
  );
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function pressKey(el: MiniDomElement | undefined, key: string) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onKeyDown = propsOf(el).onKeyDown as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", `onKeyDown ausente em <${el.localName}>`);
  await act(async () => {
    onKeyDown!({ key, preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

const menuItem = (container: MiniDomNode, label: string) =>
  elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-leiloes")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label)))[0];
const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const tabButton = (container: MiniDomNode) => elements(container, (el) => el.localName === "button" && hasClass(el, "pat-os-tab") && text(el).includes("Liberados por leilão"))[0];
const tabRegion = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-aba") === "liberados")[0];
const rowsOf = (region: MiniDomNode) => elements(region, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row") && el.hasAttribute("data-row-key"));
const detailRowsOf = (region: MiniDomNode) => elements(region, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));
const buttonText = (region: MiniDomNode, label: string) => elements(region, (el) => el.localName === "button" && text(el).includes(label))[0];
const releasedUrls = () => calls.filter((call) => /^GET \/impound-processes\?/.test(call) && /status=AUCTION_CLOSED/.test(call));

async function mount(entry = "/patios/leiloes?aba=liberados") {
  seedSessionAndContext();
  installFetch();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [entry] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
              h(Routes, null, h(Route, { path: "/patios/leiloes", element: h(LeiloesPage) })))))),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const OPTIONS = ["A · Lista padrão com indicadores", "B · Lista com painel analítico", "C · Agenda do leilão"];

test("T-LL-01: aba Liberados por leilão nas aparências A, B e C e por ?aba=liberados", async () => {
  mode = { released: (url) => json(200, releasedPage(Number(url.searchParams.get("offset") ?? 0), 45, Math.min(20, 45 - Number(url.searchParams.get("offset") ?? 0)))) };
  const { container, unmount } = await mount();
  try {
    for (const option of OPTIONS) {
      await press(menuItem(container, option));
      const button = tabButton(container);
      assert.ok(button, `${option}: a aba "Liberados por leilão" existe`);
      assert.equal(button.getAttribute("aria-pressed"), "true", `${option}: ?aba=liberados deixa a aba ativa`);
      assert.match(text(button), /4/, `${option}: a contagem é a da etapa AUCTION_CLOSED do funil (4)`);
      assert.ok(tabRegion(container), `${option}: a região da aba está na tela`);
      assert.equal(rowsOf(tabRegion(container)!).length, 20, `${option}: 20 linhas da primeira página`);
    }
  } finally {
    await unmount();
  }
});

test("T-LL-02: a lista pede só AUCTION_CLOSED ao servidor, 20 por página, com offset", async () => {
  mode = { released: (url) => json(200, releasedPage(Number(url.searchParams.get("offset") ?? 0), 45, Math.min(20, 45 - Number(url.searchParams.get("offset") ?? 0)))) };
  const { container, unmount } = await mount();
  try {
    const first = releasedUrls();
    assert.equal(first.length, 1, `uma consulta ao abrir: ${JSON.stringify(calls)}`);
    const params = new URL(first[0].replace(/^GET /, ""), "http://x").searchParams;
    assert.equal(params.get("queue"), "auction");
    assert.equal(params.get("status"), "AUCTION_CLOSED");
    assert.equal(params.get("limit"), "20");
    assert.equal(params.get("offset"), "0");
    assert.equal(params.get("sort_by"), "entered_at");
    assert.equal(params.get("sort_dir"), "desc");
    assert.match(text(tabRegion(container)!), /1–20 de 45/, "o total vem do servidor");
    await press(elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Próxima página")[0]);
    const second = releasedUrls();
    assert.equal(second.length, 2, "a página seguinte é nova consulta ao servidor");
    assert.equal(new URL(second[1].replace(/^GET /, ""), "http://x").searchParams.get("offset"), "20");
    assert.equal(rowsOf(tabRegion(container)!).length, 20);
    assert.match(text(tabRegion(container)!), /21–40 de 45/);
  } finally {
    await unmount();
  }
  // Fora da aba, a lista não é pedida.
  const other = await mount("/patios/leiloes");
  try {
    assert.equal(releasedUrls().length, 0, "a aba inativa não consulta a lista");
  } finally {
    await other.unmount();
  }
});

test("T-LL-03: linha sem botão, detalhe com Abrir dossiê, sem proprietário e sem edital na aba", async () => {
  mode = { released: () => json(200, releasedPage(0, 2, 2)) };
  const { container, unmount } = await mount();
  try {
    for (const option of OPTIONS) {
      await press(menuItem(container, option));
      const region = tabRegion(container)!;
      const rows = rowsOf(region);
      assert.equal(rows.length, 2, `${option}: 2 linhas`);
      for (const tr of rows) {
        assert.equal(elements(tr, (el) => el.localName === "button" || el.localName === "a").length, 0, `${option}: linha sem botão nem link`);
      }
      const header = text(elements(region, (el) => el.localName === "thead")[0]!);
      for (const label of ["PLACA", "LACRE", "VEÍCULO", "ENTRADA", "DIAS"]) assert.match(header, new RegExp(label), `${option}: coluna ${label}`);
      assert.match(header, /LOTE/, `${option}: coluna Lote/leilão`);
      assert.doesNotMatch(header, /SAÍDA/, `${option}: sem coluna Saída (releasedAt só existe depois da entrega ao arrematante)`);
      assert.match(text(rows[0]), /LIB1A23/);
      assert.match(text(rows[0]), /LAC-1001/);
      assert.match(text(rows[0]), /Fiat Uno Prata/);

      await press(rows[0]);
      assert.equal(detailRowsOf(region).length, 1, `${option}: o clique abre o detalhe`);
      await pressKey(rows[1], "Enter");
      assert.equal(detailRowsOf(region).length, 1, `${option}: Enter abre outro e fecha o anterior (um por vez)`);
      const detail = detailRowsOf(region)[0];
      const dossier = elements(detail, (el) => el.localName === "a" && text(el).includes("Abrir dossiê"))[0];
      assert.ok(dossier, `${option}: "Abrir dossiê" no detalhe`);
      assert.equal(dossier.getAttribute("href"), "/patios/processos/proc-lib-2", `${option}: o link leva ao dossiê do processo`);
      assert.match(text(detail), /Autoridade solicitante municipal/);
      assert.match(text(detail), /Matriz · Pátio Norte/);
      await pressKey(rows[1], " ");
      assert.equal(detailRowsOf(region).length, 0, `${option}: Espaço alterna e fecha`);

      // Só a aba (lista e detalhe) é julgada: o cartão lateral da aparência C desenha o edital em toda aba.
      await press(rows[0]);
      const tabText = text(region);
      assert.doesNotMatch(tabText, /edital/i, `${option}: nenhuma palavra do edital na aba`);
      assert.doesNotMatch(serialize(region), /Proprietario Sigiloso/i, `${option}: nenhum proprietário na aba`);
      await press(rows[0]);
    }
  } finally {
    await unmount();
  }
});

test("T-LL-04: estados carregando, vazio, erro, acesso não permitido e desatualizado", async () => {
  // carregando: a resposta fica pendente
  let release: (response: Response) => void = () => undefined;
  mode = { released: () => new Promise<Response>((resolve) => { release = resolve; }) };
  let view = await mount();
  try {
    assert.match(serialize(tabRegion(view.container) ?? view.container), /aria-busy="true"|Carregando/, "carregando enquanto a lista não chega");
    await act(async () => release(json(200, releasedPage(0, 0, 0))));
    await settle();
    assert.match(text(tabRegion(view.container)!), /Nenhum veículo liberado por leilão/, "vazio");
  } finally {
    await view.unmount();
  }

  // erro, com "Tentar novamente" que refaz a consulta
  mode = { released: (_url, call) => (call === 1 ? json(500, { error: { code: "INTERNAL", reason: "internal", message: "falha" } }) : json(200, releasedPage(0, 2, 2))) };
  view = await mount();
  try {
    const region = tabRegion(view.container)!;
    assert.match(text(region), /Não foi possível carregar/, "erro");
    await press(buttonText(region, "Tentar novamente"));
    assert.equal(rowsOf(tabRegion(view.container)!).length, 2, "tentar de novo mostra a lista");
  } finally {
    await view.unmount();
  }

  // acesso não permitido: 403 não é erro comum
  mode = { released: () => json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "sem permissão" } }) };
  view = await mount();
  try {
    const region = tabRegion(view.container)!;
    assert.match(text(region), /Acesso não permitido/, "403 = acesso não permitido");
    assert.doesNotMatch(text(region), /Não foi possível carregar/, "403 não vira erro comum");
  } finally {
    await view.unmount();
  }

  // dados desatualizados: a segunda consulta (em segundo plano) falha e a lista antiga fica à vista
  mode = { released: (_url, call) => (call === 1 ? json(200, releasedPage(0, 2, 2)) : json(500, { error: { code: "INTERNAL", reason: "internal", message: "falha" } })) };
  view = await mount();
  try {
    for (const interval of dom.intervals) await act(async () => { interval.fn?.(); });
    await settle();
    const region = tabRegion(view.container)!;
    assert.equal(rowsOf(region).length, 2, "a lista antiga segue à vista");
    assert.ok(elements(region, (el) => el.getAttribute("data-state") === "stale")[0], "aviso de dados desatualizados na aba");
  } finally {
    await view.unmount();
  }
});

// V3 (revisão do #1060) — resposta atrasada nunca vence a nova; a troca de página não deixa as linhas antigas sob o
// rodapé novo. A atualização em segundo plano da página 1 fica lenta; o usuário vai para a página 2; a resposta antiga chega.
test("T-LL-05: resposta atrasada não vence a página nova e a troca de página não mantém as linhas antigas", async () => {
  let releaseSlow: (response: Response) => void = () => undefined;
  let slowOnce = false;
  let slowTaken = false;
  mode = {
    released: (url) => {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (offset === 0 && slowOnce && !slowTaken) {
        slowTaken = true;
        return new Promise<Response>((resolve) => { releaseSlow = resolve; });
      }
      return json(200, releasedPage(offset, 80, 20));
    },
  };
  const { container, unmount } = await mount();
  try {
    assert.equal(rowsOf(tabRegion(container)!).length, 20);
    slowOnce = true;
    for (const interval of dom.intervals) await act(async () => { interval.fn?.(); });
    await settle();
    await press(elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Próxima página")[0]);
    let region = tabRegion(container)!;
    assert.match(text(region), /21–40 de 80/, "a página 2 está na tela");
    assert.match(text(rowsOf(region)[0]), /LIB21A23/, "as linhas são as da página 2");
    await act(async () => releaseSlow(json(200, releasedPage(0, 80, 20))));
    await settle();
    region = tabRegion(container)!;
    assert.match(text(region), /21–40 de 80/, "a resposta antiga da página 1 foi descartada (rodapé)");
    assert.match(text(rowsOf(region)[0]), /LIB21A23/, "a resposta antiga da página 1 foi descartada (linhas)");
  } finally {
    await unmount();
  }

  // durante a troca de página, as linhas da página anterior não ficam sob o rodapé novo
  let releasePage2: (response: Response) => void = () => undefined;
  mode = {
    released: (url) => {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (offset === 20) return new Promise<Response>((resolve) => { releasePage2 = resolve; });
      return json(200, releasedPage(offset, 80, 20));
    },
  };
  const second = await mount();
  try {
    await press(elements(second.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Próxima página")[0]);
    const region = tabRegion(second.container)!;
    assert.equal(rowsOf(region).length, 0, "enquanto a página 2 carrega, nenhuma linha da página 1 fica à vista");
    assert.doesNotMatch(text(region), /1–20 de 80/, "e o rodapé antigo também sai");
    await act(async () => releasePage2(json(200, releasedPage(20, 80, 20))));
    await settle();
    assert.equal(rowsOf(tabRegion(second.container)!).length, 20);
  } finally {
    await second.unmount();
  }
});

// V4 (revisão do #1060) — se a tela de Leilões recebe 403, a aba também diz "Acesso não permitido".
test("T-LL-06: tela de Leilões com 403 mostra acesso não permitido também na aba Liberados por leilão", async () => {
  mode = { released: () => json(200, releasedPage(0, 2, 2)) };
  summaryForbidden = true;
  const { container, unmount } = await mount();
  try {
    assert.match(text(container), /Acesso não permitido/);
    assert.equal(rowsOf(container).length, 0, "nenhuma linha de veículo à vista");
  } finally {
    summaryForbidden = false;
    await unmount();
  }
});

// D1 (delta da revisão do #1060) — número nunca se corta: a coluna DIAS cabe 5 dígitos (99999) sem reticências.
test("T-LL-07: a coluna DIAS cabe 1441 e 12345 inteiros (largura declarada e valor sem corte)", async () => {
  const big = (n: number, days: number) => ({ ...releasedItem(n), enteredAt: new Date(Date.now() - days * 86_400_000).toISOString() });
  mode = { released: () => json(200, { items: [big(1, 1441), big(2, 12345)], pagination: { limit: 20, offset: 0, total: 2 } }) };
  const { container, unmount } = await mount();
  try {
    const region = tabRegion(container)!;
    const rows = rowsOf(region);
    assert.match(text(rows[0]), /1441/);
    assert.match(text(rows[1]), /12345/);
    const headers = elements(region, (el) => el.localName === "th").map((el) => text(el).trim());
    const diasIndex = headers.findIndex((label) => /DIAS/.test(label));
    assert.ok(diasIndex >= 0, "coluna DIAS");
    const cols = elements(region, (el) => el.localName === "col");
    const width = Number(String((cols[diasIndex] as MiniDomElement).style.width ?? (propsOf(cols[diasIndex]).style as { width?: unknown } | undefined)?.width).replace("px", ""));
    assert.ok(width >= 76, `a coluna DIAS declara ${width}px; 5 dígitos pedem pelo menos 76`);
  } finally {
    await unmount();
  }
});

// D2 (delta da revisão do #1060) — sem permissão, nenhum número aparece em lugar nenhum da tela.
test("T-LL-08: tela de Leilões com 403 não mostra número de veículos em lugar nenhum", async () => {
  mode = { released: () => json(200, releasedPage(0, 45, 20)) };
  summaryForbidden = true;
  const { container, unmount } = await mount();
  try {
    const all = text(container);
    assert.match(all, /Acesso não permitido/);
    assert.doesNotMatch(all, /\d+ veículos/, "nenhuma contagem de veículos no topo");
    assert.doesNotMatch(all, /45/, "o total do servidor não aparece");
    assert.equal(elements(container, (el) => el.localName === "nav" && el.getAttribute("aria-label") === "Paginação da lista").length, 0, "sem rodapé de paginação");
  } finally {
    summaryForbidden = false;
    await unmount();
  }
});
