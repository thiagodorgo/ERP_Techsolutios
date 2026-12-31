import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, MiniDomElement, propsOf, serialize, text, type MiniDomNode } from "./helpers/mini-dom";
import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail, eventLots } from "./helpers/leiloes-aparencias.fixture";

// B-LEG-M06-LOTE-ENVIO (F6) — o quadro "Envio ao leiloeiro" no detalhe do leilão, com a página REAL, os provedores
// reais e a rede como único dublê (respostas com a forma medida das 4 rotas de /auction-events/:id/lot-dispatches):
//   EL-01 (T-17) sem auction:send_lot o histórico aparece e nenhuma ação existe;
//   EL-02 montar: escolhe o leiloeiro, manda só o id dele e não promete envio;
//   EL-03 enviar: o aceite do pedido (202) NÃO vira "Enviado"; só a situação do servidor vira;
//   EL-04 reenviar lote desatualizado: explica, relê e não promete pacote novo que o servidor recusaria;
//   EL-05 cada situação oferece só o que o servidor aceita;
//   EL-06 carregando, vazio, erro com nova tentativa e sem acesso; falha nunca é lista vazia;
//   EL-07 trocar de leilão descarta a resposta atrasada do anterior;
//   EL-08 envio de e-mail desligado e queda de rede explicados, sem "Enviado";
//   EL-09 leiloeiro recusado se corrige na própria janela.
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

const TENANT_ID = "org-envio-leiloeiro";
const READ = ["impound:read"];
const SEND = ["impound:read", "auction:send_lot"];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "texto interno do servidor" } });

const AUCTIONEERS = [
  { id: "leil-1", branchId: null, name: "Leiloeiro Exemplo", registrationNumber: "123", email: "contato@leiloeiro.example", status: "ACTIVE" },
  { id: "leil-2", branchId: null, name: "Leiloeiro Sem Contato", registrationNumber: null, email: null, status: "ACTIVE" },
  { id: "leil-3", branchId: null, name: "Leiloeiro Desligado", registrationNumber: null, email: "x@leiloeiro.example", status: "INACTIVE" },
];
const dispatch = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "envio-1", eventId: "evt-draft", auctioneerId: "leil-1", recipientEmail: "contato@leiloeiro.example", status, itemCount: 2,
  createdAt: "2026-02-20T13:00:00.000Z", updatedAt: "2026-02-20T13:05:00.000Z", ...extra,
});

type Call = { readonly method: string; readonly url: string; readonly body: unknown };
let calls: Call[] = [];
let listDispatches: (eventId: string) => Response | Promise<Response>;
let auctioneers: () => Response;
let lotNotices: () => Response;
let lotsResponse: (eventId: string, page: string | null) => Response;
let action: (call: Call) => Response | Promise<Response>;
let portal: (call: Call) => Response;
let backendRoles: string[] = [];

function installFetch() {
  calls = [];
  listDispatches = () => json(200, { items: [] });
  lotNotices = () => json(200, { items: [], total: 0, page: 1, limit: 25 });
  auctioneers = () => json(200, { data: AUCTIONEERS });
  lotsResponse = (id) => json(200, eventLots(id));
  backendRoles = [];
  portal = () => refusal(403, "forbidden");
  action = () => json(202, { attempt_id: "tentativa-1", status: "queued" });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const id = /^\/auction-events\/([^/?]+)/.exec(url)?.[1];
    if (id && /\/lot-notices/.test(url)) return call.method === "GET" ? lotNotices() : action(call);
    if (id && /\/lot-dispatches/.test(url)) return call.method === "GET" ? listDispatches(id) : action(call);
    if (url === "/letter-cadastros/auctioneers") return auctioneers();
    if (/\/portal-access/.test(url)) return portal(call);
    if (url === "/auction-events/summary") return json(200, AUCTION_SUMMARY);
    if (id && /\/lots(\?|$)/.test(url)) return lotsResponse(id, new URLSearchParams(url.split("?")[1]).get("page"));
    if (id) return json(200, eventDetail(id));
    if (/^\/auction-events(\?|$)/.test(url)) return json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length });
    if (/^\/impound-processes\/auction-funnel/.test(url)) return json(200, AUCTION_FUNNEL);
    return json(200, AUCTION_FUNNEL_PROCESSES);
  }) as typeof fetch;
}

async function mount(permissions: readonly string[]) {
  dom.storage.clear();
  dom.intervals.length = 0;
  // Papel comum: a sessão de exemplo é de administrador da plataforma, que passa por cima de toda permissão.
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], backendRoles, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/patios/leiloes"] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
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

async function withPage(permissions: readonly string[], run: (container: MiniDomNode) => Promise<void>, prepare?: () => void) {
  installFetch();
  prepare?.();
  const page = await mount(permissions);
  try {
    await run(page.container);
  } finally {
    await page.unmount();
  }
}

