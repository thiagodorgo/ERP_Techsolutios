import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, MiniDomElement, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";
import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail } from "./helpers/leiloes-aparencias.fixture";

// B-LEG-M06-02 (P3, tela; T-P06) — a janela "Incluir veículos", com a página REAL e a rede como único dublê:
//   IV-01 a ação só aparece para quem pode gerir, em leilão em preparação;
//   IV-02 três cartões filtram; motivos, aviso Renajud, já no leilão sem seleção, saldo só quando o servidor manda;
//   IV-03 manda só os escolhidos e separa incluídos de já presentes;
//   IV-04 recusa: nada entra, relê e diz o motivo do veículo;
//   IV-05 carregando, erro com nova tentativa, sem acesso e vazio;
//   IV-06 até 500 por vez.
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
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const vehicle = (id: string, plate: string, extra: Record<string, unknown> = {}) => ({
  process_id: id, vehicle_label: `Modelo ${plate}`, plate, brand_model: `Modelo ${plate}`, entered_at: "2025-09-01T12:00:00.000Z",
  days_in_yard: 177, restriction_alerts: [], eligible: true, reasons: [], ...extra,
});
const APTOS = [
  vehicle("p-1", "AAA1A11", { balance: "1234.50", balance_as_of: "2026-03-20" }),
  vehicle("p-2", "BBB2B22", { restriction_alerts: [{ type: "RENAJUD", label: "Renajud" }] }),
  vehicle("p-ja", "CCC3C33"),
];
const PENDENTES = [
  vehicle("p-4", "DDD4D44", { eligible: false, reasons: ["theft_restriction"] }),
  vehicle("p-5", "EEE5E55", { eligible: false, reasons: ["deadline_not_reached"] }),
  vehicle("p-6", "FFF6F66", { eligible: false, reasons: ["motivo_que_nao_existe"] }),
];

type Call = { readonly method: string; readonly url: string; readonly body: unknown };
let calls: Call[] = [];
let aptos: unknown[] = [];
let pendentes: unknown[] = [];
let eligibleStatus: number | "never" = 200;
let post: () => Response = () => json(201, { items: [], created_count: 0, skipped_count: 0 });

let preview: (body: unknown) => Response | Promise<Response>;
let lots: unknown[];

function installFetch() {
  preview = () => json(200, { count: 1, balance: null });
  lots = [{ id: "lote-1", process_id: "p-ja", status: "PLANNED" }];
  calls = [];
  aptos = APTOS;
  pendentes = PENDENTES;
  eligibleStatus = 200;
  post = () => json(201, { items: [], created_count: 1, skipped_count: 1 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const id = /^\/auction-events\/([^/?]+)/.exec(url)?.[1];
    if (id && /\/eligible\?/.test(url)) {
      if (eligibleStatus === "never") return new Promise<Response>(() => undefined);
      if (eligibleStatus !== 200) return json(eligibleStatus, { error: { code: "X", reason: "x" } });
      const all = url.includes("situation=pending") ? pendentes : aptos;
      const offset = Number(/offset=(\d+)/.exec(url)?.[1] ?? 0);
      return json(200, { items: all.slice(offset, offset + 200), total: all.length, offset, limit: 200 });
    }
    if (id && /\/lot-dispatches/.test(url)) return json(200, { items: [] });
    if (id && url.endsWith("/lots/preview")) return preview(call.body);
    if (id && /\/lots(\?|$)/.test(url)) return call.method === "POST" ? post() : json(200, { items: lots, total: lots.length });
    if (url === "/letter-cadastros/auctioneers") return json(200, { data: [] });
    if (url === "/auction-events/summary") return json(200, AUCTION_SUMMARY);
    if (id) return json(200, eventDetail(id));
    if (/^\/auction-events(\?|$)/.test(url)) return json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length });
    if (/^\/impound-processes\/auction-funnel/.test(url)) return json(200, AUCTION_FUNNEL);
    return json(200, AUCTION_FUNNEL_PROCESSES);
  }) as typeof fetch;
}

