import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M01-01 (fatia 01c) — T-14: as duas filas de saída REAIS (Outros destinos e Ordens judiciais), montadas com a rede
// dublada que fala o contrato do servidor (`queue=other_destinations|judicial`, `exit`, `termIssued`, `pagination.total`,
// `GET /impound-processes/exit-aggregates`). Prova: a fila vai ao servidor; o indicador clicado manda o filtro e vira chip
// que sai com um clique; a linha abre o detalhe embaixo (clique e teclado); o total é o do servidor; os estados §7
// (carregando, vazio, erro, acesso não permitido, desatualizado); o desenho único; e a tela não mostra nada que o servidor
// não mandou (destino protegido do furto, outra organização). Plano `plano-B-LEG-M01-01.md`, fatia 01c.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { OtherDestinationsPage } = await import("../src/modules/patios/processes/pages/OtherDestinationsPage");
const { JudicialRemovalsPage } = await import("../src/modules/patios/processes/pages/JudicialRemovalsPage");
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

const TENANT_ID = "org-saidas";
const PERMISSIONS = ["impound:read", "impound:read_other_destinations", "impound:read_judicial_removals"];

const row = (over: Record<string, unknown>) => ({
  vehiclePlate: null,
  vehicleChassis: "9BWZZZ377VT004251",
  vehicleBrand: "Fiat",
  vehicleModel: "Strada",
  vehicleColor: "Branca",
  vehicleTypeId: null,
  removalDocumentNumber: "REM-1",
  sealNumber: null,
  restrictionAlerts: [],
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  branchId: null,
  status: "REMOVED_OTHER_DESTINATION",
  statusLabel: "Saída para outro destino",
  enteredAt: "2026-10-01T12:00:00.000Z",
  releasedAt: null,
  entryCount: 1,
  frozenAt: null,
  originAuthority: "Departamento de Trânsito",
  custodySeqHead: 4,
  createdAt: "2026-10-01T12:00:00.000Z",
  financialInstitutionId: null,
  financialInstitutionName: null,
  termIssued: false,
  originProcessId: null,
  ...over,
});

const R_AUTH = row({
  id: "saida-orgao",
  vehiclePlate: "ORG1A23",
  exit: { kind: "OTHER_DESTINATION", destinationType: "AUTHORITY", destinationLabel: "Delegacia de Furtos e Roubos", exitAt: "2026-11-20T15:00:00.000Z", reason: "Requisição por ofício da delegacia" },
});
const R_THEFT = row({
  id: "saida-furto",
  vehiclePlate: "FUR7B88",
  // B-FECHA-PATIO-COLUNAS-SAIDA — sem documento de remoção: a visão alternativa mostra "—", nunca inventa.
  removalDocumentNumber: null,
  // O servidor protege o furto: sem tipo, rótulo neutro e sem motivo.
  exit: { kind: "OTHER_DESTINATION", destinationType: null, destinationLabel: "Destino restrito", exitAt: "2026-11-25T10:00:00.000Z", reason: null },
});
const R_JUD = row({
  id: "saida-judicial",
  vehiclePlate: "JUD4A11",
  status: "REMOVED_JUDICIAL",
  statusLabel: "Saída por ordem judicial",
  exit: { kind: "JUDICIAL", destinationType: null, destinationLabel: "Ordem judicial", exitAt: "2026-12-02T13:00:00.000Z", reason: null, courtCaseNumber: "0001234-56.2026.8.26.0100" },
  termIssued: true,
});
const OTHER_ROWS = [R_AUTH, R_THEFT, R_JUD];
const JUDICIAL_ROWS = [R_JUD];

/** Totais do servidor para as consultas de contagem (limit=1). Diferentes do tamanho da página: a tela não conta linhas. */
const TOTAL_OTHER = 37;
const TOTAL_JUDICIAL = 12;
const TOTAL_AUTHORITY = 21;

type Mode = "ok" | "empty" | "error" | "forbidden";
let mode: Mode = "ok";
let failNextList = false;