const event = (el: MiniDomElement) => ({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
async function press(el: MiniDomElement | undefined, label = "") {
  assert.ok(el, `elemento a acionar não encontrado: ${label}`);
  await act(async () => (propsOf(el).onClick as (ev: unknown) => void)(event(el)));
  await settle();
}
async function submit(container: MiniDomNode) {
  const form = elements(dialog(container)!, (el) => el.localName === "form")[0];
  await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)(event(form)));
  await settle();
}
const open = (container: MiniDomNode, id = "evt-draft") => press(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0], id);
const panel = (container: MiniDomNode) => {
  const found = elements(container, (el) => el.hasAttribute("data-envio-leiloeiro"))[0];
  assert.ok(found, "quadro Envio ao leiloeiro ausente");
  return found;
};
const labels = (container: MiniDomNode) => elements(panel(container), (el) => el.localName === "button").map((el) => text(el).trim());
const button = (container: MiniDomNode, label: string) => elements(panel(container), (el) => el.localName === "button" && text(el).trim() === label)[0];
const openDispatch = async (container: MiniDomNode, id = "envio-1") => {
  const target = elements(panel(container), (el) => el.getAttribute("data-row-key") === id)[0];
  if (target?.getAttribute("aria-expanded") !== "true") await press(target, id);
};
const dialog = (container: MiniDomNode): MiniDomElement | undefined => elements(container, (el) => el.getAttribute("role") === "dialog")[0];
const situations = (container: MiniDomNode) => elements(panel(container), (el) => el.hasAttribute("data-envio-situacao")).map((el) => el.getAttribute("data-envio-situacao"));
const posts = () => calls.filter((call) => call.method === "POST");
const reads = () => calls.filter((call) => call.method === "GET" && /\/lot-dispatches$/.test(call.url)).length;

test("[L8B] histórico conserva lote substituído e mostra os marcos comprovados do vigente", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    assert.deepEqual(situations(container), ["SUPERSEDED", "CONFIRMED"]);
    assert.match(text(panel(container)), /Substituído/);
    const timeline = elements(panel(container), (el) => el.getAttribute("aria-label") === "Linha do tempo do lote vigente")[0];
    assert.ok(timeline);
    assert.deepEqual(elements(timeline, (el) => el.localName === "time").map((el) => el.getAttribute("datetime") ?? el.getAttribute("dateTime")), [
      "2026-02-20T13:00:00.000Z", "2026-02-20T13:06:00.000Z", "2026-02-20T13:08:00.000Z", "2026-02-20T13:09:00.000Z",
    ]);
    assert.ok(button(container, "Reenviar ao leiloeiro"));
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("SUPERSEDED", { id: "envio-anterior" }), dispatch("CONFIRMED", {
      downloadedAt: "2026-02-20T13:08:00.000Z", confirmedAt: "2026-02-20T13:09:00.000Z",
      attempts: [
        { attemptNo: 1, status: "SENT", completedAt: "2026-02-20T13:06:00.000Z" },
        { attemptNo: 2, status: "FAILED", completedAt: "2026-02-20T13:07:00.000Z" },
      ],
    })] });
  });
});

test("[L8B] abrir o envio substituído mostra seus marcos e preserva o reenvio do vigente", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    const row = (id: string) => elements(panel(container), (el) => el.getAttribute("data-row-key") === id)[0];
    await press(row("envio-anterior"), "abrir envio substituído");
    assert.equal(row("envio-anterior").getAttribute("aria-expanded"), "true");
    assert.equal(row("envio-1").getAttribute("aria-expanded"), "false");
    assert.equal(button(container, "Reenviar ao leiloeiro"), undefined);
    const timeline = elements(panel(container), (el) => el.getAttribute("aria-label") === "Linha do tempo do lote substituído")[0];
    assert.ok(timeline);
    assert.ok(elements(timeline, (el) => el.localName === "time").some((el) =>
      (el.getAttribute("datetime") ?? el.getAttribute("dateTime")) === "2026-02-19T13:08:00.000Z"));
    await press(row("envio-anterior"), "fechar envio substituído");
    assert.equal(row("envio-anterior").getAttribute("aria-expanded"), "false");
    await press(row("envio-1"), "reabrir envio vigente");
    await press(button(container, "Reenviar ao leiloeiro"), "reenviar o vigente");
    await submit(container);
    assert.deepEqual(posts().map((call) => call.url), ["/auction-events/evt-draft/lot-dispatches/envio-1/resend"]);
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("CONFIRMED"), dispatch("SUPERSEDED", {
      id: "envio-anterior", downloadedAt: "2026-02-19T13:08:00.000Z",
    })] });
  });
});

test("[L8B] prévia identifica placa, modelo e lote pelo pacote montado", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    await press(button(container, "Reenviar ao leiloeiro"), "Reenviar");
    assert.match(text(dialog(container)!), /ABC1D23.*Modelo exemplo.*Lote 002/);
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("CONFIRMED", {
      lotsWithoutPhotos: ["002"],
      vehiclesWithoutPhotos: [{ lotNumber: "002", plate: "ABC1D23", model: "Modelo exemplo" }],
    })] });
  });
});

test("[L8B] prévia mostra os lotes sem foto do pacote e distingue pacote antigo sem registro", async () => {
  for (const [photos, expected] of [
    [["002", "008"], /Veículos sem foto.*Lote 002.*Lote 008/],
    [[], /Todos os veículos deste pacote têm foto/],
    [undefined, /Este pacote não tem registro de veículos sem foto/],
  ] as const) {
    await withPage(SEND, async (container) => {
      await open(container);
      await press(button(container, "Enviar ao leiloeiro"), "Enviar");
      assert.match(text(dialog(container)!), expected);
    }, () => { listDispatches = () => json(200, { items: [dispatch("READY", { lotsWithoutPhotos: photos })] }); });
  }
});

