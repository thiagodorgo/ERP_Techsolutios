import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// Processos: o que estava filtrado fica no endereço, volta da ficha e os números dos cartões são relidos.
process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "America/Sao_Paulo";

const dom = installMiniDom();
Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { CommandPalette } = await import("../src/components/command-palette/CommandPalette");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { SpotPickerModal } = await import("../src/modules/patios/processes/components/SpotPickerModal");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { Route, Routes, useLocation, useNavigate } = await import("react-router-dom");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const YARD = "11111111-1111-4111-8111-000000000001";
const row = {
  id: "proc-1", vehiclePlate: "ABC1D23", vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", restrictionAlerts: [], vehicleUnidentified: false,
  yardId: YARD, profileId: "prof-1", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-10-01T12:00:00.000Z", releasedAt: null,
  originAuthority: "Departamento de Trânsito", custodySeqHead: 1, createdAt: "2026-10-01T12:00:00.000Z", delivery: null,
};
const delivered = { ...row, status: "RECEPTION", delivery: { deliveredAt: "2026-10-01T12:00:00.000Z" } };
let listRow: typeof row | typeof delivered = row;
let waiting = 2;
let searchStatus = 200;
let searchRequested: (() => void) | undefined;
let savedColumns: Record<string, readonly string[]> = {};
const columnPatches: unknown[] = [];
const calls: URLSearchParams[] = [];
const spotCalls: string[] = [];
let spotOptionsStatus = 200;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
  if (url.pathname === "/me/preferences") {
    if (init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      columnPatches.push(patch);
      savedColumns = { ...savedColumns, ...patch.listColumns };
    }
    return json(200, { data: { listColumns: savedColumns } });
  }
  if (url.pathname === "/impound-processes") {
    const params = url.searchParams;
    calls.push(params);
    if (params.get("search") === "ZZZ9Z99") {
      searchRequested?.();
      return searchStatus === 200
        ? json(200, { items: [], pagination: { limit: 8, offset: 0, total: 0 } })
        : json(searchStatus, { error: { code: "INTERNAL", message: "Falha na consulta" } });
    }
    if (params.get("limit") === "1") return json(200, { items: [], pagination: { limit: 1, offset: 0, total: params.get("queue") === "awaiting_receipt" ? waiting : 9 } });
    return json(200, { items: [listRow], pagination: { limit: 25, offset: Number(params.get("offset") ?? 0), total: 120 } });
  }
  if (url.pathname === "/impound-processes/spot-options") {
    spotCalls.push(url.search);
    if (spotOptionsStatus === 403 || (spotOptionsStatus === 404 && url.search)) {
      return json(spotOptionsStatus, { error: { code: "IMPOUND", reason: "unavailable", message: "technical message" } });
    }
    return json(200, { data: { yards: [{ id: YARD, name: "Pátio Central" }], spots: url.search ? [{ id: "vaga-1", code: "A-01", vehicleClass: "CAR", covered: true }] : [] } });
  }
  if (url.pathname === "/yards") return json(200, { items: [{ id: YARD, name: "Pátio Central", active: true, createdAt: "2026-01-01T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

let where = { pathname: "", search: "" };
let go: (to: number) => void = () => undefined;
function Probe() {
  const location = useLocation();
  const navigate = useNavigate();
  where = location;
  go = (to) => navigate(to);
  return null;
}

const PERMISSIONS = ["impound:read", "impound:transition", "impound:update"];
async function mount(initial: string | { pathname: string; state: unknown }, permissions = PERMISSIONS, showPalette = false) {
  dom.storage.clear();
  calls.length = 0;
  dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const tree = h(Routes, null, h(Route, { path: "/patios/processos", element: h(ProcessosPage) }), h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }));
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [initial] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Probe), showPalette ? h(CommandPalette, { open: true, onClose() {}, destinations: [] }) : null, tree))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const byLabel = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const links = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "a" && text(el).trim() === label);
const lastList = () => calls.filter((params) => params.get("limit") !== "1").at(-1)!;
const query = () => Object.fromEntries(new URLSearchParams(where.search));
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => (propsOf(el).onClick as (ev: unknown) => void)({ button: 0, preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
}
const lines = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
const CARD = "Chegou, aguardando recebimento";
const SAVED = `?cartao=awaitingReceipt&q=ABC&patio=${YARD}&ordem=vehicle.asc&pagina=3`;

test("Processos fecha filtros avançados e os abre pelo cabeçalho", async () => {
  const { container, unmount } = await mount("/patios/processos");
  try {
    const filter = elements(container, (el) => el.localName === "button" && text(el).trim() === "Filtrar")[0];
    const advanced = elements(container, (el) => el.getAttribute("id") === "processos-filtros")[0];
    assert.ok(filter && advanced);
    assert.equal(advanced.hasAttribute("hidden"), true);
    assert.equal(filter.getAttribute("aria-expanded"), "false");
    await press(filter);
    assert.equal(advanced.hasAttribute("hidden"), false);
    assert.equal(filter.getAttribute("aria-expanded"), "true");
    await press(filter);
    assert.equal(advanced.hasAttribute("hidden"), true);
  } finally {
    await unmount();
  }
});

test("cartão e página vão para o endereço", async () => {
  const { container, unmount } = await mount("/patios/processos");
  try {
    assert.equal(where.search, "", "sem filtro, endereço limpo");
    await press(byLabel(container, CARD));
    await press(elements(container, (el) => el.localName === "button" && /Próxima/.test(`${el.getAttribute("aria-label") ?? ""}${text(el)}`))[0]);
    assert.deepEqual(query(), { cartao: "awaitingReceipt", pagina: "2" });
  } finally {
    await unmount();
  }
});

test("a busca da barra lateral consulta processos e abre o resultado com os filtros preservados", async () => {
  const { container, unmount } = await mount(`/patios/processos${SAVED}`);
  try {
    assert.equal(elements(container, (el) => el.localName === "input" && /Buscar por placa/.test(el.getAttribute("placeholder") ?? "")).length, 0);
    const [result] = await findPaletteItems("ABC1D23");
    assert.ok(result);
    assert.equal(calls.at(-1)?.get("search"), "ABC1D23");
    await act(async () => result.open());
    await settle();
    assert.equal(where.pathname, "/patios/processos/proc-1");
    await press(links(container, "Voltar aos processos")[0]);
    assert.equal(where.search, SAVED);
  } finally {
    await unmount();
  }
});

test("a busca lateral de Processos distingue erro do servidor de lista vazia", { timeout: 5000 }, async () => {
  searchStatus = 503;
  const { container, unmount } = await mount("/patios/processos", PERMISSIONS, true);
  try {
    const input = elements(container, (el) => el.getAttribute("role") === "combobox")[0]!;
    const queryPalette = async (trigger: () => void) => {
      const requested = new Promise<void>((resolve) => { searchRequested = resolve; });
      await act(async () => trigger());
      await act(async () => { await requested; });
      await settle();
      assert.equal(calls.at(-1)?.get("search"), "ZZZ9Z99");
    };

    await queryPalette(() => (propsOf(input).onChange as (ev: unknown) => void)({ target: { value: "ZZZ9Z99" } }));
    assert.match(text(container), /Não foi possível buscar os registros da tela/);
    assert.doesNotMatch(text(container), /Nenhum resultado/);

    searchStatus = 200;
    await queryPalette(() => (propsOf(input).onKeyDown as (ev: unknown) => void)({ key: "Enter", preventDefault() {} }));
    assert.match(text(container), /Nenhum resultado/);
    assert.doesNotMatch(text(container), /Não foi possível buscar os registros da tela/);
  } finally {
    await unmount();
    searchStatus = 200;
    searchRequested = undefined;
  }
});

test("o endereço salvo restaura a lista: cartão, filtro, busca, ordem e página", async () => {
  const { container, unmount } = await mount(`/patios/processos${SAVED}`);
  try {
    const params = lastList();
    assert.deepEqual([params.get("queue"), params.get("yard_id"), params.get("search"), params.get("sort_by"), params.get("sort_dir"), params.get("offset")], ["awaiting_receipt", YARD, "ABC", "vehicle_plate", "asc", "40"]);
    assert.equal(byLabel(container, CARD)!.getAttribute("aria-pressed"), "true");
    assert.equal(where.search, SAVED);
  } finally {
    await unmount();
  }
});

test("abrir a ficha e voltar, pelo link e pelo navegador, restaura o mesmo endereço", async () => {
  const { container, unmount } = await mount(`/patios/processos${SAVED}`);
  try {
    for (const back of ["link", "navegador"] as const) {
      await press(lines(container)[0]);
      await press(links(container, "Abrir ficha do processo")[0]);
      assert.equal(where.pathname, "/patios/processos/proc-1");
      if (back === "link") await press(links(container, "Voltar aos processos")[0]);
      else {
        await act(async () => go(-1));
        await settle();
      }
      assert.equal(where.pathname, "/patios/processos", back);
      assert.equal(where.search, SAVED, back);
      assert.equal(lastList().get("offset"), "40", back);
    }
  } finally {
    await unmount();
  }
});

test("os números dos cartões são lidos de novo junto com a lista", async () => {
  waiting = 2;
  const { container, unmount } = await mount("/patios/processos");
  try {
    const value = () => text(elements(byLabel(container, CARD)!, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value"))[0]!).trim();
    assert.equal(value(), "2");
    waiting = 1; // a chegada foi registrada em outro lugar
    calls.length = 0;
    await act(async () => dom.intervals.forEach((entry) => entry.fn?.()));
    await settle();
    assert.ok(lastList(), "a lista foi relida");
    assert.equal(value(), "1");
  } finally {
    await unmount();
    waiting = 2;
  }
});

test("valor inválido no endereço é ignorado e sai dele", async () => {
  const { container, unmount } = await mount("/patios/processos?fila=xyz&situacao=HACK&restricao=nao&patio=%3Cx%3E&periodo_de=ontem&ordem=seal.asc&pagina=-3&por_pagina=9999&cartao=nada&pessoa=fulano&nome=Fulano");
  try {
    const params = lastList();
    assert.deepEqual(["queue", "status", "restriction_type", "yard_id", "period_start", "person_gap", "offset"].map((key) => params.get(key)), [null, null, null, null, null, null, params.get("offset") === "0" ? "0" : null]);
    assert.equal(params.get("sort_by"), "entered_at");
    assert.equal(where.search, "");
    assert.equal(lines(container).length, 1);
  } finally {
    await unmount();
  }
});

test("P-RECEPCAO-BOTAO-RECEIVE: a continuação no detalhe exige a permissão de recepção", async () => {
  listRow = delivered;
  try {
    for (const [permission, expected] of [["impound:receive", 1], ["impound:transition", 0]] as const) {
      const { container, unmount } = await mount("/patios/processos", ["impound:read", permission]);
      try {
        await press(lines(container)[0]);
        const actions = links(container, "Continuar o recebimento");
        assert.equal(actions.length, expected, permission);
        if (expected) assert.equal(actions[0]!.getAttribute("href"), "/patios/processos/proc-1?acao=receber");
      } finally {
        await unmount();
      }
    }
  } finally {
    listRow = row;
  }
});

test("F0b: o seletor de vagas usa apenas as opções de alocação do pátio", async () => {
  assert.equal(spotCalls.length, 0);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const context = { tenantId: "org-1", permissions: ["impound:allocate"] };
  try {
    await act(async () => root.render(h(SpotPickerModal, {
      processId: row.id, mode: "allocate", currentYardId: YARD, context,
      onClose() {}, onDone() {},
    })));
    await settle();
    const options = elements(dom.doc.body, (element) => element.localName === "option").map((element) => text(element).trim());
    assert.deepEqual(spotCalls, ["", `?yard_id=${YARD}`]);
    assert.ok(options.includes("Pátio Central"));
    assert.ok(options.includes("A-01 · Automóvel · Coberta"));
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("CA-F6-TRABALHO: a lista de processos lê as colunas da conta e altera só sua própria lista", async () => {
  savedColumns = { "patios-processos": ["chassis", "fiscalAmount"], "acervo-legado": ["nome"] };
  columnPatches.length = 0;
  const { container, unmount } = await mount("/patios/processos");
  try {
    await press(byLabel(container, "Selecionar colunas visíveis"));
    const column = (label: string) => elements(container, (el) => el.localName === "label" && text(el).trim() === label)
      .flatMap((item) => elements(item, (el) => el.localName === "input" && propsOf(el).type === "checkbox"))[0];
    const chassis = column("N. Chassi");
    const seal = column("Lacre");
    assert.ok(chassis && seal);
    assert.equal(propsOf(chassis).checked, true, "o chassi veio da conta, sem preferência no navegador");
    assert.equal(propsOf(seal).checked, false);
    assert.equal(column("Valor com nota"), undefined);

    await act(() => (propsOf(seal).onChange as () => void)());
    await settle();
    assert.deepEqual(columnPatches, [{ listColumns: { "patios-processos": ["seal", "chassis", "fiscalAmount"] } }]);
    assert.deepEqual(savedColumns["acervo-legado"], ["nome"]);
    assert.equal(propsOf(column("Lacre")!).checked, true);
  } finally {
    savedColumns = {};
    await unmount();
  }
});

test("F0b: o seletor distingue falta de permissão e pátio indisponível", async () => {
  for (const [status, message] of [
    [403, /Seu perfil não permite escolher vagas/],
    [404, /Este pátio não está disponível para escolher vagas/],
  ] as const) {
    spotOptionsStatus = status;
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => root.render(h(SpotPickerModal, {
        processId: row.id, mode: "allocate", currentYardId: YARD,
        context: { tenantId: "org-1", permissions: ["impound:allocate"] },
        onClose() {}, onDone() {},
      })));
      await settle();
      assert.match(text(dom.doc.body), message);
      assert.doesNotMatch(text(dom.doc.body), /technical message|Tentar de novo/);
      const submit = elements(dom.doc.body, (el) => el.localName === "button" && el.getAttribute("type") === "submit")[0];
      assert.ok(submit?.hasAttribute("disabled"));
    } finally {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      spotOptionsStatus = 200;
    }
  }
});