type Call = { readonly method: string; readonly url: string; readonly tenant: string | null };
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function countTotal(params: URLSearchParams): number {
  const queue = params.get("queue");
  if (queue === "judicial") return params.get("period_start") ? 3 : TOTAL_JUDICIAL;
  if (params.get("destination_type") === "AUTHORITY") return TOTAL_AUTHORITY;
  if (params.get("kind") === "JUDICIAL") return TOTAL_JUDICIAL;
  if (params.get("destination_type") === "SAME_TENANT_YARD") return 4;
  if (params.get("period_start")) return 9;
  return TOTAL_OTHER;
}

const AGGREGATES = {
  data: {
    total: 37,
    monthlySeries: [
      { month: "2026-10", otherDestinations: 10, judicial: 2 },
      { month: "2026-11", otherDestinations: 14, judicial: 4 },
      { month: "2026-12", otherDestinations: 13, judicial: 6 },
    ],
    byDestination: [
      { key: "AUTHORITY", label: "Órgão público", count: 21 },
      { key: "SAME_TENANT_YARD", label: "Outro pátio da organização", count: 4 },
      { key: "JUDICIAL", label: "Ordem judicial", count: 12 },
    ],
    byYardDays: [
      { key: "0_7", label: "até 7 dias", count: 5 },
      { key: "8_30", label: "8 a 30 dias", count: 12 },
      { key: "over_90", label: "mais de 90 dias", count: 3 },
    ],
    byCourt: [{ key: "1a-vara", label: "1ª Vara Cível", count: 7 }],
    byYard: [{ key: "yard-1", label: "Pátio Central", count: 37 }],
    trend: { current: 13, previous: 14, delta: -1, direction: "down" },
    periodStart: "2026-07-01",
    periodEnd: "2026-12-18",
  },
};