test("T-3-HISTORICO · a linha abre datas e tentativas do envio para quem pode ler", async () => {
  await withPage(READ, async (container) => {
    await open(container);
    const section = panel(container);
    const row = elements(section, (el) => el.getAttribute("data-row-key") === "envio-1")[0];
    assert.equal(row.getAttribute("aria-expanded"), "true", "o lote vigente já abre com o histórico");
    const { formatDateTimeBr } = await import("../src/modules/patios/auction/pages/views/leiloes.shared");
    assert.ok(text(section).includes(`Último download${formatDateTimeBr("2026-02-20T13:08:00.000Z")}`));
    assert.ok(text(section).includes(`Recebimento confirmado${formatDateTimeBr("2026-02-20T13:10:00.000Z")}`));
    assert.match(text(section), /Tentativa 1 · E-mail enviado/);
    assert.deepEqual(labels(container), []);
    await press(row);
    assert.equal(row.getAttribute("aria-expanded"), "false");
    // A situação "Recebimento confirmado" fica na linha; o que se recolhe é o histórico, com datas e tentativas.
    assert.doesNotMatch(text(section), /Último download|Tentativa 1/);
    assert.ok(!text(section).includes(`Recebimento confirmado${formatDateTimeBr("2026-02-20T13:10:00.000Z")}`));
    // "Recebimento confirmado" é também a situação da linha: o que some é o detalhe com os marcos e as tentativas.
    assert.doesNotMatch(text(section), /Último download|Montagem solicitada|Tentativa 1/);
    assert.equal(elements(section, (el) => (el.getAttribute("aria-label") ?? "").startsWith("Linha do tempo")).length, 0);
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("CONFIRMED", {
      downloadedAt: "2026-02-20T13:08:00.000Z",
      confirmedAt: "2026-02-20T13:10:00.000Z",
      attempts: [{ attemptNo: 1, status: "SENT", completedAt: "2026-02-20T13:05:00.000Z" }],
    })] });
  });
});

test("T-3-LISTAS · o envio e os veículos usam linhas densas que abrem propriedades", async () => {
  await withPage(READ, async (container) => {
    await open(container);
    const dispatchTable = elements(panel(container), (el) => el.localName === "table")[0];
    const vehicleSection = elements(container, (el) => el.getAttribute("aria-label") === "Veículos do leilão")[0];
    assert.equal(dispatchTable?.getAttribute("class"), "pat-ab-table");
    assert.ok(vehicleSection, "a lista de veículos tem nome acessível");
    const vehicleTable = elements(vehicleSection, (el) => el.localName === "table")[0];
    assert.equal(vehicleTable?.getAttribute("class"), "pat-ab-table");
    const headers = (table: MiniDomElement) => elements(table, (el) => el.localName === "th").map((el) => text(el));
    assert.deepEqual(headers(dispatchTable), ["Leiloeiro", "Veículos", "Situação", "Última mudança", ""]);
    assert.deepEqual(headers(vehicleTable), ["Placa", "Veículo", "Classe", "Situação", ""]);
    assert.doesNotMatch(text(vehicleSection), /10\/01\/2026/);
    const vehicle = elements(vehicleTable, (el) => el.getAttribute("data-row-key") === "lot-1")[0];
    await press(vehicle);
    assert.match(text(vehicleSection), /10\/01\/2026/);
    assert.match(text(vehicleSection), /Automóvel/);
    assert.equal(vehicle.getAttribute("aria-expanded"), "true");
    assert.equal(elements(vehicleTable, (el) => el.getAttribute("data-row-key") === "lot-2")[0].getAttribute("aria-expanded"), null);
  }, () => { listDispatches = () => json(200, { items: [dispatch("READY")] }); });
});

test("T-3-VEICULOS-ERRO · a falha da lista aparece e pode ser corrigida", async () => {
  await withPage(READ, async (container) => {
    await open(container);
    const section = elements(container, (el) => el.getAttribute("aria-label") === "Veículos do leilão")[0];
    assert.match(text(section), /Não foi possível carregar os veículos/);
    assert.doesNotMatch(text(section), /Nenhum veículo/);
    lotsResponse = (id) => json(200, eventLots(id));
    await press(elements(section, (el) => el.localName === "button" && text(el) === "Tentar de novo")[0]);
    assert.match(text(section), /Fiat Uno/);
  }, () => { lotsResponse = () => json(500, {}); });

  await withPage(READ, async (container) => {
    await open(container);
    const section = elements(container, (el) => el.getAttribute("aria-label") === "Veículos do leilão")[0];
    assert.match(text(section), /perfil não vê os veículos/);
    assert.doesNotMatch(text(section), /Nenhum veículo|Tentar de novo/);
  }, () => { lotsResponse = () => refusal(403, "permission_denied"); });
});

test("T-3-VEICULOS-CONTRATO · resposta incompleta não vira lista vazia nem parcial", async () => {
  for (const payload of [{}, { items: [null], total: 1 }, { items: [], total: -1 }, { items: [], total: 2 }, { items: [{ id: "lot-1" }], total: 1 }]) {
    await withPage(READ, async (container) => {
      await open(container);
      const section = elements(container, (el) => el.getAttribute("aria-label") === "Veículos do leilão")[0];
      assert.match(text(section), /Não foi possível carregar os veículos/);
      assert.doesNotMatch(text(section), /Nenhum veículo|Carregar mais/);
      lotsResponse = (id) => json(200, eventLots(id));
      await press(elements(section, (el) => el.localName === "button" && text(el) === "Tentar de novo")[0]);
      assert.match(text(section), /Fiat Uno/);
    }, () => { lotsResponse = () => json(200, payload); });
  }
});

