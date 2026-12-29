import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M07-06 (06b) — abrir e imprimir a nota: no painel REAL da ficha e na lista REAL de Processos. T-12: pela coluna
// "Nota fiscal", só com nota que abre, e o arquivo vem do servidor (nenhum endereço). T-13: serviço com nota imprime,
// serviço sem nota emite, nunca os dois. T-14: recusas, quedas e troca de situação não deixam documento errado nem aba vazia.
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
const { NfseProcessPanel } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { PROCESS_LIST_SCREEN_KEY } = await import("../src/modules/patios/processes/processes.list");
const { columnPrefsStorageKey, writeScreenColumns } = await import("../src/components/dense-list");
const { FISCAL_DOCUMENT_STATUSES } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.types");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-fiscal";
const READ = ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
const ISSUE = [...READ, "fiscal_documents:issue", "screen:patios:processo:nfse"];

// --- O navegador do teste: abas abertas, arquivos criados e downloads -------------------------------------------------
type Tab = { url: string | null; closed: boolean; openedWith: unknown[] };
const tabs: Tab[] = [];
const blobs: Blob[] = [];
const downloads: { href: string; name: string }[] = [];
let blockPopups = false;
(dom.win as unknown as { open: unknown }).open = (...openedWith: unknown[]) => {
  if (blockPopups) return null;
  const tab: Tab = { url: null, closed: false, openedWith };
  tabs.push(tab);
  return {
    opener: {},
    document: { title: "", body: { textContent: "" } },
    get closed() { return tab.closed; },
    close: () => void (tab.closed = true),
    location: { replace: (url: string) => void (tab.url = url) },
  };
};
URL.createObjectURL = ((blob: Blob) => `blob:nota-${blobs.push(blob)}`) as typeof URL.createObjectURL;
URL.revokeObjectURL = () => undefined;
const createElement = dom.doc.createElement.bind(dom.doc);
dom.doc.createElement = ((name: string) => {
  const el = createElement(name);
  if (name === "a") Object.assign(el, { click() { const a = el as unknown as { href: string; download: string }; downloads.push({ href: a.href, name: a.download }); }, remove() { dom.doc.body.removeChild(el); } });
  return el;
}) as typeof dom.doc.createElement;

// --- O servidor do teste ----------------------------------------------------------------------------------------------
type Status = (typeof FISCAL_DOCUMENT_STATUSES)[number];
type ServerDoc = { id: string; chargeId: string; status: Status; number: string | null };
const PDF = "%PDF-1.7 nota oficial";
let docs: ServerDoc[] = [];
let pdf: () => Response | Promise<Response>;
let listFails = false;
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "FISCAL", reason, message: "x" } });
const pdfOk = () => new Response(PDF, { status: 200, headers: { "content-type": "application/pdf" } });

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const menuResponse = fixtureMenuResponse(input);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push(url);
    const { pathname } = new URL(`http://x${url}`);
    if (pathname === "/fiscal/documents") {
      if (listFails) return json(500, { error: { code: "INTERNAL", message: "x" } });
      return json(200, {
        data: {
          items: docs.map((d) => ({ ...d, processId: "proc-1", yardId: "yard-1", documentType: "NFSE", isStuck: false, totalAmount: "250.00", currency: "BRL", recipientRole: "OWNER", issuedAt: "2026-12-19T12:00:00.000Z" })),
          summary: { total: docs.length, byStatus: Object.fromEntries(FISCAL_DOCUMENT_STATUSES.map((s) => [s, docs.filter((d) => d.status === s).length])), stuck: 0, totalAmount: "250.00" },
          pagination: { page: 1, pageSize: 100, totalItems: docs.length, totalPages: 1 },
        },
      });
    }
    if (pathname === "/fiscal/process-summaries") {
      return json(200, { data: docs.length ? [{ processId: "proc-1", documentTypes: ["NFSE"], canOpen: docs.some((d) => ["CONFIRMED", "CANCELLED"].includes(d.status)) }] : [] });
    }
    if (pathname.endsWith("/nfse/pdf")) return pdf();
    if (pathname.endsWith("/nfse/eligibility")) return json(200, { data: { status: "ready", canManageSelectedYard: false } });
    if (pathname === "/impound-processes") return json(200, { data: { items: [listRow], pagination: { total: 1, limit: 25, offset: 0 } } });
    return json(200, { data: { items: [] } });
  }) as typeof fetch;
}