let accountColumns: Record<string, readonly string[]> | undefined;
const columnPatches: { tenant: string | null; listColumns: Record<string, readonly string[]> }[] = [];

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const headers = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", url, tenant: headers.get("x-tenant-id") });
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (mode === "forbidden" && path.startsWith("/impound-processes")) return json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "proibido" } });
    if (path === "/me/preferences" && accountColumns !== undefined) {
      if (init?.method === "PATCH") {
        const { listColumns } = JSON.parse(String(init.body));
        columnPatches.push({ tenant: headers.get("x-screen-organization"), listColumns });
      }
      return json(200, { data: { listColumns: accountColumns } });
    }
    if (path === "/impound-processes/exit-aggregates") return json(200, AGGREGATES);
    if (path === "/impound-processes") {
      if (mode === "error") return json(500, { error: { code: "INTERNAL", reason: "internal", message: "falha" } });
      if (parsed.searchParams.get("limit") === "1") {
        return json(200, { items: [], pagination: { limit: 1, offset: 0, total: mode === "empty" ? 0 : countTotal(parsed.searchParams) } });
      }
      if (failNextList) {
        failNextList = false;
        return json(500, { error: { code: "INTERNAL", reason: "internal", message: "falha" } });
      }
      if (mode === "empty") return json(200, { items: [], pagination: { limit: 20, offset: 0, total: 0 } });
      const source = parsed.searchParams.get("queue") === "judicial" ? JUDICIAL_ROWS : OTHER_ROWS;
      const destination = parsed.searchParams.get("destination_type");
      const rows = source.filter((item) => !destination || (item.exit as { destinationType: string | null }).destinationType === destination);
      const total = parsed.searchParams.get("queue") === "judicial" ? TOTAL_JUDICIAL : destination ? TOTAL_AUTHORITY : TOTAL_OTHER;
      return json(200, { items: rows, pagination: { limit: Number(parsed.searchParams.get("limit") ?? 20), offset: 0, total } });
    }
    if (path === "/yards") return json(200, { items: [{ id: "yard-1", name: "Pátio Central", address: "Rua A", timezone: "America/Sao_Paulo", active: true, createdAt: "2026-01-01T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(permissions: readonly string[] = PERMISSIONS, userId: string = mockSession.user.id, keepStorage = false, tenantId = TENANT_ID) {
  if (!keepStorage) dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: userId, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

type Queue = "other" | "judicial";

async function mount(
  queue: Queue,
  options: { readonly permissions?: readonly string[]; readonly userId?: string; readonly keepStorage?: boolean; readonly tenantId?: string } = {},
) {
  seed(options.permissions, options.userId, options.keepStorage, options.tenantId);
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const Page = queue === "other" ? OtherDestinationsPage : JudicialRemovalsPage;
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [queue === "other" ? "/patios/outros-destinos" : "/patios/ordens-judiciais"] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h(Page))))),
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

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const tableRow = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const kpi = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const kpiValue = (el: MiniDomElement | undefined) => (el ? text(elements(el, (node) => (node.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value"))[0] ?? el).trim() : "");
const params = (call: Call) => new URL(`http://x${call.url}`).searchParams;
const listCalls = () => calls.filter((call) => call.url.startsWith("/impound-processes?") && params(call).get("limit") !== "1").map(params);
const countCalls = () => calls.filter((call) => call.url.startsWith("/impound-processes?") && params(call).get("limit") === "1").map(params);

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

test("T-14a Outros destinos: a fila vai ao servidor, o total é o do servidor e o indicador filtra com chip removível", async () => {
  mode = "ok";
  const { container, unmount } = await mount("other");
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B");
    assert.equal(elements(container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi")).length, 4, "até quatro indicadores na fila");
    // Toda consulta da tela leva a fila; nenhuma consulta sem ela.
    const lists = listCalls();
    assert.ok(lists.length >= 1, "a lista foi pedida");
    for (const p of [...lists, ...countCalls()]) assert.equal(p.get("queue"), "other_destinations", "toda consulta vai na fila Outros destinos");
    // Total da lista e do indicador = pagination.total do servidor (a página tem 3 linhas).
    assert.match(text(container), new RegExp(`${TOTAL_OTHER} registro\\(s\\)`));
    assert.equal(kpiValue(kpi(container, "Todas as saídas")), String(TOTAL_OTHER));
    assert.equal(kpiValue(kpi(container, "Para órgão público")), String(TOTAL_AUTHORITY));
    assert.equal(kpi(container, "Todas as saídas")?.getAttribute("aria-pressed"), "true");

    // Clique no indicador: a lista volta ao servidor com o filtro do indicador, e o chip aparece.
    calls.length = 0;
    await press(kpi(container, "Para órgão público"));
    const filtered = listCalls().at(-1);
    assert.ok(filtered, "a lista foi pedida de novo");
    assert.equal(filtered!.get("queue"), "other_destinations");
    assert.equal(filtered!.get("destination_type"), "AUTHORITY", "o filtro do indicador vai ao servidor");
    assert.equal(kpi(container, "Para órgão público")?.getAttribute("aria-pressed"), "true");
    assert.match(text(container), /Filtro: Para órgão público/);
    assert.match(text(container), new RegExp(`${TOTAL_AUTHORITY} registro\\(s\\)`));
    assert.equal(tableRow(container, "saida-furto"), undefined, "a linha fora do filtro não aparece");

    // O chip sai com um clique e a lista volta sem o filtro.
    calls.length = 0;
    await press(elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Limpar o filtro")[0]);
    assert.doesNotMatch(text(container), /Filtro: /);
    const cleared = listCalls().at(-1);
    assert.ok(cleared);
    assert.equal(cleared!.get("destination_type"), null, "sem o chip, sem o filtro");
    assert.equal(cleared!.get("queue"), "other_destinations");

    // A tela não manda organização nem pátio de fora: a organização sai da sessão (claims), e nenhuma consulta leva
    // `tenant_id` na query.
    for (const call of calls) assert.equal(params(call).get("tenant_id"), null);
  } finally {
    await unmount();
  }
});

test("T-14b Linha de uma altura abre o detalhe embaixo (clique e teclado); o destino protegido do furto não aparece", async () => {
  mode = "ok";
  const { container, unmount } = await mount("other");
  try {
    const auth = tableRow(container, "saida-orgao");
    assert.ok(auth);
    assert.match(text(auth!), /ORG1A23/);
    assert.match(text(auth!), /Delegacia de Furtos e Roubos/);
    assert.equal(elements(auth!, (el) => el.localName === "button").length, 0, "nenhum botão na linha");
    await press(auth);
    const detail = elements(container, (el) => el.getAttribute("data-detalhe-de") === "saida-orgao")[0];
    assert.ok(detail, "o detalhe abre embaixo da linha");
    assert.match(text(detail!), /Requisição por ofício da delegacia/);
    assert.match(text(detail!), /Abrir ficha do processo/);

    // Teclado: Enter na linha do furto fecha a anterior e abre esta (um detalhe por vez).
    const theft = tableRow(container, "saida-furto");
    assert.ok(theft);
    assert.equal(propsOf(theft!).tabIndex, 0, "a linha recebe foco");
    const onKeyDown = propsOf(theft!).onKeyDown as (ev: unknown) => void;
    await act(async () => onKeyDown({ key: "Enter", preventDefault() {} }));
    await settle();
    assert.equal(elements(container, (el) => el.hasAttribute("data-detalhe-de")).length, 1, "um detalhe aberto por vez");
    const theftDetail = elements(container, (el) => el.getAttribute("data-detalhe-de") === "saida-furto")[0];
    assert.ok(theftDetail);
    assert.match(text(theft!), /Destino restrito/);
    assert.match(text(theftDetail!), /O destino e o motivo desta saída são protegidos/);
    assert.doesNotMatch(text(theftDetail!), /Motivo/, "o furto não mostra motivo");
  } finally {
    await unmount();
  }
});

test("T-14c Ordens judiciais: fila judicial, número do processo, termo e o total do servidor", async () => {
  mode = "ok";
  const { container, unmount } = await mount("judicial");
  try {
    for (const p of [...listCalls(), ...countCalls()]) assert.equal(p.get("queue"), "judicial", "toda consulta vai na fila Ordens judiciais");
    assert.equal(kpiValue(kpi(container, "Retiradas por ordem judicial")), String(TOTAL_JUDICIAL));
    assert.match(text(container), new RegExp(`${TOTAL_JUDICIAL} registro\\(s\\)`));
    const jud = tableRow(container, "saida-judicial");
    assert.ok(jud);
    assert.match(text(jud!), /0001234-56\.2026\.8\.26\.0100/);
    assert.match(text(jud!), /Emitido/);
    assert.equal(tableRow(container, "saida-orgao"), undefined, "a fila judicial não mostra as outras saídas");
    await press(jud);
    const detail = elements(container, (el) => el.getAttribute("data-detalhe-de") === "saida-judicial")[0];
    assert.ok(detail);
    // A lista não traz vara nem débito: o detalhe diz que o servidor não informa, nunca inventa um valor.
    assert.match(text(detail!), /Débito na saída/);
    assert.doesNotMatch(text(detail!), /R\$/, "nenhum valor em dinheiro inventado");
  } finally {
    await unmount();
  }
});

test("T-14d Estados §7: vazio, erro com números neutros, acesso não permitido e dados desatualizados", async () => {
  mode = "empty";
  let mounted = await mount("other");
  try {
    assert.match(text(mounted.container), /Nenhuma saída para outro destino/);
  } finally {
    await mounted.unmount();
  }

  mode = "error";
  mounted = await mount("judicial");
  try {
    assert.match(text(mounted.container), /Não foi possível carregar/);
    assert.equal(kpi(mounted.container, "Retiradas por ordem judicial"), undefined, "com erro, o indicador não é clicável");
    assert.ok(elements(mounted.container, (el) => (el.getAttribute("class") ?? "").includes("pat-kpi__value") && text(el).trim() === "—").length >= 1, "números neutros");
  } finally {
    await mounted.unmount();
  }

  mode = "forbidden";
  mounted = await mount("judicial");
  try {
    assert.match(text(mounted.container), /Acesso não permitido/);
    assert.match(text(mounted.container), /têm acesso próprio/);
    assert.equal(elements(mounted.container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).length, 0, "nenhuma linha");
  } finally {
    await mounted.unmount();
  }

  // Desatualizado: a lista carregou, a atualização em segundo plano falhou; as linhas ficam e a faixa avisa.
  mode = "ok";
  mounted = await mount("other");
  try {
    assert.ok(tableRow(mounted.container, "saida-orgao"));
    const live = dom.intervals.filter((interval) => interval.fn);
    assert.ok(live.length >= 1, "a lista se atualiza sozinha");
    failNextList = true;
    await act(async () => {
      for (const interval of live) interval.fn?.();
    });
    await settle();
    assert.ok(elements(mounted.container, (el) => el.getAttribute("data-state") === "stale").length === 1, "faixa de dados desatualizados");
    assert.ok(tableRow(mounted.container, "saida-orgao"), "as linhas continuam");
  } finally {
    failNextList = false;
    await mounted.unmount();
  }
});

test("T-14e Desenho único: as duas filas pedem os agregados do servidor na mesma fila e a linha abre o detalhe", async () => {
  mode = "ok";
  for (const queue of ["other", "judicial"] as const) {
    const { container, unmount } = await mount(queue);
    try {
      assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B");
      const aggregate = calls.filter((call) => call.url.startsWith("/impound-processes/exit-aggregates")).map(params).at(-1);
      assert.ok(aggregate, "pede os agregados");
      assert.equal(aggregate!.get("queue"), queue === "other" ? "other_destinations" : "judicial");
      const id = queue === "other" ? "saida-orgao" : "saida-judicial";
      await press(tableRow(container, id));
      assert.ok(elements(container, (el) => el.getAttribute("data-detalhe-de") === id)[0], "a linha abre o detalhe");
    } finally {
      await unmount();
    }
  }
});

test("T-14j Funções vindas das outras aparências: de onde saíram, atalho de período e termo a imprimir", async () => {
  mode = "ok";
  for (const queue of ["other", "judicial"] as const) {
    const { container, unmount } = await mount(queue);
    try {
      const card = elements(container, (el) => el.getAttribute("aria-label") === "De onde saíram")[0];
      assert.equal(Boolean(card), queue === "other", `"De onde saíram" só em Outros destinos (${queue})`);
      const label = queue === "other" ? "Últimos 7 dias" : "Últimos 90 dias";
      const dateInputs = () => elements(container, (el) => el.localName === "input" && propsOf(el).type === "date");
      assert.equal(dateInputs().length, 0, "datas começam fechadas");
      assert.equal(elements(container, (el) => el.localName === "input" && propsOf(el).type === "search").length, 0, "busca só na barra lateral");
      const filterButton = elements(container, (el) => el.localName === "button" && text(el).trim() === "Filtrar")[0];
      await press(filterButton);
      assert.equal(dateInputs().length, 2, "Filtrar abre as datas");
      const shortcut = elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
      assert.ok(shortcut, `atalho ${label}`);
      calls.length = 0;
      await press(shortcut);
      assert.ok(listCalls().at(-1)?.get("period_start"), "o atalho manda o período ao servidor");
    } finally {
      await unmount();
    }
  }
});

// ─────────────── B-FECHA-PATIO-COLUNAS-SAIDA (fluxo patio-entrada-saida-010) — "Informações Adicionais" ───────────────
// O botão "Colunas" da biblioteca nas duas filas, com "Visão principal" (as colunas de antes) e "Visão alternativa"
// (mais N. Chassi e Documento de remoção). Escolha pessoal por organização + usuário e por fila; Placa e Veículo travadas.

const PRINCIPAL_HEADERS: Record<Queue, readonly string[]> = {
  other: ["Placa", "Veículo", "Destino", "Motivo", "Saída", "Dias", "Saiu de"],
  judicial: ["Placa", "Veículo", "Nº do processo", "Saída", "Dias", "Termo"],
};
const ALTERNATE_HEADERS: Record<Queue, readonly string[]> = {
  other: ["Placa", "Veículo", "N. Chassi", "Documento de remoção", "Destino", "Motivo", "Saída", "Dias", "Saiu de"],
  judicial: ["Placa", "Veículo", "N. Chassi", "Documento de remoção", "Nº do processo", "Saída", "Dias", "Termo"],
};
const COLUMN_SCREEN_KEY: Record<Queue, string> = { other: "patios-saidas-outros", judicial: "patios-saidas-judicial" };

/** Cabeçalhos da grade de linhas (a tabela que tem as linhas da fila), sem a coluna vazia do "Abrir detalhe". */
function gridHeaders(container: MiniDomNode): string[] {
  const table = elements(container, (el) => el.localName === "table" && elements(el, (node) => node.localName === "tr" && node.hasAttribute("data-row-key")).length > 0)[0];
  assert.ok(table, "a grade com as linhas da fila");
  return elements(table!, (el) => el.localName === "th").map((el) => text(el).trim()).filter(Boolean);
}
const columnsButton = (container: MiniDomNode) =>
  elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Selecionar colunas visíveis")[0];
const columnsPanel = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-label") === "Colunas visíveis")[0];
const presetButton = (container: MiniDomNode, label: string) => {
  const panel = columnsPanel(container);
  return panel ? elements(panel, (el) => el.localName === "button" && text(el).trim() === label)[0] : undefined;
};
async function openColumns(container: MiniDomNode) {
  if (!columnsPanel(container)) await press(columnsButton(container));
  assert.ok(columnsPanel(container), "o painel de colunas abre");
}
const storedColumns = (userId: string): Record<string, string[]> | null => {
  const raw = dom.storage.get(`techsol.colunas.${TENANT_ID}.${userId}`);
  return raw === undefined ? null : (JSON.parse(raw) as Record<string, string[]>);
};

test("T-14f Filas de saída: botão Colunas com Visão principal e Visão alternativa (chassi e documento de remoção)", async () => {
  mode = "ok";
  for (const queue of ["other", "judicial"] as const) {
    const { container, unmount } = await mount(queue, { userId: `usr-col-f-${queue}` });
    try {
      // Sem escolha guardada: a visão principal, igual à grade de antes, na mesma ordem.
      assert.deepEqual(gridHeaders(container), PRINCIPAL_HEADERS[queue], `principal de ${queue} = colunas de antes`);
      assert.ok(columnsButton(container), `botão Colunas na fila ${queue}`);
      await openColumns(container);
      assert.ok(presetButton(container, "Visão principal"), "visão principal no seletor");
      assert.ok(presetButton(container, "Visão alternativa"), "visão alternativa no seletor");

      await press(presetButton(container, "Visão alternativa"));
      assert.deepEqual(gridHeaders(container), ALTERNATE_HEADERS[queue], `alternativa de ${queue}: chassi e documento depois de Veículo`);
      const id = queue === "other" ? "saida-orgao" : "saida-judicial";
      const line = tableRow(container, id);
      assert.ok(line);
      assert.match(text(line!), /9BWZZZ377VT004251/, "o chassi real da linha");
      assert.match(text(line!), /REM-1/, "o documento de remoção real da linha");
      if (queue === "other") {
        const theft = tableRow(container, "saida-furto");
        assert.ok(theft);
        assert.doesNotMatch(text(theft!), /REM-1/, "sem documento no servidor, nenhum valor inventado");
        const cells = elements(theft!, (el) => el.localName === "td").map((el) => text(el).trim());
        assert.equal(cells[ALTERNATE_HEADERS.other.indexOf("Documento de remoção")], "—", "documento ausente = —");
      }

      await press(presetButton(container, "Visão principal"));
      assert.deepEqual(gridHeaders(container), PRINCIPAL_HEADERS[queue], "volta à principal");
    } finally {
      await unmount();
    }
  }
});

test("T-14g Filas de saída: a escolha de colunas é por usuário e por fila", async () => {
  mode = "ok";
  const user = "usr-col-g";
  let mounted = await mount("other", { userId: user });
  try {
    await openColumns(mounted.container);
    await press(presetButton(mounted.container, "Visão alternativa"));
    const stored = storedColumns(user);
    assert.ok(stored, "a escolha fica na chave da organização + usuário");
    assert.ok(stored![COLUMN_SCREEN_KEY.other]?.includes("chassis"), "gravada na tela de Outros destinos");
    assert.equal(stored![COLUMN_SCREEN_KEY.judicial], undefined, "a fila judicial não é tocada");
  } finally {
    await mounted.unmount();
  }

  // A outra fila do MESMO usuário continua na principal: a escolha não vaza entre filas.
  mounted = await mount("judicial", { userId: user, keepStorage: true });
  try {
    assert.deepEqual(gridHeaders(mounted.container), PRINCIPAL_HEADERS.judicial, "Ordens judiciais segue na principal");
  } finally {
    await mounted.unmount();
  }

  // A mesma fila do mesmo usuário lembra a escolha.
  mounted = await mount("other", { userId: user, keepStorage: true });
  try {
    assert.deepEqual(gridHeaders(mounted.container), ALTERNATE_HEADERS.other, "Outros destinos lembra a alternativa");
  } finally {
    await mounted.unmount();
  }

  // Outro usuário da mesma organização abre na principal e não herda a escolha.
  mounted = await mount("other", { userId: "usr-col-g-outro", keepStorage: true });
  try {
    assert.deepEqual(gridHeaders(mounted.container), PRINCIPAL_HEADERS.other, "outro usuário abre na principal");
    assert.equal(storedColumns("usr-col-g-outro"), null, "nada gravado para o outro usuário");
    assert.ok(storedColumns(user)![COLUMN_SCREEN_KEY.other]?.includes("chassis"), "a escolha do primeiro continua dele");
  } finally {
    await mounted.unmount();
  }
});

test("Colunas: GET sem a lista conserva o navegador e sincroniza só a conta e a organização certas", async () => {
  mode = "ok";
  const userId = "usr-col-preferencia";
  const screen = COLUMN_SCREEN_KEY.other;
  const local = ["chassis", "removalDocument", "destination", "reason", "exitAt", "days", "yard"];
  const key = "techsol.colunas." + TENANT_ID + "." + userId;
  dom.storage.set(key, JSON.stringify({ [screen]: local }));
  accountColumns = { [COLUMN_SCREEN_KEY.judicial]: ["courtCase"] };
  columnPatches.length = 0;
  try {
    const sameAccount = await mount("other", { userId, keepStorage: true });
    try {
      const headers = gridHeaders(sameAccount.container);
      assert.ok(headers.includes("N. Chassi") && headers.includes("Documento de remoção"), headers.join(", "));
      assert.deepEqual(storedColumns(userId)?.[screen], local);
      assert.equal(columnPatches.length, 1);
      assert.equal(columnPatches[0]?.tenant, TENANT_ID);
      assert.deepEqual(columnPatches[0]?.listColumns[screen], local);
    } finally {
      await sameAccount.unmount();
    }

    for (const scope of [{ userId: "usr-col-outra-pessoa" }, { userId, tenantId: "org-outra" }]) {
      const other = await mount("other", { ...scope, keepStorage: true });
      try {
        assert.deepEqual(gridHeaders(other.container), PRINCIPAL_HEADERS.other);
        assert.equal(columnPatches.length, 1, "não envia escolha de outra pessoa ou organização");
      } finally {
        await other.unmount();
      }
    }

    accountColumns = { [screen]: [] };
    const serverWins = await mount("other", { userId, keepStorage: true });
    try {
      assert.deepEqual(gridHeaders(serverWins.container), ["Placa", "Veículo"]);
      assert.deepEqual(storedColumns(userId)?.[screen], []);
      assert.equal(columnPatches.length, 1, "uma preferência vazia do servidor também é uma escolha");
    } finally {
      await serverWins.unmount();
    }
  } finally {
    accountColumns = undefined;
    columnPatches.length = 0;
  }
});

test("T-14h Filas de saída: o seletor de colunas aparece e Placa/Veículo nunca somem", async () => {
  mode = "ok";
  for (const letter of ["B"] as const) {
    for (const queue of ["other", "judicial"] as const) {
      const { container, unmount } = await mount(queue, { userId: `usr-col-h-${queue}` });
      try {
        assert.ok(columnsButton(container), `seletor (${queue})`);
        await openColumns(container);
        const panel = text(columnsPanel(container)!);
        assert.doesNotMatch(panel, /Placa/, "Placa não se desliga");
        assert.doesNotMatch(panel, /Veículo/, "Veículo não se desliga");
        assert.match(panel, /N\. Chassi/);

        await press(presetButton(container, "Visão alternativa"));
        const alternate = gridHeaders(container);
        for (const header of ["Placa", "Veículo", "N. Chassi", "Documento de remoção"]) assert.ok(alternate.includes(header), `${header} na alternativa (${letter}, ${queue})`);
        if (queue === "other") assert.ok(alternate.includes("Saiu de"), "a coluna Saiu de continua");

        await press(presetButton(container, "Visão principal"));
        const principal = gridHeaders(container);
        assert.equal(principal[0], "Placa", `Placa nunca some (${letter}, ${queue})`);
        assert.equal(principal[1], "Veículo", `Veículo nunca some (${letter}, ${queue})`);
        assert.ok(!principal.includes("N. Chassi"), "a principal sem o chassi");
      } finally {
        await unmount();
      }
    }
  }
});

// Revisão do #1052 (P1): com as larguras da visão principal, a alternativa somava 1050/1110 px, mais que o cartão da
// cartão em 1440 px. A tabela é de layout fixo: caber = toda coluna com largura própria e a soma dentro do cartão.
const NARROWEST_CARD_1440 = 1086;

function gridWidths(container: MiniDomNode): unknown[] {
  const table = elements(container, (el) => el.localName === "table" && elements(el, (node) => node.hasAttribute("data-row-key")).length > 0)[0];
  assert.ok(table);
  return elements(table!, (el) => el.localName === "col").map((el) => (propsOf(el).style as { width?: unknown } | undefined)?.width);
}

test("T-14i Filas de saída: a visão alternativa cabe no cartão em 1440 px, com toda coluna visível, e a principal não muda", async () => {
  mode = "ok";
  for (const letter of ["B"] as const) {
    for (const queue of ["other", "judicial"] as const) {
      const { container, unmount } = await mount(queue, { userId: `usr-col-i-${queue}` });
      try {
        const before = gridWidths(container);
        await openColumns(container);
        await press(presetButton(container, "Visão alternativa"));
        const widths = gridWidths(container);
        assert.equal(widths.length, gridHeaders(container).length + 1, "uma largura por coluna, mais a da seta");
        const pixelWidths = widths.map((width, index) => {
          if (index === widths.length - 1) {
            assert.equal(typeof width, "number", "a largura da seta continua fixa");
            return Number(width);
          }
          const match = typeof width === "string" && /^calc\((\d+)px \* var\(--saida-col-factor, 1\)\)$/.exec(width);
          assert.ok(match, `coluna sem largura própria some (${letter}, ${queue}): ${String(width)}`);
          return Number(match[1]);
        });
        for (const width of pixelWidths) assert.ok(width > 0, "toda coluna tem largura positiva");
        const total = pixelWidths.reduce((sum, width) => sum + width, 0);
        assert.ok(total <= NARROWEST_CARD_1440, `a grade (${total} px) cabe no cartão (${NARROWEST_CARD_1440} px), ${letter}, ${queue}`);
        await press(presetButton(container, "Visão principal"));
        assert.deepEqual(gridWidths(container), before, "a principal volta às larguras de antes");
      } finally {
        await unmount();
      }
    }
  }
});
