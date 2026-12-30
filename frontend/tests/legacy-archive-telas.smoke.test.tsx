import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M14-08 — T6 (área de espera) e detalhe da T1/T4/T8, renderizados (SSR, padrão de `b-san3-24-cheques.smoke`).
// A T6 abre o detalhe logo abaixo da linha e só nele ficam as ações de decisão; sem o detalhe renderizado a decisão
// não existe na tela. Os rótulos são PT-BR (nunca o código interno) e o instante do ERP sai na hora de São Paulo.
//
// B-GRV-CARGA-EXCLUIDOS F5 (T-15 · CA-14) — a janela REAL da área de espera no mini-DOM do repositório com a API
// sintética no `fetch` (padrão de `ass-10b-acoes.smoke`): os cartões de motivo mostram os totais do `summary` do
// servidor (nunca contados na tela, D-007), o clique no cartão FILTRA NO SERVIDOR (`issue_code` na query), `lastLoad`
// nulo aparece indisponível, sem `summary` nenhum número é inventado, e o vínculo "Abrir no arquivo" usa o ID opaco
// (`archiveRecordId` do DTO) — nunca a chave antiga nem placa — e só aparece para quem lê o arquivo. O rótulo de
// excluído no arquivo vem do servidor (`deletedInSource` do DTO).

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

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
const { renderToStaticMarkup } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");
const { LegacyArchiveDetail } = await import("../src/modules/legacy-archive/components/LegacyArchiveDetail");
const { LegacyHoldsTable } = await import("../src/modules/legacy-archive/components/LegacyHoldsTable");
const { MemoryRouter } = await import("react-router-dom");
const { LegacyArchivePage } = await import("../src/modules/legacy-archive/pages/LegacyArchivePage");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { LegacyHoldsPage } = await import("../src/modules/legacy-archive/pages/LegacyHoldsPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");
import type { LegacyArchiveRecord, LegacyImportIssue } from "../src/modules/legacy-archive/legacy-archive.types";

function issue(over: Partial<LegacyImportIssue> = {}): LegacyImportIssue {
  return {
    id: "iss-1",
    archiveRecordId: null,
    importBatchId: "lote-1",
    sourceTable: "veiculos",
    issueCode: "DATE_IMPOSSIBLE",
    severity: "blocking",
    state: "open",
    reason: "placa_fora_do_formato",
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-11-01T12:00:00.000Z",
    ...over,
  };
}

function holdsHtml(expandedId: string | null, canResolve: boolean, issues: readonly LegacyImportIssue[] = [issue()]): string {
  return renderToStaticMarkup(
    <LegacyHoldsTable issues={issues} expandedId={expandedId} onToggle={() => undefined} canResolve={() => canResolve} canComplete={() => false} onDecide={() => undefined} onComplete={() => undefined} />,
  );
}

test("T6: linha aberta mostra o detalhe embaixo com as ações para quem pode decidir", () => {
  const html = holdsHtml("iss-1", true);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /Placa fora do formato/);
  assert.doesNotMatch(html, /Referência de origem/);
  assert.match(html, /Data impossível/);
  assert.doesNotMatch(html, /DATE_IMPOSSIBLE/);
  assert.match(html, />Aceitar no arquivo</);
  assert.match(html, />Resolver</);
  assert.match(html, /01\/11\/2026,? 09:00:00/); // 12:00 UTC = 09:00 em São Paulo
});

test("T6: sem a permissão de decidir, o detalhe abre mas sem ações", () => {
  const html = holdsHtml("iss-1", false);
  assert.match(html, /Placa fora do formato/);
  assert.doesNotMatch(html, />Resolver</);
  assert.doesNotMatch(html, />Aceitar no arquivo</);
});