test("T-3-VEICULOS-PAGINA-VAZIA · total positivo exige ao menos uma linha", async () => {
  const { adaptAuctionLotList } = await import("../src/modules/patios/auction/auction.adapter");
  assert.throws(() => adaptAuctionLotList({ items: [], total: 2 }), /invalid_auction_lot_list/);
});

test("T-3-VEICULOS-LINHA-INCOMPLETA · ID só não forma um veículo do lote", async () => {
  const { adaptAuctionLotList } = await import("../src/modules/patios/auction/auction.adapter");
  assert.throws(() => adaptAuctionLotList({ items: [{ id: "lot-1" }], total: 1 }), /invalid_auction_lot_row/);
  assert.throws(() => adaptAuctionLotList({ items: [{ id: "lot-1", status: "PLANNED" }], total: 1 }), /invalid_auction_lot_row/);
  assert.throws(() => adaptAuctionLotList({ items: [{ id: "lot-1", process_id: "proc-10" }], total: 1 }), /invalid_auction_lot_row/);
});

test("T-3-VEICULOS-CONTROLES · total zero e linha mascarada continuam válidos", async () => {
  const { adaptAuctionLotList } = await import("../src/modules/patios/auction/auction.adapter");
  assert.deepEqual(adaptAuctionLotList({ items: [], total: 0 }), { items: [], total: 0 });
  const masked = { id: "lot-2", process_id: "proc-99", status: "PLANNED", process_restricted: true, process: null };
  const { items, total } = adaptAuctionLotList({ items: [masked], total: 1 });
  assert.equal(total, 1);
  assert.equal(items.length, 1);
  assert.equal(items[0].processRestricted, true);
  assert.equal(items[0].plate, null);
  assert.equal(items[0].vehicleLabel, null);
});

test("T-3-VEICULOS-CONTINUAR · página sem item novo conserva a lista e permite tentar a mesma página", async () => {
  const [first, , last] = eventLots("evt-draft").items as unknown[];
  for (const pageResponse of [{ items: [], total: 2 }, { items: [], total: 0 }, { items: [first], total: 2 }]) {
    await withPage(READ, async (container) => {
      await open(container);
      const section = elements(container, (el) => el.getAttribute("aria-label") === "Veículos do leilão")[0];
      assert.match(text(section), /Fiat Uno/);
      await press(elements(section, (el) => el.localName === "button" && text(el) === "Carregar mais")[0], "Carregar mais");
      assert.match(text(section), /Não foi possível carregar mais veículos/);
      assert.match(text(section), /1 de 2 na lista/);
      assert.match(text(section), /Fiat Uno/);

      lotsResponse = (_id, page) => json(200, { items: page === "2" ? [last] : [first], total: 2 });
      await press(elements(section, (el) => el.localName === "button" && text(el) === "Tentar de novo")[0], "Tentar de novo");
      assert.deepEqual(calls.filter(({ url }) => url.includes("/lots?")).map(({ url }) => new URLSearchParams(url.split("?")[1]).get("page")), ["1", "2", "2"]);
      assert.match(text(section), /Fiat Uno/);
      assert.match(text(section), /Chevrolet Onix/);
      assert.doesNotMatch(text(section), /Não foi possível carregar mais veículos|Tentar de novo|Carregar mais/);
    }, () => {
      lotsResponse = (_id, page) => json(200, page === "2" ? pageResponse : { items: [first], total: 2 });
    });
  }
});

test("[EL-01] sem permissão de enviar lotes o histórico aparece e nenhuma ação existe", async () => {
  for (const status of ["READY", "SENT", "FAILED"]) {
    await withPage(READ, async (container) => {
      await open(container);
      await openDispatch(container);
      assert.match(text(panel(container)), /Leiloeiro Exemplo/);
      assert.deepEqual(labels(container), [], `${status}: nenhum botão sem auction:send_lot`);
    }, () => { listDispatches = () => json(200, { items: [dispatch(status)] }); });
  }
  await withPage(READ, async (container) => {
    await open(container);
    assert.deepEqual(labels(container), [], "vazio: nenhum botão sem auction:send_lot");
    assert.doesNotMatch(text(panel(container)), /Monte o lote/, "não convida a fazer o que não pode");
  });
});

test("[EL-02] montar o lote manda só o leiloeiro escolhido, relê a lista e não promete envio", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    assert.match(text(panel(container)), /Nada foi enviado ao leiloeiro/);
    await press(button(container, "Montar lote"), "Montar lote");
    const janela = dialog(container)!;
    const options = elements(janela, (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options, ["Escolha o leiloeiro", "Leiloeiro Exemplo · matrícula 123", "Leiloeiro Sem Contato (sem e-mail)"], "inativo fora; sem e-mail marcado");
    assert.match(text(janela), /contato@leiloeiro\.example/);
    assert.match(text(janela), /Veículos no lote2/, "o retirado não conta");
    assert.match(text(janela), /Nada é enviado ainda/);
    action = () => {
      listDispatches = () => json(200, { items: [dispatch("PREPARING")] });
      return json(201, { id: "envio-1" });
    };
    await submit(container);
    assert.deepEqual(posts(), [{ method: "POST", url: "/auction-events/evt-draft/lot-dispatches", body: { auctioneer_id: "leil-1" } }]);
    assert.equal(dialog(container), undefined, "a janela fecha");
    assert.deepEqual(situations(container), ["PREPARING"]);
    assert.match(text(panel(container)), /Montando o pacote/);
    assert.deepEqual(labels(container), [], "nada a fazer enquanto o servidor monta");
  });
});

