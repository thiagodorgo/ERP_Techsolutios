import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M01-04 (fatia 04b) — a lista de Processos REAL (contêiner + vistas A/B/C), montada com a rede dublada que fala o
// contrato do servidor (`restrictionAlerts`, `sealNumber`, `pagination.total`, `restriction_type`). Prova T-03, T-13, T-25,
// T-32 e a parte de Processos do T-33 (plano `plano-B-LEG-M01-04.md`, checklist da 04b e EMENDA 04b-M).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { ColumnSelector } = await import("../src/components/dense-list");
const { adaptProcessesResponse } = await import("../src/modules/patios/processes/processes.adapter");
const { buildQuery } = await import("../src/modules/patios/processes/processes.service");
const list = await import("../src/modules/patios/processes/processes.list");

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

const TENANT_ID = "org-processos";
const PERMISSIONS = ["impound:read", "impound:create", "impound:update", "impound:allocate"];

const alert = (type: string, typeLabel: string, reason: string) => ({ type, typeLabel, reason });
const row = (over: Record<string, unknown>) => ({
  vehiclePlate: null,
  vehicleChassis: null,
  vehicleBrand: "Fiat",
  vehicleModel: "Strada",
  vehicleColor: "Branca",
  vehicleTypeId: null,
  removalDocumentNumber: null,
  sealNumber: null,
  restrictionAlerts: [],
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  branchId: null,
  branchName: "Setor Norte",
  uopId: null,
  uopName: null,
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-10-01T12:00:00.000Z",
  releasedAt: null,
  entryCount: 1,
  frozenAt: null,
  originAuthority: "Departamento de Trânsito",
  custodySeqHead: 4,
  createdAt: "2026-10-01T12:00:00.000Z",
  financialInstitutionId: null,
  financialInstitutionName: null,
  ...over,
});

const P1 = row({
  id: "proc-1",
  vehiclePlate: "ABC1D23",
  financialInstitutionId: "fi-1",
  financialInstitutionName: "Financeira de teste",
  sealNumber: "LAC-0042",
  restrictionAlerts: [alert("RENAJUD", "Renajud", "Restrição judicial de transferência"), alert("FINANCING", "Financiamento", "Alienação fiduciária em aberto")],
});
const P2 = row({ id: "proc-2", vehiclePlate: "XYZ9K87", status: "RECEPTION", statusLabel: "Recepção", restrictionAlerts: [] });
const P3 = row({ id: "proc-3", vehiclePlate: "JUD4A11", status: "JUDICIAL_HOLD", statusLabel: "Bloqueio judicial", restrictionAlerts: [alert("JUDICIAL_CASE", "Processo judicial", "Ordem de manter o veículo")] });
const FIXTURE = [P1, P2, P3];
const RELEASED_FINANCED = row({ id: "proc-liberado", vehiclePlate: "LIB1E23", status: "RELEASED", statusLabel: "Liberado", financialInstitutionId: "fi-2", financialInstitutionName: "Outra financeira" });
let includeReleasedFinanced = false;

// Totais que o servidor devolve para as consultas de contagem (limit=1). A soma dos 5 tipos (9) é DIFERENTE do total
// com ANY (7): um processo com dois tipos está em duas barras. Se a tela somar tipos, o número sai errado.
const TOTAL_ANY = 7;
const TYPE_TOTALS: Record<string, number> = { RENAJUD: 4, FINANCING: 3, THEFT: 1, BLOCK: 0, JUDICIAL_CASE: 1 };
const TOTAL_IN_YARD = 42;
const TOTAL_RECEPTION = 2;
const TOTAL_JUDICIAL = 1;
const TOTAL_AUCTION = 5;
const TOTAL_OVER_30 = 11;
const TOTAL_LAST_7 = 6;