test("T6: pendência já decidida não oferece decisão de novo", () => {
  const html = holdsHtml("iss-1", true, [issue({ state: "resolved", resolutionNote: "Corrigida na origem", resolvedAt: "2026-11-02T15:30:00.000Z" })]);
  assert.match(html, /Corrigida na origem/);
  assert.match(html, />Resolvida</);
  assert.doesNotMatch(html, />Resolver</);
});

test("T6: linha fechada não renderiza detalhe; um detalhe por vez", () => {
  const closed = holdsHtml(null, true);
  assert.doesNotMatch(closed, /Criada em/);
  assert.doesNotMatch(closed, /aria-expanded="true"/);
  const two = holdsHtml("iss-2", true, [issue(), issue({ id: "iss-2", createdAt: "2026-11-03T18:00:00.000Z" })]);
  assert.equal(two.match(/Criada em/g)?.length, 1);
  assert.equal(two.match(/aria-expanded="true"/g)?.length, 1);
  assert.match(two, /03\/11\/2026,? 15:00:00/);
});

test("T1/T4/T8: o detalhe mostra rótulos PT-BR, nunca o código interno", () => {
  const record: LegacyArchiveRecord = {
    id: "rec-1",
    sourceTable: "log",
    recordClass: "work",
    periodState: "closed",
    businessDate: "2019-05-10T00:00:00.000Z",
    payloadSchemaVersion: "1",
    payload: { campo: "valor" },
    importedAt: "2026-11-01T12:00:00.000Z",
  };
  const html = renderToStaticMarkup(<LegacyArchiveDetail record={record} />);
  assert.match(html, /Em trabalho/);
  assert.match(html, /Fechado/);
  assert.doesNotMatch(html, />work</);
  assert.doesNotMatch(html, />closed</);
  assert.doesNotMatch(html, /esquema/);
  assert.doesNotMatch(html, /rec-1/); // identificador interno fora da tela
  assert.match(html, /01\/11\/2026,? 09:00:00/);
});

test("T-15: motivos da carga conhecidos e desconhecidos aparecem em português na lista e no detalhe", () => {
  const known = holdsHtml("iss-1", true, [issue({ reason: "marca_exclusao_indefinida" })]);
  assert.match(known, /title="Marca de exclusão a conferir"/);
  assert.match(known, />Marca de exclusão a conferir</);
  assert.doesNotMatch(known, /marca_exclusao_indefinida/);
  const unknown = holdsHtml("iss-1", true, [issue({ reason: "codigo_interno_desconhecido" })]);
  assert.match(unknown, /title="Motivo a conferir"/);
  assert.match(unknown, />Motivo a conferir</);
  assert.doesNotMatch(unknown, /codigo_interno_desconhecido/);
  const excluded = holdsHtml("iss-1", true, [issue({ reason: "excluido_no_antigo;dinheiro_recebido;cobranca_aberta" })]);
  assert.match(excluded, /Excluído no sistema antigo/);
  assert.match(excluded, /Dinheiro recebido/);
  assert.match(excluded, /Cobrança em aberto/);
  assert.doesNotMatch(excluded, /excluido_no_antigo|dinheiro_recebido|cobranca_aberta/);
});

test("continuação: motivo legível de outra origem continua disponível", () => {
  const html = holdsHtml("iss-1", true, [issue({ sourceTable: "cidades", reason: "Confira a grafia no catálogo oficial." })]);
  assert.match(html, /Confira a grafia no catálogo oficial\./);
});

test("continuação: registro de veículo excluído apresenta situação no arquivo", () => {
  const record: LegacyArchiveRecord = { id: "rec-2", sourceTable: "veiculos", recordClass: "historical", periodState: "historical", businessDate: null, payloadSchemaVersion: "1", payload: { ve_apagado: "S" }, importedAt: "2026-11-01T12:00:00.000Z" };
  const html = renderToStaticMarkup(<LegacyArchiveDetail record={record} />);
  assert.match(html, /Excluído no sistema antigo/);
});

// =============================== F5 · T-15 — a janela real com a API sintética ===============================