test("[EL-03] pedido de envio aceito não vira Enviado; só a situação do servidor vira", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    assert.match(text(container), /Lote ainda não enviado ao leiloeiro/);
    await openDispatch(container);
    await press(button(container, "Enviar ao leiloeiro"), "Enviar");
    assert.equal(posts().length, 0, "abrir a janela não envia");
    assert.match(text(dialog(container)!), /contato@leiloeiro\.example/);
    // O 202 volta, mas a lista ainda diz READY: a tela segue o que o servidor diz.
    await submit(container);
    assert.deepEqual(posts().map((call) => call.url), ["/auction-events/evt-draft/lot-dispatches/envio-1/send"]);
    assert.deepEqual(situations(container), ["READY"]);
    assert.doesNotMatch(text(panel(container)), /Enviado/);
    listDispatches = () => json(200, { items: [dispatch("SENDING")] });
    await open(container);
    await open(container);
    assert.deepEqual(situations(container), ["SENDING"]);
    assert.match(text(panel(container)), /Envio em andamento/);
    listDispatches = () => json(200, { items: [dispatch("SENT")] });
    await open(container);
    await open(container);
    assert.match(text(elements(panel(container), (el) => el.hasAttribute("data-envio-situacao"))[0]!), /Enviado/);
    assert.doesNotMatch(text(container), /Lote ainda não enviado ao leiloeiro/, "o aviso não contradiz o envio feito");
  }, () => { listDispatches = () => json(200, { items: [dispatch("READY")] }); });
});

test("[EL-04] reenvio de lote desatualizado: explica, relê e não promete o que o servidor recusa", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    await openDispatch(container);
    await press(button(container, "Reenviar ao leiloeiro"), "Reenviar");
    assert.match(text(dialog(container)!), /links do envio anterior deixam de valer/);
    const before = reads();
    await submit(container);
    assert.deepEqual(posts().map((call) => call.url), ["/auction-events/evt-draft/lot-dispatches/envio-1/resend"]);
    assert.equal(reads(), before + 1, "a lista é relida depois da recusa");
    assert.equal(dialog(container), undefined);
    const aviso = text(elements(panel(container), (el) => el.getAttribute("role") === "alert")[0]!);
    assert.match(aviso, /um veículo saiu dele/);
    assert.match(aviso, /avise-o do veículo que saiu/);
    assert.doesNotMatch(aviso, /Monte outro lote/, "com o envio ativo o servidor recusa outro lote");
    assert.doesNotMatch(serialize(container), /texto interno|lot_dispatch|package/, "sem termo do servidor");
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("SENT")] });
    action = () => refusal(409, "lot_dispatch_package_outdated");
  });
  await withPage(SEND, async (container) => {
    await open(container);
    await openDispatch(container);
    await press(button(container, "Reenviar ao leiloeiro"), "Reenviar");
    await submit(container);
    assert.match(text(panel(container)), /Monte outro lote com os veículos que restaram/);
    assert.ok(button(container, "Montar outro lote"), "depois da falha o servidor aceita outro lote");
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("FAILED")] });
    action = () => refusal(409, "lot_dispatch_package_outdated");
  });
});

test("T-2812-EXP · mostra Prazo vencido, permite reenviar e mantém o lote ativo", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    assert.match(text(panel(container)), /Prazo vencido/);
    await openDispatch(container);
    assert.deepEqual(labels(container), ["Reenviar ao leiloeiro"]);
    await press(button(container, "Reenviar ao leiloeiro"), "Reenviar");
    await submit(container);
    assert.deepEqual(posts().map((call) => call.url), ["/auction-events/evt-draft/lot-dispatches/envio-1/resend"]);
  }, () => { listDispatches = () => json(200, { items: [dispatch("EXPIRED")] }); });
});

test("[EL-05] cada situação oferece só o que o servidor aceita", async () => {
  const cases: readonly (readonly [string, readonly Record<string, unknown>[], readonly string[]])[] = [
    ["montando", [dispatch("PREPARING")], []],
    ["pronto", [dispatch("READY")], ["Enviar ao leiloeiro"]],
    ["enviando", [dispatch("SENDING")], []],
    ["enviado", [dispatch("SENT")], ["Reenviar ao leiloeiro"]],
    ["confirmado", [dispatch("CONFIRMED")], ["Reenviar ao leiloeiro"]],
    ["falha no e-mail", [dispatch("FAILED")], ["Reenviar ao leiloeiro", "Montar outro lote"]],
    ["falha ao montar", [dispatch("FAILED", { prepareError: "lot_prepare_read_failed" })], ["Montar outro lote"]],
    ["falha mais nova que o ativo", [dispatch("FAILED", { id: "envio-2" }), dispatch("READY")], ["Enviar ao leiloeiro"]],
    ["situação nova", [dispatch("ARCHIVED")], []],
  ];
  for (const [name, items, expected] of cases) {
    await withPage(SEND, async (container) => {
      await open(container);
      await openDispatch(container);
      assert.deepEqual(labels(container), expected, name);
      assert.doesNotMatch(text(panel(container)), /ARCHIVED|lot_prepare/, `${name}: sem termo do servidor`);
    }, () => { listDispatches = () => json(200, { items }); });
  }
  await withPage(SEND, async (container) => {
    await open(container, "evt-sem");
    assert.deepEqual(labels(container), [], "sem veículo não há lote a montar");
    assert.match(text(panel(container)), /Inclua veículos no leilão/);
  });
});