type Call = { readonly method: string; readonly url: string };
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function countTotal(params: URLSearchParams): number {
  if (params.get("financed") === "true") return params.get("queue") === "in_yard" ? 1 : 2;
  const restriction = params.get("restriction_type");
  if (restriction === "ANY") return TOTAL_ANY;
  if (restriction) return TYPE_TOTALS[restriction] ?? 0;
  const status = params.get("status");
  if (status === "RECEPTION") return TOTAL_RECEPTION;
  if (status === "JUDICIAL_HOLD") return TOTAL_JUDICIAL;
  if (status === "AUCTION_ELIGIBLE") return TOTAL_AUCTION;
  if (params.get("queue") === "in_yard" && params.get("period_end") && !params.get("period_start")) return TOTAL_OVER_30;
  if (params.get("period_field") === "entry" && params.get("period_start") && !params.get("queue")) return TOTAL_LAST_7;
  if (params.get("queue") === "in_yard" && !params.get("period_start") && !params.get("period_end")) return TOTAL_IN_YARD;
  return 3;
}

function listRows(params: URLSearchParams) {
  const restriction = params.get("restriction_type");
  const status = params.get("status");
  return (includeReleasedFinanced ? [...FIXTURE, RELEASED_FINANCED] : FIXTURE).filter((item) => {
    const alerts = item.restrictionAlerts as { type: string }[];
    if (params.get("queue") === "in_yard" && item.status === "RELEASED") return false;
    if (params.get("financed") === "true" && !item.financialInstitutionId) return false;
    if (restriction === "ANY" && alerts.length === 0) return false;
    if (restriction && restriction !== "ANY" && !alerts.some((a) => a.type === restriction)) return false;
    if (status && item.status !== status) return false;
    return true;
  });
}

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push({ method: init?.method ?? "GET", url });
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (path === "/impound-processes") {
      if (parsed.searchParams.get("limit") === "1") {
        return json(200, { items: [], pagination: { limit: 1, offset: 0, total: countTotal(parsed.searchParams) } });
      }
      const rows = listRows(parsed.searchParams);
      return json(200, { items: rows, pagination: { limit: Number(parsed.searchParams.get("limit") ?? 20), offset: 0, total: rows.length } });
    }
    if (path === "/impound-processes/branch-options") return json(200, { data: { sectors: [], uops: [], defaultBranchId: null, defaultUopId: null } });
    if (path === "/yards") return json(200, { items: [{ id: "yard-1", name: "Pátio Central", address: "Rua A", timezone: "America/Sao_Paulo", active: true, createdAt: "2026-01-01T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (path === "/vehicle-types") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    if (path === "/patios/dashboard/summary") {
      return json(200, { data: { occupancy: [{ yardId: "yard-1", yardName: "Pátio Central", totalSpots: 120, occupiedSpots: 84, freeSpots: 30, blockedSpots: 6 }], processesByPhase: {}, releaseQueueDepth: 0 } });
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(userId = mockSession.user.id) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: userId, permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: PERMISSIONS, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

async function mount(options: { readonly appearance?: "A" | "B" | "C" } = {}) {
  seed();
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/patios/processos"] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), h(ProcessosPage))))),
    );
  });
  await settle();
  if (options.appearance && options.appearance !== "A") await choose(container, options.appearance);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const LABELS = { A: "A · Lista padrão com indicadores", B: "B · Lista com painel analítico", C: "C · Fila de trabalho por etapa" } as const;
const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const tableRow = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const kpi = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const kpiValue = (el: MiniDomElement | undefined) => (el ? text(elements(el, (node) => (node.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value"))[0] ?? el).trim() : "");
const countCalls = () => calls.filter((call) => call.url.startsWith("/impound-processes?") && new URL(`http://x${call.url}`).searchParams.get("limit") === "1").map((call) => new URL(`http://x${call.url}`).searchParams);
const listCalls = () => calls.filter((call) => call.url.startsWith("/impound-processes?") && new URL(`http://x${call.url}`).searchParams.get("limit") !== "1").map((call) => new URL(`http://x${call.url}`).searchParams);
const restrictionSelect = (container: MiniDomNode) =>
  elements(container, (el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && text(option).includes("Com restrição ativa (qualquer tipo)")).length > 0)[0];

async function choose(container: MiniDomNode, letter: "A" | "B" | "C") {
  const item = elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-processos")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(LABELS[letter])))[0];
  assert.ok(item, `opção ${LABELS[letter]} no menu de aparência`);
  await press(item);
  assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), letter);
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function changeSelect(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "select não encontrado");
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function");
  await act(async () => {
    onChange!({ target: { value }, currentTarget: { value } });
  });
  await settle();
}

test("T-03 Ausência de consulta não vira \"Sem restrição\": lista vazia fica neutra na linha e no detalhe", async () => {
  // Contrato: vetor vazio do servidor continua vazio depois do adaptador (nenhum item "Sem restrição" fabricado).
  const adapted = adaptProcessesResponse({ items: [P2, { ...P2, id: "proc-sem-chave", restrictionAlerts: undefined }], pagination: { limit: 20, offset: 0, total: 2 } });
  assert.deepEqual(adapted.items.map((item) => item.restrictionAlerts), [[], []]);

  const { container, unmount } = await mount();
  try {
    const p2 = tableRow(container, "proc-2");
    assert.ok(p2, "linha do processo sem restrição registrada");
    assert.match(text(p2), /Nada registrado/);
    const neutral = elements(p2, (el) => (el.getAttribute("title") ?? "").includes("Isso não quer dizer que o veículo esteja livre de restrição"));
    assert.equal(neutral.length, 1, "o texto neutro explica que nada registrado não é ausência de restrição");
    await press(p2);
    const detail = elements(container, (el) => el.getAttribute("data-detalhe-de") === "proc-2")[0];
    assert.ok(detail, "detalhe aberto embaixo da linha");
    assert.match(text(detail!), /Nenhuma restrição registrada no sistema\. Isso não quer dizer que o veículo esteja livre de restrição/);
    assert.doesNotMatch(text(container), /Sem restrição/i, "a tela nunca afirma \"sem restrição\"");
  } finally {
    await unmount();
  }
});

test("T-13 Linha: dois motivos em texto, neutro sem consulta, foco/teclado e Lacre opcional com seletor de colunas", async () => {
  const adapted = adaptProcessesResponse({ items: [P1], pagination: { limit: 20, offset: 0, total: 1 } });
  assert.deepEqual(adapted.items[0]?.restrictionAlerts, [
    { type: "RENAJUD", typeLabel: "Renajud", reason: "Restrição judicial de transferência" },
    { type: "FINANCING", typeLabel: "Financiamento", reason: "Alienação fiduciária em aberto" },
  ]);

  // Lacre é coluna OPCIONAL do seletor (não travada), com a leitura corrente do servidor.
  const seal = list.PROCESS_COLUMN_OPTIONS.find((option) => option.key === "seal");
  assert.deepEqual(seal, { key: "seal", label: "Lacre" }, "Lacre no seletor, sem trava");
  const selector = renderToString(h(ColumnSelector, { options: list.PROCESS_COLUMN_OPTIONS, visible: ["vehicle", "actions"], onToggle: () => undefined, defaultOpen: true }));
  assert.match(selector, /Lacre/);
  assert.match(selector, /Restrições/);

  const { container, unmount } = await mount();
  try {
    const p1 = tableRow(container, "proc-1");
    assert.ok(p1);
    const line = text(p1);
    assert.match(line, /Renajud/);
    assert.match(line, /Restrição judicial de transferência/, "o motivo vai em texto, além da cor");
    assert.match(line, /\+1/, "o segundo motivo aparece como +1 na linha");
    const full = elements(p1, (el) => (el.getAttribute("title") ?? "").includes("Alienação fiduciária em aberto"));
    assert.ok(full.length >= 1, "o texto inteiro dos dois motivos fica no hover");
    assert.match(line, /LAC-0042/, "o lacre corrente aparece na coluna Lacre");
    assert.match(text(tableRow(container, "proc-2")!), /Sem lacre/);
    assert.ok(elements(container, (el) => el.localName === "th" && text(el).includes("Lacre")).length === 1, "coluna Lacre no cabeçalho");

    // Foco e teclado: a linha é focável e Enter abre o detalhe com os dois motivos completos.
    assert.equal(propsOf(p1).tabIndex, 0);
    const onKeyDown = propsOf(p1).onKeyDown as (ev: unknown) => void;
    await act(async () => onKeyDown({ key: "Enter", preventDefault() {} }));
    await settle();
    assert.equal(tableRow(container, "proc-1")?.getAttribute("aria-expanded"), "true");
    const detail = elements(container, (el) => el.getAttribute("data-detalhe-de") === "proc-1")[0];
    assert.ok(detail);
    assert.match(text(detail!), /Renajud — Restrição judicial de transferência/);
    assert.match(text(detail!), /Financiamento — Alienação fiduciária em aberto/);
    assert.doesNotMatch(text(container), /0001234|caseNumber|Nº do processo judicial/, "o número do processo judicial fica só na ficha");
  } finally {
    await unmount();
  }
});

test("T-25 UI filtra por restrição ativa e mantém Lacre opcional, total paginado coerente", async () => {
  // Opções do filtro: todas, qualquer tipo (ANY) e os 5 tipos. Nenhuma variante negativa ("sem restrição").
  assert.deepEqual(list.RESTRICTION_FILTER_OPTIONS.map((option) => option.value), ["", "ANY", "RENAJUD", "FINANCING", "THEFT", "BLOCK", "JUDICIAL_CASE"]);
  assert.equal(new URLSearchParams(buildQuery({ status: "all", yardId: "", plate: "", restrictionType: "ANY" }).slice(1)).get("restriction_type"), "ANY");
  assert.equal(new URLSearchParams(buildQuery({ status: "all", yardId: "", plate: "", restrictionType: "" }).slice(1)).get("restriction_type"), null);

  const { container, unmount } = await mount();
  try {
    const select = restrictionSelect(container);
    assert.ok(select, "filtro de restrição na tela");
    const values = elements(select!, (el) => el.localName === "option").map((el) => el.getAttribute("value") ?? "");
    assert.deepEqual(values, ["", "ANY", "RENAJUD", "FINANCING", "THEFT", "BLOCK", "JUDICIAL_CASE"]);

    await changeSelect(select, "ANY");
    assert.equal(listCalls().at(-1)?.get("restriction_type"), "ANY", "o filtro vai ao servidor");
    assert.deepEqual(elements(container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")), ["proc-1", "proc-3"]);
    assert.match(text(container), /2 registro\(s\)/, "o total é o pagination.total da resposta filtrada");
    assert.ok(elements(container, (el) => el.localName === "th" && text(el).includes("Lacre")).length === 1, "Lacre segue na grade com o filtro");

    await changeSelect(restrictionSelect(container), "RENAJUD");
    assert.equal(listCalls().at(-1)?.get("restriction_type"), "RENAJUD");
    assert.deepEqual(elements(container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")), ["proc-1"]);
    assert.match(text(container), /1 registro\(s\)/);
  } finally {
    await unmount();
  }
});

test("T-32 o indicador de restrição ativa faz uma chamada com ANY e mostra o total (A: Com restrição ativa; C: Restrição a tratar)", async () => {
  for (const [letter, label] of [["A", "Com restrição ativa"], ["C", "Restrição a tratar"]] as const) {
    const { container, unmount } = await mount({ appearance: letter });
    try {
      calls.length = 0;
      // Remonta a vista para medir só as consultas dela: volta e vai de novo pelo menu.
      await choose(container, letter === "A" ? "C" : "A");
      calls.length = 0;
      await choose(container, letter);
      const restrictionCounts = countCalls().filter((params) => params.has("restriction_type"));
      assert.equal(restrictionCounts.length, 1, `${letter}: UMA consulta de contagem com restrição`);
      assert.equal(restrictionCounts[0]?.get("restriction_type"), "ANY", `${letter}: a consulta é com ANY`);
      assert.equal(restrictionCounts[0]?.get("limit"), "1");
      const indicator = kpi(container, label);
      assert.ok(indicator, `${letter}: indicador "${label}"`);
      assert.equal(kpiValue(indicator), String(TOTAL_ANY), `${letter}: o número é o pagination.total da consulta com ANY (não a soma dos tipos, ${Object.values(TYPE_TOTALS).reduce((a, b) => a + b, 0)})`);

      // Clicar no indicador filtra a lista por ANY; o filtro aparece acima da lista e sai com um clique.
      await press(indicator);
      assert.equal(listCalls().at(-1)?.get("restriction_type"), "ANY");
      assert.equal(kpi(container, label)?.getAttribute("aria-pressed"), "true");
      const clear = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Limpar o filtro")[0];
      assert.ok(clear, "chip do filtro com botão de limpar");
      await press(clear);
      assert.equal(listCalls().at(-1)?.get("restriction_type"), null);
    } finally {
      await unmount();
    }
  }
});

test("T-33 os agregados sem servidor mostram \"Sem dado do servidor\" (Processos B e C)", async () => {
  const b = await mount({ appearance: "B" });
  try {
    const all = text(b.container);
    assert.match(all, /Tendência[^]*?Sem dado do servidor/, "B: tendência sem endpoint");
    assert.match(all, /Entradas e saídas por dia[^]*?Sem dado do servidor/, "B: série diária sem endpoint");
    // Restrição por tipo: 5 consultas, uma por tipo, barras sem total somado.
    const typed = countCalls().filter((params) => params.has("restriction_type") && params.get("restriction_type") !== "ANY").map((params) => params.get("restriction_type")).sort();
    assert.deepEqual(typed, ["BLOCK", "FINANCING", "JUDICIAL_CASE", "RENAJUD", "THEFT"]);
    const bars = elements(b.container, (el) => el.getAttribute("data-grafico") === "restricao-por-tipo")[0];
    assert.ok(bars, "B: gráfico de restrição por tipo");
    assert.doesNotMatch(text(bars!), /\b9\b/, "B: nenhum total tirado da soma das barras");
    // Entradas nos últimos 7 dias: UMA consulta com period_start = hoje − 7 e period_field=entry.
    const last7 = countCalls().filter((params) => params.get("period_field") === "entry" && params.get("period_start") === list.dayOffsetIso(new Date(), -7) && !params.get("queue"));
    assert.equal(last7.length, 1);
    assert.equal(kpiValue(kpi(b.container, "Entradas nos últimos 7 dias")), String(TOTAL_LAST_7));
    // Tempo no pátio: UMA consulta por faixa, em pátio, com period_field=entry e a janela da faixa.
    for (const band of list.YARD_AGE_BANDS) {
      const window = list.ageBandFilters(band, new Date());
      const matching = countCalls().filter(
        (params) =>
          params.get("queue") === "in_yard" &&
          params.get("period_field") === "entry" &&
          params.get("period_start") === (window.periodStart ?? null) &&
          params.get("period_end") === (window.periodEnd ?? null) &&
          !params.has("restriction_type") &&
          !params.has("status"),
      );
      assert.equal(matching.length, 1, `B: faixa ${band.label} com uma consulta própria`);
    }
  } finally {
    await b.unmount();
  }

  const c = await mount({ appearance: "C" });
  try {
    const all = text(c.container);
    assert.match(all, /Por tipo de veículo[^]*?Sem dado do servidor/, "C: tipo de veículo sem endpoint");
    assert.match(all, /84 de 120 vagas/, "C: ocupação por pátio vem do resumo do servidor, rotulada como vagas");
    await press(tableRow(c.container, "proc-1"));
    const detail = elements(c.container, (el) => el.getAttribute("data-detalhe-de") === "proc-1")[0];
    assert.match(text(detail!), /Próximo passo[^]*?Sem dado do servidor/, "C: próximo passo sem frase inventada");
    assert.match(text(detail!), /Custódia ativa/, "C: a etapa (situação) é dado real");
  } finally {
    await c.unmount();
  }
});

test("T-N1 clique em Financiados mostra só as linhas do número do cartão e limpa o filtro em um clique", async () => {
  includeReleasedFinanced = true;
  const { container, unmount } = await mount();
  try {
    const indicator = kpi(container, "Financiados");
    assert.equal(kpiValue(indicator), "1", "o cartão conta só o financiado em pátio");
    await press(indicator);
    const lastList = listCalls().at(-1);
    assert.equal(lastList?.get("queue"), "in_yard", "a lista consulta a mesma fila do cartão");
    assert.equal(lastList?.get("financed"), "true");
    assert.deepEqual(elements(container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")), ["proc-1"], "o financiado liberado não entra na lista do cartão");
    const clear = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Limpar o filtro")[0];
    assert.ok(clear, "filtro removível aparece acima da lista");
    await press(clear);
    assert.equal(listCalls().at(-1)?.get("financed"), null, "um clique remove o filtro de financiados");
    assert.equal(listCalls().at(-1)?.get("queue"), null, "um clique também remove a fila aplicada pelo cartão");
  } finally {
    includeReleasedFinanced = false;
    await unmount();
  }
});