type WireIssue = {
  id: string;
  archiveRecordId: string | null;
  importBatchId: string;
  sourceTable: string;
  issueCode: string;
  severity: string;
  state: string;
  reason: string;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
};

const ARCHIVE_RECORD_ID = "3f2b8c1e-9d4a-4e57-8f21-6c0a7b9d1e42";

const wireIssue = (over: Partial<WireIssue> = {}): WireIssue => ({
  id: "iss-a",
  archiveRecordId: null,
  importBatchId: "lote-9",
  sourceTable: "veiculos",
  issueCode: "DATE_IMPOSSIBLE",
  severity: "review",
  state: "open",
  reason: "data_saida_invalida",
  resolutionNote: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: "2026-11-01T12:00:00.000Z",
  ...over,
});

// A lista sintética tem UMA linha por motivo, mas o `summary` traz os totais reais do servidor (7, 2, 1, 1): se a tela
// contasse as linhas por conta própria, os números sairiam diferentes — é assim que o teste prova que os cartões
// consomem o resumo do servidor (D-007: nenhum número é fabricado nem somado na tela).
const ALL_HOLDS: readonly WireIssue[] = [
  wireIssue({ id: "iss-a", archiveRecordId: ARCHIVE_RECORD_ID, issueCode: "MONEY_UNEXPLAINED", severity: "blocking", reason: "excluido_no_antigo;dinheiro_recebido" }),
  wireIssue({ id: "iss-b", issueCode: "DATE_IMPOSSIBLE", reason: "data_saida_invalida" }),
  wireIssue({ id: "iss-c", sourceTable: "pessoas", issueCode: "PESSOA_SEM_NOME", severity: "blocking", state: "resolved", reason: "Pessoa sem nome na origem.", resolutionNote: "Corrigida na origem", resolvedAt: "2026-11-02T15:30:00.000Z" }),
  wireIssue({ id: "iss-d", issueCode: "CODIGO_NOVO_SEM_ROTULO", reason: "motivo_livre_nao_catalogado" }),
];

const BY_CODE_TOTAL = [
  { issueCode: "CODIGO_NOVO_SEM_ROTULO", count: 1 },
  { issueCode: "DATE_IMPOSSIBLE", count: 7 },
  { issueCode: "MONEY_UNEXPLAINED", count: 2 },
  { issueCode: "PESSOA_SEM_NOME", count: 1 },
];

const LAST_LOAD = { batchId: "lote-9", processes: 1234, waiting: 3707, excluded: 346 };

// O registro do arquivo como o DTO do servidor devolve: `deletedInSource` é o FATO do servidor; o payload NÃO traz
// `ve_apagado` — se o rótulo "Excluído no sistema antigo" aparecer, ele veio do DTO, nunca de interpretação na tela.
const ARCHIVE_RECORD = {
  id: ARCHIVE_RECORD_ID,
  deletedInSource: true,
  sourceTable: "veiculos",
  recordClass: "historical",
  periodState: "historical",
  businessDate: null,
  payloadSchemaVersion: "veiculos@2",
  payload: { ve_veic_placa: "ABC1D23", ve_status: "9" },
  importedAt: "2026-11-01T12:00:00.000Z",
};

type Call = { readonly method: string; readonly url: string };
const calls: Call[] = [];
let extraHolds: readonly WireIssue[] = [];
let summaryMode: "completo" | "sem-resumo" | "sem-carga" = "completo";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function summaryFor(issueCode: string | null) {
  const byCode = issueCode ? BY_CODE_TOTAL.filter((group) => group.issueCode === issueCode) : BY_CODE_TOTAL;
  const total = byCode.reduce((sum, group) => sum + group.count, 0);
  return { total, byCode, unidentifiedVehicles: 4, lastLoad: summaryMode === "sem-carga" ? null : LAST_LOAD };
}