test("[EL-06] carregando, erro com nova tentativa e sem acesso; falha nunca vira lista vazia", async () => {
  let release: (value: Response) => void = () => undefined;
  await withPage(SEND, async (container) => {
    await open(container);
    assert.equal(panel(container).getAttribute("data-envio-leiloeiro"), "loading");
    assert.deepEqual(labels(container), []);
    release(json(500, {}));
    await settle();
    assert.match(text(panel(container)), /Não foi possível carregar os envios/);
    assert.doesNotMatch(text(panel(container)), /Nada foi enviado/);
    listDispatches = () => json(200, { items: [dispatch("READY")] });
    await press(button(container, "Tentar de novo"), "Tentar de novo");
    assert.deepEqual(situations(container), ["READY"]);
  }, () => { listDispatches = () => new Promise<Response>((resolve) => { release = resolve; }); });

  await withPage(SEND, async (container) => {
    await open(container);
    assert.match(text(panel(container)), /não vê os envios/);
    assert.deepEqual(labels(container), []);
  }, () => { listDispatches = () => refusal(403, "permission_denied"); });

  await withPage(SEND, async (container) => {
    await open(container);
    assert.equal(panel(container).getAttribute("data-envio-leiloeiro"), "error", "resposta sem a lista é erro");
  }, () => { listDispatches = () => json(200, {}); });

  await withPage(SEND, async (container) => {
    await open(container);
    await press(button(container, "Montar lote"), "Montar lote");
    assert.match(text(dialog(container)!), /Não foi possível carregar os leiloeiros/);
    await submit(container);
    assert.equal(posts().length, 0, "sem leiloeiro nada é pedido");
  }, () => { auctioneers = () => json(500, {}); });
});

test("[EL-07] a resposta atrasada de um leilão não aparece em outro", async () => {
  let release: (value: Response) => void = () => undefined;
  await withPage(SEND, async (container) => {
    await open(container, "evt-draft");
    await open(container, "evt-pub");
    release(json(200, { items: [dispatch("SENT")] }));
    await settle();
    assert.deepEqual(situations(container), [], "o envio é do outro leilão");
    assert.match(text(panel(container)), /Nada foi enviado ao leiloeiro/);
  }, () => {
    listDispatches = (id) => (id === "evt-draft" ? new Promise<Response>((resolve) => { release = resolve; }) : json(200, { items: [] }));
  });
});

test("[EL-08] envio desligado no servidor e queda de rede são explicados, sem Enviado", async () => {
  const cases: readonly (readonly [() => Response, RegExp])[] = [
    [() => refusal(503, "lot_mail_provider_unavailable"), /ainda não está ligado no sistema\. Nada foi enviado/],
    [() => { throw new TypeError("fetch failed"); }, /Não foi possível confirmar se o pedido foi concluído/],
    [() => refusal(500, "internal_error"), /Não foi possível confirmar se o pedido foi concluído/],
  ];
  for (const [answer, message] of cases) {
    await withPage(SEND, async (container) => {
      await open(container);
      await openDispatch(container);
      await press(button(container, "Enviar ao leiloeiro"), "Enviar");
      await submit(container);
      assert.match(text(panel(container)), message);
      assert.deepEqual(situations(container), ["READY"]);
      assert.equal(posts().length, 1, "a tela não repete o envio sozinha");
    }, () => {
      listDispatches = () => json(200, { items: [dispatch("READY")] });
      action = answer;
    });
  }
});

test("[EL-09] leiloeiro recusado se corrige na própria janela", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    await press(button(container, "Montar lote"), "Montar lote");
    await submit(container);
    assert.match(text(dialog(container)!), /está sem e-mail no cadastro/);
  }, () => { action = () => refusal(422, "auctioneer_email_missing"); });
});

test("[EL-06b] desatualizado (stale) mantém histórico, mostra banner e recupera ao tentar novamente", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    assert.deepEqual(situations(container), ["READY"]);
    assert.equal(elements(panel(container), (el) => el.getAttribute("data-state") === "stale").length, 0);

    listDispatches = () => json(503, {});
    await act(async () => {
      for (const entry of dom.intervals) entry.fn?.();
    });
    await settle();

    assert.equal(elements(panel(container), (el) => el.getAttribute("data-state") === "stale").length, 1, "banner stale no quadro Envio ao leiloeiro");
    assert.match(text(panel(container)), /Dados desatualizados/);
    assert.deepEqual(situations(container), ["READY"], "histórico visível preservado enquanto desatualizado");

    listDispatches = () => json(200, { items: [dispatch("SENT")] });
    await press(button(container, "Tentar novamente"), "Tentar novamente");
    assert.equal(elements(panel(container), (el) => el.getAttribute("data-state") === "stale").length, 0);
    assert.deepEqual(situations(container), ["SENT"]);
  }, () => { listDispatches = () => json(200, { items: [dispatch("READY")] }); });
});