async function withPage(permissions: readonly string[], run: (container: MiniDomNode) => Promise<void>, prepare?: () => void) {
  installFetch();
  prepare?.();
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-incluir", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }),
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
  try {
    await run(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const MANAGE = ["impound:read", "auction:manage"];
const event = (el: MiniDomElement) => ({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
async function press(el: MiniDomElement | undefined, label = "") {
  assert.ok(el, `elemento a acionar não encontrado: ${label}`);
  await act(async () => (propsOf(el).onClick as (ev: unknown) => void)(event(el)));
  await settle();
}
const openRow = (container: MiniDomNode, id: string) => press(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0], id);
const buttons = (node: MiniDomNode, label: string | RegExp) =>
  elements(node, (el) => el.localName === "button" && (typeof label === "string" ? text(el).trim() === label : label.test(text(el))));
const dialog = (container: MiniDomNode) => {
  const found = elements(container, (el) => el.getAttribute("role") === "dialog")[0];
  assert.ok(found, "janela ausente");
  return found;
};
const rowKeys = (container: MiniDomNode) => elements(dialog(container), (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key"));
const boxes = (container: MiniDomNode) => elements(dialog(container), (el) => el.localName === "input" && propsOf(el).type === "checkbox");
const box = (container: MiniDomNode, plate: string) => boxes(container).find((el) => el.getAttribute("aria-label") === `Escolher ${plate}`);
async function check(el: MiniDomElement | undefined) {
  assert.ok(el, "caixa não encontrada");
  await act(async () => (propsOf(el).onChange as (ev: unknown) => void)(event(el)));
  await settle();
}
async function openWindow(container: MiniDomNode) {
  await openRow(container, "evt-draft");
  await press(buttons(container, "Incluir veículos")[0], "Incluir veículos");
}
async function chooseClassification(container: MiniDomNode, value = "CONSERVED") {
  const field = elements(dialog(container), (el) => el.localName === "select" && el.getAttribute("aria-label") === "Classificação dos lotes")[0];
  assert.ok(field, "classificação dos lotes ausente");
  await act(async () => (propsOf(field).onChange as (ev: unknown) => void)({ target: { value } }));
  await settle();
}

const posts = () => calls.filter((call) => call.method === "POST" && call.url.endsWith("/lots"));

test("[IV-01] incluir veículos só aparece para quem gere o leilão, e só em leilão em preparação", async () => {
  await withPage(["impound:read"], async (container) => {
    await openRow(container, "evt-draft");
    assert.equal(buttons(container, "Incluir veículos").length, 0);
  });
  await withPage(MANAGE, async (container) => {
    await openRow(container, "evt-pub");
    assert.equal(buttons(container, "Incluir veículos").length, 0, "leilão com edital não recebe lote em massa");
    await openRow(container, "evt-draft");
    assert.equal(buttons(container, "Incluir veículos").length, 1);
  });
});

test("[IV-02] cartões filtram, cada linha diz o motivo, e quem já está no leilão não se escolhe", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.deepEqual(rowKeys(container), ["p-1", "p-2", "p-ja"]);
    const all = text(dialog(container));
    assert.match(all, /Até 500 veículos por vez/);
    assert.match(all, /Aviso Renajud/);
    assert.match(all, /Já está neste leilão/);
    assert.match(all, /Saldo na data/);
    assert.match(all, /1\.234,50/);
    assert.equal(boxes(container).length, 2, "p-ja sem caixa");
    await press(buttons(dialog(container), /Faltando algo/)[0], "faltando");
    assert.deepEqual(rowKeys(container), ["p-4", "p-6"]);
    assert.match(text(dialog(container)), /Registro de furto ou roubo/);
    assert.match(text(dialog(container)), /Há outra pendência: abra o dossiê/);
    assert.doesNotMatch(text(dialog(container)), /motivo_que_nao_existe|theft_restriction/);
    assert.equal(boxes(container).length, 0);
    await press(buttons(dialog(container), /Fora do prazo/)[0], "prazo");
    assert.deepEqual(rowKeys(container), ["p-5"]);
    assert.match(text(dialog(container)), /O prazo ainda não venceu/);
    await openRow(dialog(container), "p-5");
    assert.equal(elements(dialog(container), (el) => el.localName === "a" && el.getAttribute("href") === "/patios/processos/p-5").length, 1);
  });
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.doesNotMatch(text(dialog(container)), /Saldo na data/, "sem saldo do servidor não há coluna");
  }, () => { aptos = [vehicle("p-9", "GGG7G77", { balance_restricted: true })]; });
});

test("[IV-03] manda só os escolhidos e separa incluídos de já presentes", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.equal(propsOf(buttons(dialog(container), "Incluir")[0]).disabled, true);
    await check(box(container, "BBB2B22"));
    const submit = () => buttons(dialog(container), "Incluir 1 veículo")[0];
    assert.equal(propsOf(submit()).disabled, true);
    await press(submit(), "incluir sem classificação");
    assert.equal(posts().length, 0);
    await chooseClassification(container, "SCRAP");
    assert.equal(propsOf(submit()).disabled, false);
    await press(submit(), "incluir");
    assert.deepEqual(posts().map((call) => call.body), [{ process_ids: ["p-2"], classification: "SCRAP" }]);
    assert.match(text(dialog(container)), /1 veículo incluído · 1 já estava no leilão/);
  });
});