// Liberado: a própria linha traz o estado e as contagens das notas.
const RELEASED_ROW = { id: "proc-1", status: "RELEASED", vehiclePlate: "ZZZ9Z99", nfse: { worst: "confirmed", withNote: 1, confirmed: 1, withNoteAmount: "987.00", lines: [] } };
// Fora de liberado a linha não traz o resumo: quem fala é o indicador de nota do processo.
const IN_YARD_ROW = { id: "proc-1", status: "IN_CUSTODY", vehiclePlate: "ZZZ9Z99" };
let listRow: object = RELEASED_ROW;
const rowNote = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-nota-da-linha")).map((el) => text(el));

function reset(initial: ServerDoc[]) {
  listRow = RELEASED_ROW;
  docs = initial;
  pdf = pdfOk;
  listFails = false;
  blockPopups = false;
  for (const list of [tabs, blobs, downloads, calls]) list.length = 0;
}

async function mount(child: React.ReactElement, permissions: readonly string[], columns: readonly string[] = ["status", "fiscal"]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance", "patios"], scope: "tenant" }));
  writeScreenColumns(columnPrefsStorageKey(TENANT_ID, mockSession.user.id), PROCESS_LIST_SCREEN_KEY, [...columns]);
  installFetch();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, child))))));
  await settle();
  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  };
  return { container, unmount };
}

const buttons = (root: MiniDomNode, pattern: RegExp) => elements(root, (el) => el.localName === "button" && pattern.test(text(el).trim()));
const printButtons = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-imprimir-nota"));
const notice = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-impressao-aviso")).map((el) => text(el)).join(" | ");
async function click(el: MiniDomElement | undefined, wait = true) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => void (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  if (wait) await settle();
}

const line = (id: string) => ({ id, kindLabel: "Remoção", description: null, serviceCatalogName: `Serviço ${id}`, periodSeq: null, totalAmount: "250.00", settledAt: "2026-12-19T10:00:00.000Z" });
const panel = (charges: readonly string[], appearance: "A" | "B" | "C" = "A") => h(NfseProcessPanel, { processId: "proc-1", released: true, lines: charges.map(line), appearance });
const row = (root: MiniDomNode, key: string) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === key)[0];
const OK: ServerDoc = { id: "doc-ok", chargeId: "c1", status: "CONFIRMED", number: "2026/77" };

test("T-13: com nota imprime, sem nota emite, nunca os dois; em andamento, nenhum dos dois (3 aparências)", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    for (const status of [null, ...FISCAL_DOCUMENT_STATUSES]) {
      reset(status ? [{ ...OK, status }] : []);
      const { container, unmount } = await mount(panel(["c1"], appearance), ISSUE);
      try {
        await click(row(container, "c1"));
        const prints = printButtons(container).map((el) => text(el).trim());
        const detail = elements(container, (el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-content"))[0]!;
        const canIssueHere = buttons(detail, /^(Emitir esta nota|Emitir de novo)$/).length > 0 || /Marque este serviço/.test(text(detail));
        const expected = status === "CONFIRMED" ? ["Imprimir"] : status === "CANCELLED" ? ["Imprimir nota cancelada"] : [];
        assert.deepEqual(prints, expected, `${appearance}/${status}`);
        // Só a cancelada tem os dois gestos: ela imprime como cancelada e "Emitir de novo" cria OUTRA nota.
        assert.equal(canIssueHere, status === null || status === "REJECTED" || status === "CANCELLED", `${appearance}/${status}`);
      } finally {
        await unmount();
      }
    }
  }
});

test("T-12: imprimir pede os bytes ao servidor e abre numa nova aba, sem endereço nenhum da nota", async () => {
  reset([OK]);
  const { container, unmount } = await mount(panel(["c1"]), READ);
  try {
    await click(row(container, "c1"));
    await click(printButtons(container)[0]);
    assert.equal(calls.filter((url) => url === "/impound-processes/proc-1/charges/c1/nfse/pdf").length, 1);
    assert.deepEqual(tabs, [{ url: "blob:nota-1", closed: false, openedWith: ["", "_blank"] }], "a aba nasce vazia e só recebe o arquivo local");
    assert.equal(await blobs[0]!.text(), PDF, "bytes do servidor, sem alteração");
    assert.equal(blobs[0]!.type, "application/pdf");
    assert.equal(notice(container), "");
    assert.equal(downloads.length, 0);
  } finally {
    await unmount();
  }
});