let newlyImportedLog: LegacyArchiveRecord | null = null;
const archiveLogs: readonly LegacyArchiveRecord[] = Array.from({ length: 26 }, (_, index) => ({
  id: "acesso-" + index,
  sourceTable: "log",
  recordClass: "historical",
  periodState: "closed",
  businessDate: "2026-11-01T12:00:00.000Z",
  payloadSchemaVersion: "log@1",
  payload: { lg_hist: index === 25 ? "Conferência da segunda página" : "Consulta de rotina" },
  importedAt: "2026-11-01T12:00:00.000Z",
}));

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ method: init?.method ?? "GET", url });
  if (url.includes("/legacy-import/issues")) {
    const issueCode = new URL(url, "http://servidor").searchParams.get("issue_code");
    const holds = [...ALL_HOLDS, ...extraHolds];
    const rows = issueCode ? holds.filter((hold) => hold.issueCode === issueCode) : holds;
    // O servidor só inclui `summary` para ator de alcance organizacional (service.listWithSummary); sem ele, a chave
    // nem vem na resposta — é o caso "sem-resumo".
    return json(200, summaryMode === "sem-resumo" ? { data: rows } : { data: rows, summary: summaryFor(issueCode) });
  }
  if (url.includes("/legacy-archive/records?")) {
    const params = new URL(url, "http://servidor").searchParams;
    assert.equal(params.get("screen"), "access_log");
    assert.equal(params.get("source_table"), "log");
    const term = params.get("q");
    const records = newlyImportedLog ? [newlyImportedLog, ...archiveLogs] : archiveLogs;
    const matches = records.filter((record) => !term || String(record.payload.lg_hist).includes(term));
    const offset = Number(params.get("cursor") ?? 0);
    const limit = Number(params.get("limit"));
    return json(200, {
      data: matches.slice(offset, offset + limit),
      meta: { total: matches.length, next_cursor: matches.length > offset + limit ? String(offset + limit) : null },
    });
  }
  if (url.includes("/legacy-archive/records/")) {
    const recordId = decodeURIComponent(url.split("/legacy-archive/records/")[1]!.split("?")[0]!);
    if (recordId === ARCHIVE_RECORD_ID) return json(200, { data: ARCHIVE_RECORD });
    return json(404, { error: { code: "NOT_FOUND", reason: "record_not_found", message: "Recurso não encontrado." } });
  }
  throw new Error(`rota não prevista no stub de fetch: ${url}`);
}) as typeof fetch;

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const FULL_PERMISSIONS = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve", "legacy_archive:read", "legacy_archive:read_yard"];

type Mounted = { readonly container: MiniDomElement; readonly html: () => string; readonly unmount: () => Promise<void> };

async function mountPage(permissions: readonly string[] = FULL_PERMISSIONS, backendRoles = ["tenant_admin"], page: React.ReactNode = h(LegacyHoldsPage)): Promise<Mounted> {
  dom.storage.clear();
  dom.intervals.length = 0;
  calls.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [], backendRoles } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Pátio Sul",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Administrador",
      permissions: [...permissions],
      enabledModules: ["legacy-import"],
      scope: "tenant",
    }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, page))) as never);
  });
  await settle();
  return {
    container,
    html: () => serialize(container),
    unmount: async () => {
      await act(async () => root.unmount());
    },
  };
}

const byText = (root: MiniDomElement, tag: string, needle: string) =>
  elements(root, (el) => el.localName === tag && text(el).includes(needle));

async function click(root: MiniDomElement, tag: string, needle: string): Promise<MiniDomElement> {
  const found = byText(root, tag, needle);
  assert.ok(found.length > 0, `elemento <${tag}> com "${needle}" não encontrado`);
  const target = found[found.length - 1]!;
  const props = propsOf(target);
  const handler = props.onClick as ((event: unknown) => void) | undefined;
  assert.ok(typeof handler === "function", `<${tag}> com "${needle}" não tem onClick`);
  await act(async () => {
    handler({ preventDefault() {}, stopPropagation() {}, currentTarget: target, target });
  });
  await settle();
  return target;
}