test("[IV-04] recusa não inclui nada, relê e diz o motivo do veículo escolhido", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    post = () => {
      aptos = APTOS.slice(0, 1);
      pendentes = [vehicle("p-2", "BBB2B22", { eligible: false, reasons: ["release_in_progress"] })];
      return json(422, { error: { code: "AUCTION_INVALID", reason: "process_not_eligible", message: "texto interno" } });
    };
    await check(box(container, "AAA1A11"));
    await check(box(container, "BBB2B22"));
    await chooseClassification(container);
    await press(buttons(dialog(container), "Incluir 2 veículos")[0], "incluir");
    const all = text(dialog(container));
    assert.match(all, /Nada foi incluído/);
    assert.match(all, /BBB2B22: Há uma liberação em andamento/);
    assert.doesNotMatch(all, /texto interno/);
    assert.equal(buttons(dialog(container), "Incluir 1 veículo").length, 1, "quem não pode mais sai da escolha");
  });
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    post = () => json(409, { error: { code: "AUCTION_CONFLICT", reason: "process_already_lotted" } });
    await check(box(container, "AAA1A11"));
    await chooseClassification(container);
    await press(buttons(dialog(container), "Incluir 1 veículo")[0], "incluir");
    assert.match(text(dialog(container)), /já entrou em outro leilão/);
  });
});

test("[IV-04-items] conserva os motivos do POST quando a releitura falha", async () => {
  const id = "f03893fb-4c4e-4e06-b838-3ec028c815ee";
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    post = () => {
      eligibleStatus = 500;
      return json(422, { error: {
        code: "AUCTION_INVALID", reason: "process_not_eligible",
        items: [{ process_id: id, reasons: ["release_in_progress"] }],
      } });
    };
    await check(box(container, "BBB2B22"));
    await chooseClassification(container);
    await press(buttons(dialog(container), "Incluir 1 veículo")[0], "incluir");
    assert.match(text(dialog(container)), /BBB2B22: Há uma liberação em andamento/);
  }, () => { aptos = [vehicle(id, "BBB2B22")]; });
});

for (const [reason, itemReason, expected] of [
  ["process_already_lotted", "already_lotted", "Já está em outro leilão"],
  ["lot_already_closed_in_event", "lot_already_closed_in_event", "Retirado deste leilão"],
]) {
  test(`[J1-01] mostra o motivo por veículo da recusa 409 ${reason}`, async () => {
    const id = "f03893fb-4c4e-4e06-b838-3ec028c815ee";
    await withPage(MANAGE, async (container) => {
      await openWindow(container);
      post = () => {
        eligibleStatus = 500;
        return json(409, { error: {
          code: "AUCTION_CONFLICT", reason,
          items: [{ process_id: id, reasons: [itemReason] }],
        } });
      };
      await check(box(container, "BBB2B22"));
      await chooseClassification(container);
      await press(buttons(dialog(container), "Incluir 1 veículo")[0], "incluir");
      assert.ok(text(dialog(container)).includes(`BBB2B22: ${expected}`), text(dialog(container)));
    }, () => { aptos = [vehicle(id, "BBB2B22")]; });
  });
}

test("[IV-05] carregando, erro com nova tentativa, sem acesso e vazio", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.match(text(dialog(container)), /Conferindo os veículos/);
  }, () => { eligibleStatus = "never"; });
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.match(text(dialog(container)), /Não foi possível carregar/);
    eligibleStatus = 200;
    await press(buttons(dialog(container), "Tentar de novo")[0], "tentar");
    assert.equal(rowKeys(container).length, 3);
  }, () => { eligibleStatus = 500; });
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.match(text(dialog(container)), /Sem acesso/);
  }, () => { eligibleStatus = 403; });
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.match(text(dialog(container)), /Nenhum veículo para conferir/);
  }, () => { aptos = []; pendentes = []; });
});

test("[IV-06] escolhe no máximo 500 por vez, lendo todas as páginas", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    assert.equal(rowKeys(container).length, 501);
    await press(buttons(dialog(container), "Escolher os primeiros 500")[0], "todos");
    assert.equal(buttons(dialog(container), "Incluir 500 veículos").length, 1);
    await chooseClassification(container);
    await press(buttons(dialog(container), "Incluir 500 veículos")[0], "incluir");
    assert.equal((posts()[0].body as { process_ids: string[] }).process_ids.length, 500);
  }, () => { aptos = Array.from({ length: 501 }, (_, i) => vehicle(`m-${i}`, `MMM${1000 + i}`)); pendentes = []; });
});