test("T-12: aba bloqueada → a nota cancelada é baixada com o nome de cancelada", async () => {
  reset([{ ...OK, status: "CANCELLED" }]);
  blockPopups = true;
  const { container, unmount } = await mount(panel(["c1"]), READ);
  try {
    await click(row(container, "c1"));
    await click(printButtons(container)[0]);
    assert.deepEqual(downloads, [{ href: "blob:nota-1", name: "nota-fiscal-2026-77-cancelada.pdf" }]);
    assert.match(notice(container), /bloqueou a nova aba/);
  } finally {
    await unmount();
  }
});

test("T-14: recusa, queda ou resposta que não é PDF fecham a aba e dizem o motivo; nada é aberto", async () => {
  const cases: readonly [string, () => Response | Promise<Response>, RegExp][] = [
    ["409 situação", () => refusal(409, "document_not_printable"), /não pode ser impressa na situação/],
    ["409 sem arquivo", () => refusal(409, "document_not_available"), /ainda não está disponível/],
    ["503 desligado", () => refusal(503, "issuer_closed"), /desligada no momento/],
    ["503 fora do ar", () => refusal(503, "issuer_unavailable"), /não chegou agora/],
    ["404 fora do alcance", () => refusal(404, "document_not_found"), /não foi encontrada/],
    ["403", () => refusal(403, "permission_denied"), /perfil não pode abrir/],
    ["rede", () => Promise.reject(new TypeError("fetch failed")), /Não foi possível abrir a nota/],
    ["página em vez de PDF", () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }), /Não foi possível abrir a nota/],
    ["arquivo vazio", () => new Response("", { status: 200, headers: { "content-type": "application/pdf" } }), /Não foi possível abrir a nota/],
  ];
  for (const [name, response, expected] of cases) {
    reset([OK]);
    pdf = response;
    const { container, unmount } = await mount(panel(["c1"]), READ);
    try {
      await click(row(container, "c1"));
      await click(printButtons(container)[0]);
      assert.match(notice(container), expected, name);
      assert.deepEqual(tabs.map((tab) => [tab.url, tab.closed]), [[null, true]], `${name}: a aba de espera fecha`);
      assert.equal(blobs.length + downloads.length, 0, name);
      assert.equal(propsOf(printButtons(container)[0]!).disabled, false, `${name}: dá para tentar de novo`);
    } finally {
      await unmount();
    }
  }
});

test("T-14: a nota mudou enquanto era aberta (cancelada ou emitida de novo) → nada é mostrado como se fosse a clicada", async () => {
  const changes: readonly [string, () => void, RegExp][] = [
    ["cancelada", () => void (docs = [{ ...OK, status: "CANCELLED" }]), /mudou enquanto era aberta/],
    ["outra nota no serviço", () => void (docs = [{ ...OK, id: "doc-novo", number: "2026/78" }, { ...OK, status: "CANCELLED" }]), /mudou enquanto era aberta/],
    ["outra nota ainda em envio", () => void (docs = [{ ...OK, id: "doc-novo", status: "PROCESSING", number: null }, { ...OK, status: "CANCELLED" }]), /mudou enquanto era aberta/],
    ["releitura caiu", () => void (listFails = true), /Não deu para conferir/],
  ];
  for (const [name, change, expected] of changes) {
    reset([OK]);
    pdf = () => {
      change();
      return pdfOk();
    };
    const { container, unmount } = await mount(panel(["c1"]), READ);
    try {
      await click(row(container, "c1"));
      await click(printButtons(container)[0]);
      assert.deepEqual(tabs.map((tab) => [tab.url, tab.closed]), [[null, true]], name);
      assert.equal(blobs.length, 0, name);
      assert.match(notice(container), expected, name);
    } finally {
      await unmount();
    }
  }
});

test("T-14: sair da tela com o pedido no ar descarta o arquivo; clicar duas vezes pede uma vez só", async () => {
  reset([OK]);
  let release: (response: Response) => void = () => undefined;
  pdf = () => new Promise<Response>((resolve) => (release = resolve));
  const { container, unmount } = await mount(panel(["c1"]), READ);
  try {
    await click(row(container, "c1"));
    const button = printButtons(container)[0]!;
    await click(button, false);
    await click(button);
    assert.equal(calls.filter((url) => url.endsWith("/nfse/pdf")).length, 1);
    assert.equal(tabs.length, 1);
    await unmount();
    release(pdfOk());
    await settle();
    assert.deepEqual(tabs.map((tab) => [tab.url, tab.closed]), [[null, true]]);
    assert.equal(blobs.length, 0);
  } finally {
    await unmount();
  }
});