test("Acervo: a busca lateral encontra acesso da segunda página e aplica o termo à lista e ao total", async () => {
  const app = await mountPage([...FULL_PERMISSIONS, "legacy_archive:read_access_log"], ["tenant_admin"],
    <MemoryRouter><LegacyArchivePage fixedScreen="access_log" /></MemoryRouter>);
  try {
    assert.match(app.html(), /1–25 de 26/);
    assert.doesNotMatch(app.html(), /data-row-key="acesso-25"/);
    const term = "Conferência da segunda página";
    const results = await findPaletteItems(term);
    assert.deepEqual(results.map(({ id }) => id), ["acesso-25"]);
    await act(async () => results[0]!.open());
    await settle();
    const rows = elements(app.container, (el) => el.hasAttribute("data-row-key"));
    assert.deepEqual(rows.map((row) => row.getAttribute("data-row-key")), ["acesso-25"]);
    assert.equal(rows[0]?.getAttribute("aria-expanded"), "true");
    assert.match(app.html(), /1–1 de 1/);
    const queries = calls.filter(({ url }) => url.includes("/legacy-archive/records?"))
      .map(({ url }) => new URL(url, "http://servidor").searchParams);
    assert.deepEqual(queries.map((params) => params.get("q")), [null, term, term]);
    assert.ok(queries.every((params) => !params.has("cursor")));
    await click(app.container, "button", "Limpar busca");
    assert.match(app.html(), /1–25 de 26/);
  } finally {
    await app.unmount();
  }
});

test("Acervo: repetir o termo abre o registro recém-importado na primeira página filtrada", async () => {
  const app = await mountPage([...FULL_PERMISSIONS, "legacy_archive:read_access_log"], ["tenant_admin"],
    <MemoryRouter><LegacyArchivePage fixedScreen="access_log" /></MemoryRouter>);
  try {
    const term = "Conferência da segunda página";
    const initial = (await findPaletteItems(term)).find(({ id }) => id === "acesso-25");
    assert.ok(initial);
    await act(async () => initial.open());
    await settle();
    assert.match(app.html(), /1–1 de 1/);

    newlyImportedLog = { ...archiveLogs[25]!, id: "acesso-importado", businessDate: "2026-11-02T12:00:00.000Z" };
    const result = (await findPaletteItems(term)).find(({ id }) => id === "acesso-importado");
    assert.ok(result, "a busca do servidor já encontrou o registro importado");
    await act(async () => result.open());
    await settle();

    const opened = elements(app.container, (row) => row.getAttribute("aria-expanded") === "true" && row.hasAttribute("data-row-key"));
    assert.deepEqual(opened.map((row) => row.getAttribute("data-row-key")), ["acesso-importado"]);
    assert.match(app.html(), /1–2 de 2/);
  } finally {
    newlyImportedLog = null;
    await app.unmount();
  }
});

/** Os motivos e os números da última carga ficam no painel que o botão "Filtrar" abre. */
const reasonSelect = (root: MiniDomElement) =>
  elements(root, (el) => el.localName === "label" && text(el).trim().startsWith("Motivo")).flatMap((label) => elements(label, (el) => el.localName === "select"))[0];
async function pickReason(root: MiniDomElement, value: string) {
  const select = reasonSelect(root);
  assert.ok(select, "o filtro de motivo não está na tela");
  await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value } }));
  await settle();
}