test("[J1] seleção em massa pela faixa de tempo no pátio, sem busca local", async () => {
  await withPage(MANAGE, async (container) => {
    assert.equal(elements(container, (el) => el.localName === "input" && el.getAttribute("type") === "search").length, 0, "a busca fica só na barra lateral");
    await openWindow(container);
    await press(buttons(dialog(container), /Até 180 dias/)[0], "faixa até 180 dias");
    assert.deepEqual(rowKeys(container), ["p-1"]);
    assert.equal(elements(dialog(container), (el) => el.getAttribute("placeholder") === "Buscar pela placa").length, 0);
    await press(buttons(dialog(container), /Escolher todos|Escolher os primeiros/)[0], "seleção em massa");
    await chooseClassification(container);
    await press(buttons(dialog(container), /^Incluir \d+ ve.culos?$/)[0], "incluir");
    assert.deepEqual(posts().map((call) => call.body), [{ process_ids: ["p-1"], classification: "CONSERVED" }]);
  }, () => { aptos = [vehicle("p-1", "AAA1A11", { days_in_yard: 180 }), vehicle("p-2", "BBB2B22", { days_in_yard: 181 }), vehicle("p-ja", "CCC3C33", { days_in_yard: 366 })]; });
});

test("[J1-preservar] mantém escolha anterior e informa quantos estão fora do filtro", async () => {
  await withPage(MANAGE, async (container) => {
    await openWindow(container);
    await check(box(container, "BBB2B22"));
    await press(buttons(dialog(container), /Até 180 dias/)[0], "faixa até 180 dias");
    assert.match(text(dialog(container)), /1 escolhido fora do filtro atual/);
    await press(buttons(dialog(container), /Escolher todos|Escolher os primeiros/)[0], "seleção em massa");
    assert.match(text(dialog(container)), /1 escolhido fora do filtro atual/);
    await press(buttons(dialog(container), "Limpar filtro")[0], "limpar faixa");
    assert.deepEqual(rowKeys(container), ["p-1", "p-2"]);
    await chooseClassification(container);
    await press(buttons(dialog(container), "Incluir 2 veículos")[0], "incluir");
    assert.deepEqual(posts().map((call) => call.body), [{ process_ids: ["p-1", "p-2"], classification: "CONSERVED" }]);
  }, () => { aptos = [vehicle("p-1", "AAA1A11", { days_in_yard: 180 }), vehicle("p-2", "BBB2B22", { days_in_yard: 365 })]; });
});

test("[IV-09] falha da prévia informa o erro e permite consultar novamente a mesma seleção", async () => {
  await withPage(MANAGE, async (container) => {
    preview = () => json(500, { error: { code: "X" } });
    await openWindow(container);
    await check(box(container, "AAA1A11"));
    assert.match(text(dialog(container)), /Não foi possível consultar o saldo dos escolhidos/);
    preview = () => json(200, { count: 1, balance: null });
    await press(buttons(dialog(container), "Consultar saldo de novo")[0], "consultar saldo de novo");
    assert.match(text(dialog(container)), /Saldo dos escolhidos: indisponível/);
    assert.deepEqual(calls.filter((call) => call.url.endsWith("/lots/preview")).map((call) => call.body), [
      { process_ids: ["p-1"] }, { process_ids: ["p-1"] },
    ]);
  });
});

test("[IV-07] saldo da seleção atual ignora prévia atrasada", async () => {
  await withPage(MANAGE, async (container) => {
    let finishFirst: ((response: Response) => void) | undefined;
    preview = (body) => {
      const ids = (body as { process_ids: string[] }).process_ids;
      return ids.length === 1
        ? new Promise((resolve) => { finishFirst = resolve; })
        : json(200, { count: 2, balance: "2000.00" });
    };
    await openWindow(container);
    await check(box(container, "AAA1A11"));
    await check(box(container, "BBB2B22"));
    assert.match(text(dialog(container)), /Saldo dos escolhidos.*2\.000,00/);
    assert.ok(finishFirst);
    await act(() => finishFirst?.(json(200, { count: 1, balance: "9.99" })));
    await settle();
    assert.doesNotMatch(text(dialog(container)), /9,99/);
    assert.match(text(dialog(container)), /Saldo dos escolhidos.*2\.000,00/);
  });
});

test("[IV-08] detalhe mostra retirados quando o evento tem zero ativos", async () => {
  await withPage(MANAGE, async (container) => {
    await openRow(container, "evt-sem");
    await openRow(container, "retirado");
    assert.match(text(container), /Retirado do leilão em/);
  }, () => {
    lots = [{ id: "retirado", process_id: "p-retirado", plate: "ZZZ2Z22", status: "PLANNED", withdrawn_at: "2026-03-01T00:00:00Z" }];
  });
});