test("T-12: pela coluna da lista, a linha não ganha botão; o detalhe mostra cada nota e só a que abre imprime", async () => {
  reset([OK, { id: "doc-2", chargeId: "c2", status: "PROCESSING", number: null }, { id: "doc-3", chargeId: "c3", status: "CANCELLED", number: "2026/70" }]);
  listRow = IN_YARD_ROW;
  const { container, unmount } = await mount(h(ProcessosPage), [...READ, "impound:read"]);
  try {
    assert.match(text(container), /Nota disponível/);
    assert.equal(printButtons(container).length, 0, "nenhum botão de nota na linha");
    assert.equal(calls.filter((url) => url.startsWith("/fiscal/documents")).length, 0, "as notas só são lidas ao abrir a linha");
    await click(row(container, "proc-1"));
    assert.deepEqual(printButtons(container).map((el) => [el.getAttribute("data-imprimir-nota"), text(el).trim()]), [["doc-ok", "Imprimir"], ["doc-3", "Imprimir nota cancelada"]]);
    await click(printButtons(container)[1]);
    assert.ok(calls.includes("/impound-processes/proc-1/charges/c3/nfse/pdf"));
    assert.deepEqual(tabs.map((tab) => tab.url), ["blob:nota-1"]);
  } finally {
    await unmount();
  }
});

test("T-12: no liberado, a célula mostra o estado e a contagem vindos da própria linha", async () => {
  reset([OK]);
  const { container, unmount } = await mount(h(ProcessosPage), [...READ, "impound:read"]);
  try {
    assert.deepEqual(rowNote(container), ["Emitida1/1"]);
    assert.equal(printButtons(container).length, 0, "nenhum botão de nota na linha");
    assert.equal(calls.filter((url) => url.startsWith("/fiscal/documents")).length, 0);
  } finally {
    await unmount();
  }
});

test("T-14: sem a permissão de ler notas, a lista não mostra a coluna nem as notas e não pede nada", async () => {
  reset([OK]);
  const { container, unmount } = await mount(h(ProcessosPage), ["impound:read"]);
  try {
    await click(row(container, "proc-1"));
    assert.doesNotMatch(text(container), /Nota disponível|Notas fiscais/);
    assert.equal(calls.filter((url) => url.includes("fiscal")).length, 0);
  } finally {
    await unmount();
  }
});

test("sem a tela fiscal, a lista mantém o resumo sem consultar documentos", async () => {
  reset([OK]);
  listRow = IN_YARD_ROW;
  const permissions = ["impound:read", "fiscal_documents:read"];
  const list = await mount(h(ProcessosPage), permissions);
  try {
    assert.match(text(list.container), /Nota disponível/);
    await click(row(list.container, "proc-1"));
    assert.equal(calls.filter((url) => url.startsWith("/fiscal/documents")).length, 0);
    assert.equal(list.container.querySelector("[data-notas-da-linha]"), null);
  } finally {
    await list.unmount();
  }
});

test("sem a tela fiscal, o dossiê não consulta documentos nem oferece impressão", async () => {
  reset([OK]);
  const dossier = await mount(panel(["c1"]), ["impound:read", "fiscal_documents:read"]);
  try {
    assert.equal(calls.filter((url) => url.startsWith("/fiscal/documents")).length, 0);
    assert.equal(printButtons(dossier.container).length, 0);
  } finally {
    await dossier.unmount();
  }
});

test("a coluna e o valor \"Valor com nota\" só aparecem a quem lê documentos fiscais", async () => {
  for (const [permissions, visible] of [[["impound:read", "fiscal_documents:read"], true], [["impound:read"], false]] as const) {
    reset([]);
    const list = await mount(h(ProcessosPage), permissions, ["status", "fiscalAmount"]);
    try {
      assert.match(text(list.container), /ZZZ9Z99/, "a lista carregou");
      assert.equal(/Valor com nota/.test(text(list.container)), visible);
      assert.equal(/987,00/.test(text(list.container)), visible);
    } finally {
      await list.unmount();
    }
  }
});