const PORTAL = [...READ, "authority_credentials:manage"];
const PORTAL_ACTION = "Acesso do leiloeiro ao portal";
// Fica na linha de ações do leilão, junto de Incluir, Corrigir e Cancelar.
const pageButtons = (container: MiniDomNode) => elements(container, (el) => el.localName === "button");
const portalButton = (container: MiniDomNode) => pageButtons(container).find((el) => text(el).trim() === PORTAL_ACTION);
const portalState = (extra: Record<string, unknown> = {}) => ({ data: {
  enabled: true, entryUrl: "https://portal.example/portal/v1/auctioneer/acesso", key: null, accesses: [], ...extra,
} });
const portalKey = { id: "chave-1", createdAt: "2026-02-01T13:00:00.000Z", expiresAt: "2026-05-02T13:00:00.000Z", status: "ACTIVE" };
const inDialog = (container: MiniDomNode, label: string) => elements(dialog(container)!, (el) => el.localName === "button" && text(el).trim() === label)[0];
async function change(container: MiniDomNode, id: string, value: string) {
  const field = elements(dialog(container)!, (el) => el.getAttribute("id") === id)[0];
  assert.ok(field, `campo ${id} ausente`);
  await act(async () => (propsOf(field).onChange as (ev: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}

test("PORTAL-1 a ação do portal exige a gestão de credenciais e o papel de administrador", async () => {
  for (const [permissions, roles, visible] of [
    [PORTAL, ["tenant_admin"], true], [PORTAL, ["manager"], false], [READ, ["tenant_admin"], false],
  ] as const) {
    await withPage(permissions, async (container) => {
      await open(container);
      assert.equal(pageButtons(container).some((el) => text(el).trim() === PORTAL_ACTION), visible);
    }, () => { backendRoles = [...roles]; });
  }
});

test("PORTAL-0 retorno, acesso, corrigir e cancelar ficam na mesma linha de ações", async () => {
  await withPage([...PORTAL, "auction:manage"], async (container) => {
    await open(container);
    const row = elements(container, (el) => el.getAttribute("class") === "pat-ab-detail-actions" && text(el).includes(PORTAL_ACTION));
    assert.equal(row.length, 1);
    for (const label of ["Retorno do leilão", PORTAL_ACTION, "Corrigir dados", "Cancelar leilão"]) assert.ok(text(row[0]!).includes(label), label);
  }, () => { backendRoles = ["tenant_admin"]; listDispatches = () => json(200, { items: [{ ...dispatch("SENT"), attempts: [{ attemptNo: 1, status: "SENT", completedAt: "2026-02-01T13:00:00.000Z" }] }] }); });
});

test("PORTAL-2 cria a chave, mostra uma vez, troca de leiloeiro sem levar a chave e lista só os ativos", async () => {
  let key: unknown = null;
  await withPage(PORTAL, async (container) => {
    await open(container);
    await press(portalButton(container), PORTAL_ACTION);
    const options = elements(dialog(container)!, (el) => el.localName === "option").map((el) => text(el));
    assert.ok(options.includes("Leiloeiro Exemplo"));
    assert.equal(options.includes("Leiloeiro Desligado"), false);
    assert.match(text(dialog(container)!), /Nenhuma chave vigente.*Nenhum acesso registrado/);
    assert.match(text(dialog(container)!), /https:\/\/portal\.example/);
    await change(container, "portal-validade", "90");
    await press(inDialog(container, "Criar chave"), "Criar chave");
    assert.deepEqual(posts().map(({ url, body }) => [url, body]), [["/letter-cadastros/auctioneers/leil-1/portal-access", { valid_days: 90 }]]);
    assert.match(text(dialog(container)!), /Ela aparece só desta vez.*chave-1\.segredo/);
    assert.ok(inDialog(container, "Trocar a chave"));
    await change(container, "portal-leiloeiro", "leil-2");
    assert.doesNotMatch(text(dialog(container)!), /chave-1\.segredo/);
  }, () => {
    backendRoles = ["tenant_admin"];
    portal = (call) => {
      if (call.method === "GET") return json(200, portalState({ key }));
      key = portalKey;
      return json(201, { data: { ...portalKey, accessKey: "chave-1.segredo" } });
    };
  });
});

test("PORTAL-3 cancela com motivo, mostra os acessos e a tentativa recusada", async () => {
  let key: unknown = portalKey;
  await withPage(PORTAL, async (container) => {
    await open(container);
    await press(portalButton(container), PORTAL_ACTION);
    assert.match(text(dialog(container)!), /Vale até/);
    assert.match(text(dialog(container)!), /Baixou um pacote em.*Tentativa recusada em/);
    assert.equal(propsOf(inDialog(container, "Cancelar a chave")).disabled, true);
    await change(container, "portal-motivo", " Fim do contrato ");
    await submit(container);
    assert.deepEqual(posts().map(({ url, body }) => [url, body]), [["/letter-cadastros/auctioneers/leil-1/portal-access/revoke", { reason: "Fim do contrato" }]]);
    assert.match(text(dialog(container)!), /Nenhuma chave vigente/);
  }, () => {
    backendRoles = ["tenant_admin"];
    portal = (call) => {
      if (call.method === "POST") { key = null; return json(200, { data: { id: "chave-1", status: "REVOKED" } }); }
      return json(200, portalState({ key, accesses: [
        { action: "DOWNLOAD", outcome: "ALLOWED", occurredAt: "2026-02-03T13:00:00.000Z" },
        { action: "ENTER", outcome: "DENIED", occurredAt: "2026-02-02T13:00:00.000Z" },
      ] }));
    };
  });
});

test("PORTAL-4 desligado não oferece chave nova; falha e falta de acesso não viram lista vazia", async () => {
  await withPage(PORTAL, async (container) => {
    await open(container);
    await press(portalButton(container), PORTAL_ACTION);
    assert.match(text(dialog(container)!), /O portal está desligado/);
    assert.equal(inDialog(container, "Criar chave"), undefined);
  }, () => { backendRoles = ["tenant_admin"]; portal = () => json(200, portalState({ enabled: false })); });
  await withPage(PORTAL, async (container) => {
    await open(container);
    await press(portalButton(container), PORTAL_ACTION);
    assert.doesNotMatch(text(dialog(container)!), /Nenhuma chave|Nenhum acesso/);
    portal = () => refusal(403, "org_wide_required");
    await press(inDialog(container, "Tentar de novo"), "Tentar de novo");
    assert.match(text(dialog(container)!), /O seu perfil não cuida do acesso ao portal/);
  }, () => { backendRoles = ["tenant_admin"]; portal = () => json(500, {}); });
});

test("L8c: recusa do pacote antigo permite montar outro com os veiculos restantes", async () => {
  await withPage(SEND, async (container) => {
    await open(container);
    await openDispatch(container);
    await press(button(container, "Reenviar ao leiloeiro"), "Reenviar");
    await submit(container);
    const rebuild = button(container, "Refazer pacote com os restantes");
    assert.ok(rebuild, "a recusa real deve oferecer a montagem do pacote atualizado");
    await press(rebuild, "Refazer pacote com os restantes");
    assert.ok(dialog(container));
    assert.match(text(dialog(container)!), /Veículos no lote2/);
    action = () => {
      listDispatches = () => json(200, { items: [dispatch("PREPARING", { id: "envio-novo" }), dispatch("SUPERSEDED")] });
      return json(201, { id: "envio-novo" });
    };
    await submit(container);
    assert.deepEqual(posts().map(({ url, body }) => ({ url, body })), [
      { url: "/auction-events/evt-draft/lot-dispatches/envio-1/resend", body: {} },
      { url: "/auction-events/evt-draft/lot-dispatches", body: { auctioneer_id: "leil-1" } },
    ]);
    assert.ok(situations(container).includes("PREPARING"));
    assert.ok(situations(container).includes("SUPERSEDED"));
    assert.equal(button(container, "Refazer pacote com os restantes"), undefined);
  }, () => {
    listDispatches = () => json(200, { items: [dispatch("SENT")] });
    action = () => refusal(409, "lot_dispatch_package_outdated");
  });
  await withPage(READ, async (container) => {
    await open(container);
    assert.equal(button(container, "Refazer pacote com os restantes"), undefined);
  }, () => { listDispatches = () => json(200, { items: [dispatch("SENT")] }); });
});

test("L8c aviso atrasado tem destaque e reenvio manual exige motivo e confirmacao", async () => {
 await withPage(SEND,async container=>{
  await open(container);
  assert.match(text(panel(container)),/24 horas/);
  await press(elements(panel(container),el=>el.getAttribute("data-row-key")==="aviso-1")[0]);
  await press(button(container,"Solicitar reenvio do aviso"));
  const reason=elements(dialog(container)!,el=>el.localName==="input" && propsOf(el).type!=="checkbox")[0]!;
  const ack=elements(dialog(container)!,el=>el.localName==="input" && propsOf(el).type==="checkbox")[0]!;
  await act(async()=>{(propsOf(reason).onChange as Function)({target:{value:"Conferido com o destinatario"}});});
  await submit(container);assert.equal(posts().length,0);
  await act(async()=>{(propsOf(ack).onChange as Function)({target:{checked:true}});});
  await submit(container);
  const request=posts().at(-1)!;assert.equal(request.url,"/auction-events/evt-draft/lot-notices/aviso-1/retry");
  assert.equal((request.body as Record<string,unknown>).reason,"Conferido com o destinatario");
  assert.equal((request.body as Record<string,unknown>).repeat_acknowledged,true);
  assert.match(String((request.body as Record<string,unknown>).client_action_id),/^[0-9a-f-]{36}$/);
  assert.match(text(panel(container)),/Reenvio solicitado/);
 },()=>{
  listDispatches=()=>json(200,{items:[dispatch("SENT",{attempts:[{attemptNo:1,status:"SENT",createdAt:"2026-02-20T13:00:00Z"}]})]});
  lotNotices=()=>json(200,{items:[{id:"aviso-1",title:"Veiculo retirado",message:"Retire o veiculo do leilao.",status:"FAILED",requestedAt:"2026-02-20T13:00:00Z",attemptedAt:null,overdue:true,canRetry:true}],total:1,page:1,limit:25});
  action=()=>json(201,{id:"aviso-2"});
 });
});