test("M05-05 F4: acoes E02 seguem a permissao de conciliacao da sessao", async () => {
  summaryMode = "completo";
  extraHolds = [wireIssue({ id: "iss-e02", sourceTable: "patio_split", issueCode: "M05_E02", severity: "info" })];
  try {
    const scenarios = [
      { permissions: FULL_PERMISSIONS, roles: ["tenant_admin"], allowed: false },
      { permissions: [...FULL_PERMISSIONS, "payouts:reconcile"], roles: ["finance"], allowed: true },
      { permissions: [...FULL_PERMISSIONS, "payouts:reconcile"], roles: ["platform_admin"], allowed: false },
    ];
    for (const { permissions, roles, allowed } of scenarios) {
      const page = await mountPage(permissions, roles);
      try {
        await click(page.container, "tr", "Recebedor de teste");
        assert.equal(byText(page.container, "button", "Resolver").length, Number(allowed), roles.join(","));
        assert.equal(byText(page.container, "button", "Aceitar no arquivo").length, Number(allowed), roles.join(","));
      } finally {
        await page.unmount();
      }
    }
  } finally {
    extraHolds = [];
  }
});

test("area de espera: contagem por motivo e rotulo de excluido", async () => {
  summaryMode = "completo";
  const page = await mountPage();
  try {
    await click(page.container, "button", "Filtrar");
    const html = page.html();
    // (1) contagem por motivo: as opções mostram os totais do summary (7/2/1/1), nunca a contagem das linhas (1/1/1/1).
    assert.match(html, /Data impossível/);
    assert.match(html, /Valor sem explicação/);
    assert.match(html, /Pessoa sem nome/);
    assert.ok(text(reasonSelect(page.container)!).includes("Data impossível (7)"), "a contagem 7 do summary não apareceu nas opções");
    assert.ok(text(reasonSelect(page.container)!).includes("(2)"), "a contagem 2 do summary não apareceu nas opções");
    // (2) motivo em português e motivo desconhecido sem código: o código sem rótulo cai em "Outra ocorrência".
    assert.match(html, /Outra ocorrência/);
    assert.doesNotMatch(text(page.container), /CODIGO_NOVO_SEM_ROTULO/);
    assert.doesNotMatch(text(page.container), /MONEY_UNEXPLAINED|DATE_IMPOSSIBLE|PESSOA_SEM_NOME/);
    assert.doesNotMatch(html, /motivo_livre_nao_catalogado|data_saida_invalida/);
    // (3) números da última carga, todos do summary.
    assert.match(html, /1234/);
    assert.match(html, /3707/);
    assert.match(html, /346/);

    // (4) o motivo filtra NO SERVIDOR: a escolha refaz a lista com issue_code na query.
    await pickReason(page.container, "DATE_IMPOSSIBLE");
    const filtered = calls.filter((call) => call.url.includes("issue_code=DATE_IMPOSSIBLE"));
    assert.ok(filtered.length > 0, `a escolha do motivo não filtrou no servidor: ${calls.map((call) => call.url).join(" | ")}`);
    const filteredHtml = page.html();
    const filteredRows = elements(page.container, (el) => el.localName === "tr" && el.hasAttribute("aria-expanded"));
    assert.equal(filteredRows.length, 1, `a lista filtrada não ficou só com o motivo escolhido: ${filteredRows.length} linhas`);
    assert.doesNotMatch(filteredHtml, /Valor sem explicação/); // a opção e a linha de outro motivo saíram
    assert.equal(byText(page.container, "button", "Filtrar (1)").length, 1, "o botão não mostra que há filtro ativo");

    // (5) "Todos" limpa o filtro e a lista volta.
    await pickReason(page.container, "");
    const urls = calls.map((call) => call.url);
    assert.ok(urls[urls.length - 1]!.includes("/legacy-import/issues"), "a limpeza do filtro não voltou ao servidor");
    assert.ok(!urls[urls.length - 1]!.includes("issue_code="), "a limpeza do filtro ainda levou issue_code");
    assert.match(page.html(), /Valor sem explicação/);

    // (6) vínculo "Abrir no arquivo" pelo ID opaco: o detalhe da pendência com archiveRecordId oferece o vínculo.
    await click(page.container, "tr", "Valor sem explicação");
    assert.match(page.html(), /Abrir no arquivo/);
    await click(page.container, "button", "Abrir no arquivo");
    const archiveCall = calls.find((call) => call.url.includes(`/legacy-archive/records/${ARCHIVE_RECORD_ID}`));
    assert.ok(archiveCall, `o vínculo não buscou o registro pelo ID opaco: ${calls.map((call) => call.url).join(" | ")}`);
    assert.ok(archiveCall!.url.includes("source_table=veiculos"), "a leitura do arquivo não levou a origem");
    assert.ok(!archiveCall!.url.includes("ABC1D23") && !archiveCall!.url.includes("placa"), "o vínculo não pode usar placa nem chave antiga");
    // (7) rótulo de excluído no arquivo: vem do `deletedInSource` do servidor (o payload não tem ve_apagado).
    const withArchive = page.html();
    assert.match(withArchive, /Registro no arquivo/);
    assert.match(withArchive, /Situação do registro/);
    assert.match(withArchive, /Excluído no sistema antigo/);
    assert.doesNotMatch(withArchive, /ve_apagado/);
    assert.ok(!withArchive.includes(ARCHIVE_RECORD_ID), "o identificador interno do registro não vai à tela");

    // (8) ausência de vínculo quando o fato está indisponível: archiveRecordId nulo não oferece "Abrir no arquivo".
    const fechar = elements(page.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Fechar");
    assert.ok(fechar.length > 0, "a janela do arquivo não tem o botão de fechar");
    await act(async () => {
      (propsOf(fechar[0]!).onClick as (event: unknown) => void)({});
    });
    await settle();
    await click(page.container, "tr", "Data impossível");
    const expandedRow = elements(page.container, (el) => el.localName === "tr" && el.getAttribute("aria-expanded") === "true");
    assert.equal(expandedRow.length, 1, "um detalhe por vez");
    const afterB = page.html();
    assert.match(afterB, /Criada em/, "o detalhe da linha sem archiveRecordId não abriu");
    // A janela do arquivo fechou e a linha sem o fato (archiveRecordId nulo) não oferece o vínculo em lugar algum.
    assert.doesNotMatch(afterB, /Registro no arquivo/);
    assert.doesNotMatch(afterB, /Abrir no arquivo/, "a linha sem archiveRecordId oferece o vínculo");
  } finally {
    await page.unmount();
  }
});

test("T-15: sem o summary do servidor, a tela não inventa cartões nem números", async () => {
  summaryMode = "sem-resumo";
  const page = await mountPage();
  try {
    const html = page.html();
    // A lista continua honesta (as linhas existem), mas nenhum total aparece: o ator com recorte não recebe summary.
    assert.match(html, /Valor sem explicação/);
    assert.doesNotMatch(html, /1234|3707|346/);
    assert.equal(byText(page.container, "button", "Filtrar").length, 0, "sem summary não há filtro de motivo");
  } finally {
    await page.unmount();
  }
});

test("T-15: lastLoad nulo aparece indisponível, sem número fabricado", async () => {
  summaryMode = "sem-carga";
  const page = await mountPage();
  try {
    await click(page.container, "button", "Filtrar");
    const html = page.html();
    // Os motivos seguem (byCode existe), mas os números da última carga não: lastLoad null = indisponível.
    assert.equal(elements(reasonSelect(page.container)!, (el) => el.localName === "option").length, 5, "quatro motivos e a opção Todos");
    assert.doesNotMatch(html, /1234|3707|346/);
    assert.match(html, /Em processo<\/dt><dd[^>]*>—/);
  } finally {
    await page.unmount();
  }
});

test("T-15: sem a leitura do arquivo autorizada, o vínculo não aparece", async () => {
  summaryMode = "completo";
  const page = await mountPage(["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"]);
  try {
    await click(page.container, "tr", "Valor sem explicação");
    assert.match(page.html(), /Motivo/); // o detalhe abriu
    assert.doesNotMatch(page.html(), /Abrir no arquivo/); // mas sem leitura do arquivo o vínculo não existe
  } finally {
    await page.unmount();
  }
});
