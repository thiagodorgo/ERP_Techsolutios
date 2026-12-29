import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-NFSE-TELA (F5) — atualizar a situação, cancelar, arquivar e emitir de novo, na tela REAL ("Documentos fiscais") e no
// painel REAL da ficha. O "servidor" do teste guarda o estado das notas e muda com as ações, para a releitura (detalhe e
// lista) mostrar o que o servidor tem. [CA-52] cada botão só com a `capability` do servidor, lida do detalhe. [CA-53] a
// frase segue a situação devolvida; motivo vazio não envia; nova tentativa reusa a chave; a tela relê o servidor; queda
// de rede ou 5xx é resultado DESCONHECIDO (relê antes de dizer). [CA-54] nota cancelada NUNCA entra no lote: só se emite de
// novo na própria linha, uma por vez, nas três aparências. [CA-55] nada de "continua emitida" sem reler o servidor, e o
// motivo trava depois do primeiro envio.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useNavigate } = await import("react-router-dom");
const { FiscalDocumentsPage } = await import("../src/modules/finance/pages/InvoicesPage");
const { NfseProcessPanel } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
const { appearanceStorageKey, writeScreenAppearance } = await import("../src/modules/appearance");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { buildNfseRows } = await import("../src/modules/finance/fiscal-documents/nfse-process-rows");
const { FISCAL_DOCUMENT_STATUSES } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.types");
const { fiscalDocumentsPath } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.service");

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

const TENANT_ID = "org-fiscal";
const READ = ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
const ISSUE = [...READ, "fiscal_documents:issue", "screen:patios:processo:nfse"];

// ---------------------------------------------------------------------------------------------------------------------
// O servidor do teste.

type Status = (typeof FISCAL_DOCUMENT_STATUSES)[number];
type Caps = { canRefresh: boolean; canCancel: boolean; canArchive: boolean };
type ServerDoc = {
  id: string;
  processId: string;
  chargeId: string;
  status: Status;
  totalAmount: string;
  number: string | null;
  cancelReason: string | null;
  archivedAt: string | null;
};

const NO_CAPS: Caps = { canRefresh: false, canCancel: false, canArchive: false };
let docs: ServerDoc[] = [];
let caps: Record<string, Caps | undefined> = {};
/** Chave de idempotência → a nota que ela criou, como no servidor: repetir a chave devolve a mesma nota. */
let issuedByKey = new Map<string, string>();
let issuedCount = 0;
type Call = { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null };
type Override = (call: Call) => Response | Promise<Response> | null;
const calls: Call[] = [];
let override: Override | undefined;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "FISCAL", reason, message: "x" } });

function serverDoc(over: Partial<ServerDoc> & { id: string }): ServerDoc {
  return { processId: "proc-1", chargeId: `chg-${over.id}`, status: "CONFIRMED", totalAmount: "250.00", number: null, cancelReason: null, archivedAt: null, ...over };
}

function resetServer(initial: ServerDoc[], initialCaps: Record<string, Caps | undefined> = {}) {
  docs = initial.map((d) => ({ ...d }));
  caps = { ...initialCaps };
  issuedByKey = new Map();
  override = undefined;
}

const listItem = (d: ServerDoc) => ({
  id: d.id,
  processId: d.processId,
  chargeId: d.chargeId,
  yardId: "yard-1",
  documentType: "NFSE",
  status: d.status,
  isStuck: false,
  totalAmount: d.totalAmount,
  currency: "BRL",
  recipientRole: "OWNER",
  number: d.number,
  issuedAt: "2026-12-19T12:00:00.000Z",
});

function listBody(url: string) {
  const params = new URL(`http://x${url}`).searchParams;
  const archived = params.get("archived") === "true";
  const processId = params.get("processId");
  const status = params.get("status");
  const universe = docs.filter((d) => (archived ? d.archivedAt !== null : d.archivedAt === null) && (!processId || d.processId === processId));
  const byStatus = Object.fromEntries(FISCAL_DOCUMENT_STATUSES.map((s) => [s, universe.filter((d) => d.status === s).length]));
  const items = universe.filter((d) => !status || d.status === status);
  const cents = universe.reduce((sum, d) => sum + Math.round(Number(d.totalAmount) * 100), 0);
  return {
    data: {
      items: items.map(listItem),
      summary: { total: universe.length, byStatus, stuck: 0, totalAmount: `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}` },
      pagination: { page: 1, pageSize: 25, totalItems: items.length, totalPages: 1 },
    },
  };
}

function detailBody(d: ServerDoc) {
  const c = caps[d.id];
  return {
    data: {
      ...listItem(d),
      confirmedAt: d.status === "CONFIRMED" ? "2026-12-19T13:00:00.000Z" : null,
      cancelledAt: d.status === "CANCELLED" ? "2026-12-20T13:00:00.000Z" : null,
      rejectionMessage: d.status === "REJECTED" ? "Tomador sem CPF" : null,
      cancelReason: d.cancelReason,
      failureCode: null,
      archivedAt: d.archivedAt,
      ...(c ? { capabilities: c } : {}),
    },
  };
}

// A resposta de uma ação traz `capabilities` sempre falsas (como o servidor de verdade).
const actionBody = (d: ServerDoc) => ({ data: { ...detailBody(d).data, capabilities: NO_CAPS } });

/** A regra do servidor (`fiscal-document.repository.ts`): chave repetida devolve a nota; nota viva recusa; última cancelada pede `reissue`. */
function issueOnServer(processId: string, chargeId: string, body: Record<string, unknown>): Response {
  const key = String(body.client_action_id);
  const issued = (d: ServerDoc) => json(202, { data: { id: d.id, status: d.status, totalAmount: d.totalAmount, currency: "BRL", recipientRole: "OWNER" } });
  const known = docs.find((d) => d.id === issuedByKey.get(key));
  if (known) return issued(known);
  const latest = docs.find((d) => d.chargeId === chargeId && d.archivedAt === null);
  if (latest && !["REJECTED", "CANCELLED"].includes(latest.status)) return apiError(409, "document_exists");
  if (latest?.status === "CANCELLED" && body.reissue !== true) return apiError(409, "reissue_required");
  const created = serverDoc({ id: `doc-new-${++issuedCount}`, processId, chargeId, status: "DRAFT", totalAmount: "10.00" });
  docs = [created, ...docs];
  issuedByKey.set(key, created.id);
  return issued(created);
}

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call: Call = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
    calls.push(call);
    const custom = await override?.(call);
    if (custom) return custom;
    const path = new URL(`http://x${url}`).pathname;
    if (call.method === "GET" && path === "/fiscal/documents") return json(200, listBody(url));
    const one = /^\/fiscal\/documents\/([^/]+)$/.exec(path);
    if (call.method === "GET" && one) {
      const found = docs.find((d) => d.id === one[1]);
      return found ? json(200, detailBody(found)) : apiError(404, "not_found");
    }
    if (call.method === "GET" && path.endsWith("/nfse/eligibility")) {
      // A prévia: a chave já usada devolve a nota dela; sem ação desta chave, o serviço está pronto para emitir.
      const known = docs.find((d) => d.id === issuedByKey.get(new URL(`http://x${url}`).searchParams.get("clientActionId") ?? ""));
      return json(200, { data: known ? { status: "reserved", canManageSelectedYard: false, document: { id: known.id, status: known.status } } : { status: "ready", canManageSelectedYard: false } });
    }
    const emit = /^\/impound-processes\/([^/]+)\/charges\/([^/]+)\/nfse$/.exec(path);
    if (call.method === "POST" && emit) {
      return issueOnServer(emit[1]!, emit[2]!, call.body ?? {});
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance"], scope: "tenant" }),
  );
}

async function mount(child: React.ReactElement, permissions: readonly string[] = READ, initialEntry = "/finance/documentos-fiscais") {
  let navigate: (url: string) => void = () => { throw new Error("router ausente"); };
  function NavigationCapture() { navigate = useNavigate(); return null; }
  seed(permissions);
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [initialEntry] },
        h(NavigationCapture),
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), child)))),
    );
  });
  await settle();
  return {
    container,
    navigateNow: (url: string) => navigate(url),
    navigate: async (url: string) => { await act(async () => navigate(url)); await settle(); },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      override = undefined;
    },
  };
}

test("[CA-2] T-2: URL fiscal filtra, recarrega, muda e recusa parâmetros inválidos", async () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const path = (query: string) => `/finance/documentos-fiscais${query}`;
  const listCalls = () => calls.filter((c) => c.method === "GET" && c.url.startsWith("/fiscal/documents?"));
  resetServer([serverDoc({ id: "doc-a", processId: a }), serverDoc({ id: "doc-b", processId: b })]);
  for (let reload = 0; reload < 2; reload++) {
    const mounted = await mount(h(FiscalDocumentsPage), READ, path(`?processId=${a}`));
    try {
      assert.equal(new URL(`http://x${listCalls()[0]!.url}`).searchParams.get("processId"), a);
      assert.ok(row(mounted.container, "doc-a"));
      assert.equal(row(mounted.container, "doc-b"), undefined);
      let release: (() => void) | undefined;
      const blocked = new Promise<void>((resolve) => { release = resolve; });
      override = async (call) => {
        if (call.url.startsWith("/fiscal/documents?") && new URL(`http://x${call.url}`).searchParams.get("processId") === b) {
          await blocked;
          return json(200, listBody(call.url));
        }
        return null;
      };
      await act(async () => { mounted.navigateNow(path(`?processId=${b}`)); });
      assert.equal(row(mounted.container, "doc-a"), undefined, "contexto anterior não aparece durante a leitura");
      await act(async () => { release!(); });
      await settle();
      override = undefined;
      await mounted.navigate(path(`?processId=${a}`));
      for (const appearance of ["A", "B", "C"] as const) {
        await act(async () => { writeScreenAppearance(appearanceStorageKey(TENANT_ID, mockSession.user.id), "documentos-fiscais", appearance); });
        await mounted.navigate(path(`?processId=${b}`));
        const last = new URL(`http://x${listCalls().at(-1)!.url}`).searchParams;
        assert.equal(last.get("processId"), b);
        assert.equal(last.get("page"), "1");
        await mounted.navigate(path(`?processId=${a}`));
      }
      await mounted.navigate(path(`?processId=${b}`));
      assert.equal(new URL(`http://x${listCalls().at(-1)!.url}`).searchParams.get("processId"), b);
      assert.ok(row(mounted.container, "doc-b"));
      assert.equal(row(mounted.container, "doc-a"), undefined);
      for (const query of ["?processId=bad", "?processId=", `?processId=${a}&processId=${b}`]) {
        const count = listCalls().length;
        await mounted.navigate(path(query));
        assert.equal(listCalls().length, count);
        assert.match(text(mounted.container), /Não foi possível carregar as notas fiscais/);
      }
    } finally {
      await act(async () => { writeScreenAppearance(appearanceStorageKey(TENANT_ID, mockSession.user.id), "documentos-fiscais", "A"); });
      await mounted.unmount();
    }
  }
  const normal = await mount(h(FiscalDocumentsPage));
  try { assert.equal(new URL(`http://x${listCalls()[0]!.url}`).searchParams.has("processId"), false); }
  finally { await normal.unmount(); }
});

const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const buttons = (container: MiniDomNode, pattern: RegExp) => elements(container, (el) => el.localName === "button" && pattern.test(text(el).trim()));
const one = (container: MiniDomNode, pattern: RegExp) => {
  const found = buttons(container, pattern);
  assert.equal(found.length, 1, `esperava 1 botão ${pattern}, achei ${found.length}`);
  return found[0]!;
};

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function tick() {
  for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
  await settle();
}

async function typeInto(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  await act(async () => {
    (propsOf(el).onChange as (ev: unknown) => void)({ currentTarget: { value }, target: { value } });
  });
}

async function submitForm(form: MiniDomElement | undefined) {
  assert.ok(form, "formulário não encontrado");
  await act(async () => {
    (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}

const POSTS = (suffix: RegExp) => calls.filter((c) => c.method === "POST" && suffix.test(c.url));

// ---------------------------------------------------------------------------------------------------------------------
// [CA-52] / T-53 — cada botão só com a sua capability do servidor.

const ALL: Caps = { canRefresh: true, canCancel: true, canArchive: true };

async function openDetail(container: MiniDomNode, id: string) {
  await press(row(container, id));
}

test("[CA-52] T-53: cada botão aparece só com a sua capability do servidor; sem o campo, nenhum aparece", async () => {
  const cases: readonly { readonly caps: Caps | undefined; readonly expected: readonly string[] }[] = [
    { caps: ALL, expected: ["Atualizar situação", "Cancelar nota", "Arquivar"] },
    { caps: { ...NO_CAPS, canRefresh: true }, expected: ["Atualizar situação"] },
    { caps: { ...NO_CAPS, canCancel: true }, expected: ["Cancelar nota"] },
    { caps: { ...NO_CAPS, canArchive: true }, expected: ["Arquivar"] },
    { caps: NO_CAPS, expected: [] },
    { caps: undefined, expected: [] },
  ];
  for (const c of cases) {
    resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": c.caps });
    const { container, unmount } = await mount(h(FiscalDocumentsPage));
    try {
      await openDetail(container, "doc-ok");
      const shown = ["Atualizar situação", "Cancelar nota", "Arquivar"].filter((label) => buttons(container, new RegExp(`^${label}$`)).length > 0);
      assert.deepEqual(shown, c.expected, `capabilities ${JSON.stringify(c.caps)}`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-52] T-53: o filtro 'Arquivadas' vai ao servidor (archived=true), mostra o chip e sai num clique", async () => {
  assert.equal(fiscalDocumentsPath({ page: 1, pageSize: 25, archived: true }), "/fiscal/documents?page=1&pageSize=25&archived=true");
  assert.equal(fiscalDocumentsPath({ page: 1, pageSize: 25, archived: false }), "/fiscal/documents?page=1&pageSize=25", "sem o filtro, nada de archived na consulta");
  resetServer([serverDoc({ id: "doc-live", status: "REJECTED" }), serverDoc({ id: "doc-arq", status: "REJECTED", archivedAt: "2026-12-20T10:00:00.000Z" })]);
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    assert.ok(row(container, "doc-live") && !row(container, "doc-arq"), "arquivada fora da lista normal");
    await press(one(container, /^Arquivadas$/));
    assert.ok(calls.some((c) => c.url.startsWith("/fiscal/documents?") && c.url.includes("archived=true")), "o servidor foi consultado com archived=true");
    assert.ok(!row(container, "doc-live") && row(container, "doc-arq"), "só a arquivada aparece");
    assert.match(text(container), /Filtro: arquivadas/, "o chip aparece");
    await press(one(container, /^✕$/));
    assert.ok(row(container, "doc-live") && !row(container, "doc-arq"), "o chip sai num clique");
  } finally {
    await unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-53] T-54 — cancelar.

const cancelForm = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-janela") === "cancelar")[0];
const cancelResult = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-cancelamento-resultado")).map((el) => text(el)).join(" | ");
const reasonField = (container: MiniDomNode) => elements(cancelForm(container)!, (el) => el.localName === "textarea")[0];

async function openCancel(container: MiniDomNode, id = "doc-ok") {
  await openDetail(container, id);
  await press(one(container, /^Cancelar nota$/));
  assert.ok(cancelForm(container), "a janela de cancelar abriu");
}

test("[CA-53] T-54: a janela mostra número, valor e quem recebe; motivo vazio não envia", async () => {
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77", totalAmount: "250.00" })], { "doc-ok": ALL });
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    await openCancel(container);
    const form = text(cancelForm(container)!);
    assert.match(form, /nº 2026\/77/);
    assert.match(form, /R\$ 250,00/);
    assert.match(form, /Proprietário/);
    assert.match(form, /Motivo do cancelamento/);
    assert.equal(propsOf(reasonField(container)!).maxLength, 500, "até 500 caracteres");
    await submitForm(cancelForm(container));
    assert.equal(POSTS(/\/cancel$/).length, 0, "motivo vazio não envia");
    await typeInto(reasonField(container), "   ");
    await submitForm(cancelForm(container));
    assert.equal(POSTS(/\/cancel$/).length, 0, "motivo só de espaços também não");
    assert.match(text(cancelForm(container)!), /Informe o motivo do cancelamento/);
  } finally {
    await unmount();
  }
});

async function cancelWith(response: (d: ServerDoc) => Response, mutate?: (d: ServerDoc) => void) {
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/cancel")) {
      const d = docs.find((x) => x.id === "doc-ok")!;
      mutate?.(d);
      return response(d);
    }
    return null;
  };
  const mounted = await mount(h(FiscalDocumentsPage));
  await openCancel(mounted.container);
  await typeInto(reasonField(mounted.container), "  Valor lançado errado  ");
  await submitForm(cancelForm(mounted.container));
  return mounted;
}

test("[CA-53] T-54: a frase segue a situação DEVOLVIDA — em cancelamento, cancelada, recusada, sem resposta", async () => {
  const table: readonly { readonly status: Status; readonly cancelReason: string | null; readonly frase: RegExp; readonly nao: RegExp | null }[] = [
    { status: "CANCELLING", cancelReason: "Valor lançado errado", frase: /Cancelamento enviado\. A prefeitura ainda vai confirmar\./, nao: /Nota cancelada\./ },
    { status: "CANCELLED", cancelReason: "Valor lançado errado", frase: /Nota cancelada\./, nao: null },
    { status: "CONFIRMED", cancelReason: null, frase: /O cancelamento não foi aceito\. A nota continua valendo\./, nao: /Nota cancelada\./ },
  ];
  for (const t of table) {
    const { container, unmount } = await cancelWith((d) => json(t.status === "CANCELLING" ? 202 : 200, actionBody(d)), (d) => {
      d.status = t.status;
      d.cancelReason = t.cancelReason;
    });
    try {
      const posts = POSTS(/\/fiscal\/documents\/doc-ok\/cancel$/);
      assert.equal(posts.length, 1, `${t.status}: um POST`);
      assert.equal(posts[0]!.body?.reason, "Valor lançado errado", "o motivo vai sem espaços nas pontas");
      assert.match(String(posts[0]!.body?.client_action_id), /^nfse-web-.{8,}/, "uma chave por janela");
      assert.match(cancelResult(container), t.frase, t.status);
      if (t.nao) assert.doesNotMatch(cancelResult(container), t.nao, `${t.status}: nunca 'cancelada' sem o servidor dizer`);
      // A tela RELEU o servidor: lista e detalhe depois do POST.
      const after = calls.slice(calls.indexOf(posts[0]!) + 1);
      assert.ok(after.some((c) => c.method === "GET" && c.url.startsWith("/fiscal/documents?")), `${t.status}: relê a lista`);
      assert.ok(after.some((c) => c.method === "GET" && c.url === "/fiscal/documents/doc-ok"), `${t.status}: relê o detalhe`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-53] T-54: a resposta atrasada de uma leitura antiga não apaga o detalhe novo", async () => {
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    let release: (() => void) | undefined;
    // A 1ª abertura do detalhe fica pendurada com o estado ANTIGO; depois a ação muda o servidor e relê.
    const old = detailBody(docs[0]!);
    override = (call) => {
      if (call.method === "GET" && call.url === "/fiscal/documents/doc-ok") {
        override = undefined;
        return new Promise<Response>((resolve) => {
          release = () => resolve(json(200, old));
        });
      }
      return null;
    };
    await press(row(container, "doc-ok"));
    assert.ok(release, "a 1ª leitura do detalhe ficou pendurada");
    docs[0]!.status = "CANCELLED";
    docs[0]!.cancelReason = "Valor lançado errado";
    await press(row(container, "doc-ok")); // fecha
    await press(row(container, "doc-ok")); // reabre: leitura nova, com a nota já cancelada
    assert.match(text(container), /Motivo do cancelamentoValor lançado errado/, "a leitura nova mostra o motivo");
    await act(async () => release!());
    await settle();
    assert.match(text(container), /Motivo do cancelamentoValor lançado errado/, "a resposta velha (nota emitida) não sobrescreve");
  } finally {
    await unmount();
  }
});

test("[CA-53] T-54: 503 sem motivo e queda de rede são resultado DESCONHECIDO — relê o servidor antes de dizer", async () => {
  // (a) 503 sem motivo, mas o servidor GRAVOU o pedido: a tela diz que foi enviado, não que falhou.
  {
    const { container, unmount } = await cancelWith(() => json(503, { error: { code: "UNAVAILABLE", message: "x" } }), (d) => {
      d.status = "CANCELLING";
      d.cancelReason = "Valor lançado errado";
    });
    try {
      assert.match(cancelResult(container), /Cancelamento enviado\. A prefeitura ainda vai confirmar\./);
      assert.doesNotMatch(cancelResult(container), /não foi possível|falhou/i, "não afirma falha");
    } finally {
      await unmount();
    }
  }
  // (b) 503 COM motivo conhecido: o servidor disse que nada foi feito.
  {
    const { container, unmount } = await cancelWith(() => apiError(503, "nfse_dispatch_closed"));
    try {
      assert.match(cancelResult(container), /O envio de notas à prefeitura está desligado no momento\. Nada foi alterado\./);
    } finally {
      await unmount();
    }
  }
  // (c) queda de rede, servidor sem o pedido: não afirma nada de bom nem de ruim; nova tentativa REUSA a chave e o motivo.
  {
    resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
    let attempt = 0;
    override = (call) => {
      if (call.method === "POST" && call.url.endsWith("/cancel")) {
        attempt += 1;
        if (attempt === 1) throw new TypeError("Failed to fetch");
        const d = docs[0]!;
        d.status = "CANCELLING";
        d.cancelReason = "Valor lançado errado";
        return json(202, actionBody(d));
      }
      return null;
    };
    const { container, unmount } = await mount(h(FiscalDocumentsPage));
    try {
      await openCancel(container);
      await typeInto(reasonField(container), "Valor lançado errado");
      await submitForm(cancelForm(container));
      assert.match(cancelResult(container), /No servidor, a nota segue emitida e sem pedido de cancelamento em aberto: ela continua valendo\./);
      assert.doesNotMatch(cancelResult(container), /Nota cancelada|Cancelamento enviado/);
      assert.ok(calls.some((c) => c.method === "GET" && c.url === "/fiscal/documents/doc-ok"), "releu o servidor");
      assert.equal(buttons(container, /^Tentar de novo$/).length, 1, "a nova tentativa é oferecida");
      await submitForm(cancelForm(container));
      const posts = POSTS(/\/cancel$/);
      assert.equal(posts.length, 2);
      assert.equal(posts[1]!.body?.client_action_id, posts[0]!.body?.client_action_id, "a nova tentativa reusa a chave");
      assert.equal(posts[1]!.body?.reason, posts[0]!.body?.reason, "e o mesmo motivo");
      assert.match(cancelResult(container), /Cancelamento enviado/);
    } finally {
      await unmount();
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-55] T-57 — as frases que não podem mentir, o motivo que trava e a chave.

test("[CA-55] T-57: 'sem resposta' (motivo preenchido) não diz que a nota vale; 'recusado' (sem motivo) diz", async () => {
  const semResposta = await cancelWith((d) => json(202, actionBody(d)), (d) => {
    d.status = "CONFIRMED";
    d.cancelReason = "Valor lançado errado";
  });
  try {
    assert.match(cancelResult(semResposta.container), /A prefeitura ainda não respondeu ao cancelamento\. Não use esta nota até a confirmação\./);
    assert.doesNotMatch(cancelResult(semResposta.container), /continua valendo/, "não diz que a nota vale");
    // O detalhe da nota emitida COM motivo avisa, sempre que for aberto.
    await press(elements(semResposta.container, (el) => el.localName === "button" && /^Voltar$|^Fechar$/.test(text(el).trim()))[0]);
    assert.match(text(semResposta.container), /Há um pedido de cancelamento sem confirmação da prefeitura\. Confira antes de usar esta nota\./);
  } finally {
    await semResposta.unmount();
  }
  const recusado = await cancelWith((d) => json(202, actionBody(d)), (d) => {
    d.status = "CONFIRMED";
    d.cancelReason = null;
  });
  try {
    assert.match(cancelResult(recusado.container), /O cancelamento não foi aceito\. A nota continua valendo\./);
    await press(elements(recusado.container, (el) => el.localName === "button" && /^Voltar$|^Fechar$/.test(text(el).trim()))[0]);
    assert.doesNotMatch(text(recusado.container), /Há um pedido de cancelamento sem confirmação/, "sem motivo, sem o aviso");
  } finally {
    await recusado.unmount();
  }
});

test("[CA-55] T-57: atualizar — voltou da consulta; consulta sem mudança só depois de reler o servidor", async () => {
  // (a) a nota estava em cancelamento e a prefeitura recusou: a tela viu a passagem de CANCELLING a CONFIRMED.
  resetServer([serverDoc({ id: "doc-cx", status: "CANCELLING", cancelReason: "Erro de valor" })], { "doc-cx": { ...NO_CAPS, canRefresh: true } });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/refresh")) {
      const d = docs[0]!;
      d.status = "CONFIRMED";
      return json(200, actionBody(d));
    }
    return null;
  };
  let mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-cx");
    await press(one(mounted.container, /^Atualizar situação$/));
    assert.match(text(mounted.container), /A prefeitura recusou o cancelamento\. A nota continua valendo\./);
  } finally {
    await mounted.unmount();
  }
  // (b) consulta sem mudança em nota emitida: informação, não erro — e o servidor relido confirma a situação.
  resetServer([serverDoc({ id: "doc-ok" })], { "doc-ok": { ...NO_CAPS, canRefresh: true } });
  override = (call) => (call.method === "POST" && call.url.endsWith("/refresh") ? apiError(422, "refresh_invalid_state") : null);
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-ok");
    await press(one(mounted.container, /^Atualizar situação$/));
    assert.match(text(mounted.container), /Nada mudou: a nota continua emitida\./);
    assert.ok(calls.filter((c) => c.method === "GET" && c.url === "/fiscal/documents/doc-ok").length >= 2, "releu o detalhe depois da consulta");
  } finally {
    await mounted.unmount();
  }
  // (c) o MESMO 422, mas outra pessoa já cancelou a nota: a tela relê e NÃO diz que continua emitida.
  resetServer([serverDoc({ id: "doc-ok" })], { "doc-ok": { ...NO_CAPS, canRefresh: true } });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/refresh")) {
      docs[0]!.status = "CANCELLED";
      return apiError(422, "refresh_invalid_state");
    }
    return null;
  };
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-ok");
    await press(one(mounted.container, /^Atualizar situação$/));
    assert.doesNotMatch(text(mounted.container), /continua emitida/, "nota cancelada por outra pessoa não 'continua emitida'");
    assert.match(text(mounted.container), /A situação da nota mudou para "Cancelada"/);
  } finally {
    await mounted.unmount();
  }
  // (d) nota arquivada por outra pessoa.
  resetServer([serverDoc({ id: "doc-ok" })], { "doc-ok": { ...NO_CAPS, canRefresh: true } });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/refresh")) {
      docs[0]!.archivedAt = "2026-12-20T10:00:00.000Z";
      return apiError(422, "refresh_invalid_state");
    }
    return null;
  };
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-ok");
    await press(one(mounted.container, /^Atualizar situação$/));
    assert.doesNotMatch(text(mounted.container), /continua emitida/);
  } finally {
    await mounted.unmount();
  }
});

test("[CA-55] T-57: o motivo trava no 1º envio; a repetição usa a mesma chave; fechar e abrir gera chave nova; cancel_in_progress", async () => {
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
  let attempt = 0;
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/cancel")) {
      attempt += 1;
      if (attempt === 1) throw new TypeError("Failed to fetch");
      if (attempt === 2) return apiError(409, "cancel_in_progress");
      return null;
    }
    return null;
  };
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    await openCancel(container);
    assert.ok(!propsOf(reasonField(container)!).readOnly, "antes do envio o motivo é editável");
    await typeInto(reasonField(container), "Primeiro motivo");
    await submitForm(cancelForm(container));
    assert.equal(propsOf(reasonField(container)!).readOnly, true, "depois do 1º envio o motivo trava");
    assert.match(text(cancelForm(container)!), /Para mudar o motivo, feche e abra de novo\./);
    // Mesmo que algo tente mexer no campo, a repetição envia o MESMO texto com a MESMA chave.
    await typeInto(reasonField(container), "Outro motivo");
    await submitForm(cancelForm(container));
    const posts = POSTS(/\/cancel$/);
    assert.equal(posts.length, 2);
    assert.equal(posts[1]!.body?.client_action_id, posts[0]!.body?.client_action_id);
    assert.equal(posts[1]!.body?.reason, "Primeiro motivo", "o texto enviado não muda");
    assert.match(cancelResult(container), /Já há um pedido de cancelamento em andamento para esta nota\./);
    // Fechar e abrir de novo: motivo livre e chave NOVA.
    await press(one(container, /^Fechar$/));
    assert.ok(!cancelForm(container), "a janela fechou");
    await press(one(container, /^Cancelar nota$/));
    assert.ok(!propsOf(reasonField(container)!).readOnly, "janela nova: motivo livre de novo");
    await typeInto(reasonField(container), "Segundo motivo");
    await submitForm(cancelForm(container));
    const third = POSTS(/\/cancel$/)[2]!;
    assert.notEqual(third.body?.client_action_id, posts[0]!.body?.client_action_id, "chave nova a cada janela aberta");
    assert.equal(third.body?.reason, "Segundo motivo");
  } finally {
    await unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Arquivar.

test("[CA-53] arquivar: confirmação curta; a nota sai da lista; o aviso fica; resultado desconhecido relê o servidor", async () => {
  resetServer([serverDoc({ id: "doc-rej", status: "REJECTED", number: null })], { "doc-rej": { ...NO_CAPS, canArchive: true } });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/archive")) {
      docs[0]!.archivedAt = "2026-12-20T10:00:00.000Z";
      return json(200, actionBody(docs[0]!));
    }
    return null;
  };
  let mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-rej");
    await press(one(mounted.container, /^Arquivar$/));
    assert.match(text(mounted.container), /A nota sai da lista\. O histórico continua guardado\./);
    await press(buttons(mounted.container, /^Arquivar$/)[1]);
    const posts = POSTS(/\/archive$/);
    assert.equal(posts.length, 1);
    assert.match(String(posts[0]!.body?.client_action_id), /^nfse-web-/);
    assert.ok(!row(mounted.container, "doc-rej"), "a nota saiu da lista");
    assert.match(text(mounted.container), /Nota arquivada\. Ela sai da lista; o histórico continua guardado\./);
  } finally {
    await mounted.unmount();
  }
  // Queda de rede, mas o servidor arquivou: a releitura mostra e a tela diz que arquivou.
  resetServer([serverDoc({ id: "doc-rej", status: "REJECTED" })], { "doc-rej": { ...NO_CAPS, canArchive: true } });
  override = (call) => {
    if (call.method === "POST" && call.url.endsWith("/archive")) {
      docs[0]!.archivedAt = "2026-12-20T10:00:00.000Z";
      throw new TypeError("Failed to fetch");
    }
    return null;
  };
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openDetail(mounted.container, "doc-rej");
    await press(one(mounted.container, /^Arquivar$/));
    await press(buttons(mounted.container, /^Arquivar$/)[1]);
    assert.match(text(mounted.container), /Nota arquivada\./);
  } finally {
    await mounted.unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-54] T-55 — as 7 situações × issuable e reissuable (puro).

test("[CA-54] T-55: as 7 situações — issuable monta o lote (igual à main) e reissuable é só da cancelada; não liberado, os dois falsos", () => {
  const line = { id: "chg-1", kindLabel: "Diária", description: null, serviceCatalogName: null, periodSeq: null, totalAmount: "90.00", settledAt: "2026-12-19T10:00:00.000Z" };
  const documentOf = (status: Status) => ({ id: "d", processId: "p", chargeId: "chg-1", yardId: "y", documentType: "NFSE", status, isStuck: false, totalAmount: "90.00", currency: "BRL", recipientRole: "OWNER" as const, number: null, issuedAt: null });
  const expected: Record<Status, { issuable: boolean; reissuable: boolean }> = {
    DRAFT: { issuable: false, reissuable: false },
    PROCESSING: { issuable: false, reissuable: false },
    UNKNOWN: { issuable: false, reissuable: false },
    CONFIRMED: { issuable: false, reissuable: false },
    REJECTED: { issuable: true, reissuable: false },
    CANCELLING: { issuable: false, reissuable: false },
    CANCELLED: { issuable: false, reissuable: true },
  };
  for (const status of FISCAL_DOCUMENT_STATUSES) {
    const released = buildNfseRows([line], [documentOf(status)], true)[0]!;
    assert.equal(released.issuable, expected[status].issuable, `${status}: issuable`);
    assert.equal(released.reissuable, expected[status].reissuable, `${status}: reissuable`);
    const notReleased = buildNfseRows([line], [documentOf(status)], false)[0]!;
    assert.equal(notReleased.issuable, false, `${status}: não liberado, issuable falso`);
    assert.equal(notReleased.reissuable, false, `${status}: não liberado, reissuable falso`);
  }
  assert.equal(buildNfseRows([line], [], true)[0]!.issuable, true, "sem nota: no lote");
  assert.equal(buildNfseRows([line], [], true)[0]!.reissuable, false);
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-54] T-56 — o painel REAL da ficha, nas três aparências.

const LINES = [
  { id: "chg-canc", kindLabel: "Diária", description: null, serviceCatalogName: "Diária cancelada", periodSeq: null, totalAmount: "40.00", settledAt: "2026-12-19T10:00:00.000Z" },
  { id: "chg-new", kindLabel: "Remoção", description: null, serviceCatalogName: "Remoção nova", periodSeq: null, totalAmount: "120.00", settledAt: "2026-12-19T10:00:00.000Z" },
  { id: "chg-rej", kindLabel: "Estadia", description: null, serviceCatalogName: "Estadia rejeitada", periodSeq: null, totalAmount: "60.00", settledAt: "2026-12-19T10:00:00.000Z" },
];

function panelServer() {
  resetServer([
    serverDoc({ id: "doc-canc", chargeId: "chg-canc", status: "CANCELLED", totalAmount: "40.00", cancelReason: "Valor errado" }),
    serverDoc({ id: "doc-rej", chargeId: "chg-rej", status: "REJECTED", totalAmount: "60.00" }),
  ]);
}

const panel = (appearance: "A" | "B" | "C") => h(NfseProcessPanel, { processId: "proc-1", released: true, lines: LINES, appearance });
const emitPosts = () => POSTS(/\/impound-processes\/proc-1\/charges\/[^/]+\/nfse$/);
const chargeOf = (call: Call) => /charges\/([^/]+)\/nfse/.exec(call.url)![1]!;
const radio = (container: MiniDomNode, value: string) => elements(container, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).value === value)[0];
async function pickRole(container: MiniDomNode, value = "OWNER") {
  await act(async () => {
    (propsOf(radio(container, value)!).onChange as (ev: unknown) => void)({ currentTarget: { checked: true }, target: { checked: true } });
  });
}
const dialogOf = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog")[0];

test("[CA-54] T-56: em B e C a nota cancelada NUNCA vai no lote — percorrendo a janela até enviar, só os dois sem cancelada", async () => {
  for (const appearance of ["B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      if (appearance === "B") {
        await press(one(container, /^Emitir notas$/));
        await pickRole(container);
        await press(one(container, /^Continuar$/));
        const services = text(dialogOf(container)!);
        assert.match(services, /Remoção nova/);
        assert.match(services, /Estadia rejeitada/);
        assert.doesNotMatch(services, /Diária cancelada/, "B: a cancelada não está na janela do lote");
        await press(one(container, /^Continuar$/));
        await press(one(container, /^Emitir 2 notas$/));
      } else {
        assert.match(text(container), /Próximo passo: emitir 2 notas/, "C: o texto conta 2");
        await pickRole(container);
        await press(one(container, /^Emitir 2 notas$/));
      }
      const charges = emitPosts().map(chargeOf).sort();
      assert.deepEqual(charges, ["chg-new", "chg-rej"], `${appearance}: só os dois sem cancelada`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-54] T-56: em A, B e C 'Emitir de novo' na linha cancelada envia UM POST, só dela, e a janela lista só ela", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      const canceladaRow = row(container, "chg-canc");
      assert.ok(canceladaRow, `${appearance}: a linha cancelada aparece`);
      await press(canceladaRow);
      await press(one(container, /^Emitir de novo$/));
      const dialog = dialogOf(container)!;
      assert.match(text(dialog), /A nota anterior deste serviço foi cancelada\. Emitir de novo cria outra nota, com novo imposto\./);
      const lines = elements(dialog, (el) => el.localName === "li" && /Diária cancelada|Remoção nova|Estadia rejeitada/.test(text(el)));
      assert.equal(lines.length, 1, `${appearance}: a janela lista só a cancelada`);
      assert.match(text(lines[0]!), /Diária cancelada/);
      await pickRole(dialog);
      await press(one(dialog, /^Emitir nota$/));
      const posts = emitPosts();
      assert.equal(posts.length, 1, `${appearance}: um POST`);
      assert.equal(chargeOf(posts[0]!), "chg-canc", `${appearance}: só dela`);
      assert.ok(calls.slice(calls.indexOf(posts[0]!) + 1).some((c) => c.url.startsWith("/fiscal/documents?")), `${appearance}: a tela relê o servidor depois de emitir`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-54] T-56: sem permissão de emitir, a linha cancelada não oferece o gesto; a janela do lote não leva a que foi cancelada com ela aberta", async () => {
  panelServer();
  let mounted = await mount(panel("A"), READ);
  try {
    await press(row(mounted.container, "chg-canc"));
    assert.equal(buttons(mounted.container, /^Emitir de novo$/).length, 0);
    assert.match(text(mounted.container), /Seu perfil consulta as notas; emitir é com a gestão ou o financeiro\./);
  } finally {
    await mounted.unmount();
  }
  // B: a janela do lote abre com a "Remoção nova"; enquanto está aberta, outra pessoa emite e cancela essa nota.
  panelServer();
  mounted = await mount(panel("B"), ISSUE);
  try {
    await press(one(mounted.container, /^Emitir notas$/));
    await pickRole(mounted.container);
    docs = [serverDoc({ id: "doc-novo-canc", chargeId: "chg-new", status: "CANCELLED", totalAmount: "120.00" }), ...docs];
    await tick();
    await press(one(mounted.container, /^Continuar$/));
    const services = text(dialogOf(mounted.container)!);
    assert.doesNotMatch(services, /Remoção nova/, "a nota cancelada com a janela aberta sai da janela do lote");
    assert.match(services, /Estadia rejeitada/);
    await press(one(mounted.container, /^Continuar$/));
    await press(buttons(dialogOf(mounted.container)!, /^Emitir (nota|\d+ notas)$/)[0]);
    assert.deepEqual(emitPosts().map(chargeOf), ["chg-rej"], "só a rejeitada foi enviada");
  } finally {
    await mounted.unmount();
  }
});

test("[CA-54] T-56: na C, a reemissão não apaga as chaves do lote inline nem mostra o resultado dela no formulário do lote", async () => {
  panelServer();
  let attempt = 0;
  override = (call) => {
    if (call.method === "POST" && /charges\/chg-new\/nfse$/.test(call.url)) {
      attempt += 1;
      if (attempt === 1) throw new TypeError("Failed to fetch");
    }
    return null;
  };
  const { container, unmount } = await mount(panel("C"), ISSUE);
  try {
    await pickRole(container);
    await press(one(container, /^Emitir 2 notas$/));
    const first = emitPosts().find((c) => chargeOf(c) === "chg-new")!;
    assert.ok(first, "o lote tentou a remoção nova (falhou na rede)");
    const inline = () => elements(container, (el) => el.getAttribute("data-emissao") === "na-ficha")[0]!;
    // Reemissão da cancelada, na janela: sucesso.
    await press(row(container, "chg-canc"));
    await press(one(container, /^Emitir de novo$/));
    await pickRole(dialogOf(container)!);
    await press(one(dialogOf(container)!, /^Emitir nota$/));
    assert.ok(emitPosts().some((c) => chargeOf(c) === "chg-canc"), "a reemissão saiu");
    assert.match(text(dialogOf(container)!), /pedido aceito/, "o resultado da reemissão está na janela");
    assert.doesNotMatch(text(inline()), /Diária cancelada/, "e NÃO no formulário do lote");
    // O lote tenta de novo a remoção nova: a chave é a MESMA da primeira tentativa (a reemissão não a apagou).
    await press(one(dialogOf(container)!, /^Fechar$/));
    await pickRole(inline());
    await press(buttons(inline(), /^Emitir (nota|\d+ notas)$/)[0]);
    const again = emitPosts().filter((c) => chargeOf(c) === "chg-new");
    assert.equal(again.length, 2);
    assert.equal(again[1]!.body?.client_action_id, again[0]!.body?.client_action_id, "a chave do lote sobrevive à reemissão");
  } finally {
    await unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-54] T-59 (G-1 da revisão) — a lista da tela está ATRASADA: outra pessoa cancelou a nota e a tela ainda não releu.

const batchButton = /^Emitir (nota|\d+ notas)$/;
const notesOf = (chargeId: string) => docs.filter((d) => d.chargeId === chargeId).map((d) => d.status);

/** Percorre a emissão do lote até enviar, como a pessoa faz em cada aparência. Na A, a janela é de um serviço só. */
async function sendBatch(container: MiniDomNode, appearance: "A" | "B" | "C", chargeInA = "chg-rej") {
  if (appearance === "A") {
    await press(row(container, chargeInA));
    await press(one(container, /^Emitir (de novo|esta nota)$/));
    await pickRole(dialogOf(container)!);
    await press(one(dialogOf(container)!, batchButton));
  } else if (appearance === "B") {
    await press(one(container, /^Emitir notas?$/));
    await pickRole(container);
    await press(one(container, /^Continuar$/));
    await press(one(container, /^Continuar$/));
    await press(one(dialogOf(container)!, batchButton));
  } else {
    await pickRole(container);
    await press(one(container, batchButton));
  }
}

test("[CA-54] T-59: com a lista atrasada, a nota que outra pessoa cancelou NÃO sai no lote, nas 3 aparências; os outros serviços saem", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      // Depois de a tela carregar, a nota rejeitada foi reemitida, confirmada e CANCELADA por outra pessoa.
      docs = [serverDoc({ id: "doc-outro", chargeId: "chg-rej", status: "CANCELLED", totalAmount: "60.00", cancelReason: "Desistência" }), ...docs];
      await sendBatch(container, appearance);
      assert.deepEqual(notesOf("chg-rej"), ["CANCELLED", "REJECTED"], `${appearance}: nenhuma nota nova no serviço cancelado`);
      assert.ok(emitPosts().length > 0 && emitPosts().every((c) => !("reissue" in (c.body ?? {}))), `${appearance}: o lote nunca manda a intenção de reemitir`);
      assert.match(text(container), /Estadia rejeitada: A última nota deste serviço foi cancelada; por isso nenhuma nota nova saiu\./, `${appearance}: a recusa diz o motivo, com o nome do serviço`);
      if (appearance !== "A") {
        assert.deepEqual(notesOf("chg-new"), ["DRAFT"], `${appearance}: o outro serviço saiu`);
        assert.match(text(container), /Remoção nova: pedido aceito/, `${appearance}: e o resultado dele aparece`);
      }
      // A linha relida oferece o gesto próprio, e ele leva a intenção.
      const close = buttons(container, /^Fechar$/);
      if (close.length > 0) await press(close[close.length - 1]);
      if (appearance !== "A") await press(row(container, "chg-rej"));
      await press(one(container, /^Emitir de novo$/));
      await pickRole(dialogOf(container)!);
      await press(one(dialogOf(container)!, /^Emitir nota$/));
      assert.equal(emitPosts().at(-1)!.body?.reissue, true, `${appearance}: o gesto na linha manda reissue: true`);
      assert.deepEqual(notesOf("chg-rej"), ["DRAFT", "CANCELLED", "REJECTED"], `${appearance}: e a nota nova nasce`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-54] T-59: na C, a recusa do ÚNICO serviço do lote continua na tela depois que o 'Próximo passo' some", async () => {
  resetServer([serverDoc({ id: "doc-rej", chargeId: "chg-rej", status: "REJECTED", totalAmount: "60.00" })]);
  const { container, unmount } = await mount(h(NfseProcessPanel, { processId: "proc-1", released: true, lines: [LINES[2]!], appearance: "C" }), ISSUE);
  try {
    docs = [serverDoc({ id: "doc-outro", chargeId: "chg-rej", status: "CANCELLED", totalAmount: "60.00" }), ...docs];
    await sendBatch(container, "C");
    assert.doesNotMatch(text(container), /Próximo passo/, "não há mais o que emitir no lote");
    assert.match(text(container), /Estadia rejeitada: A última nota deste serviço foi cancelada/);
    await press(one(container, /^Dispensar$/));
    assert.doesNotMatch(text(container), /por isso nenhuma nota nova saiu/);
  } finally {
    await unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-55] T-60 (G-2 da revisão) — emitir, em lote e de novo, com resultado DESCONHECIDO.

type Fall = "rede" | "504";
const FALSE_CLAIM = /não foi enviada|não foi criada|recusou o pedido/i;
/** A resposta do POST de emissão se perde: `recorded` = o servidor gravou antes. `reread.down` derruba as releituras. */
function loseIssueAnswer(fall: Fall, recorded: boolean, chargeId: string) {
  const state = { lost: 0, max: 1, rereadDown: false };
  override = (call) => {
    if (call.method === "GET" && state.rereadDown && state.lost > 0) throw new TypeError("Failed to fetch");
    const emit = /\/impound-processes\/([^/]+)\/charges\/([^/]+)\/nfse$/.exec(call.url);
    if (call.method === "POST" && emit?.[2] === chargeId && state.lost < state.max) {
      state.lost += 1;
      if (recorded) issueOnServer(emit[1]!, chargeId, call.body ?? {});
      if (fall === "rede") throw new TypeError("Failed to fetch");
      return json(504, { message: "gateway timeout" });
    }
    return null;
  };
  return state;
}

async function sendReissue(container: MiniDomNode) {
  await press(row(container, "chg-canc"));
  await press(one(container, /^Emitir de novo$/));
  await pickRole(dialogOf(container)!);
  await press(one(dialogOf(container)!, /^Emitir nota$/));
}

test("[CA-55] T-60: 'Emitir de novo' com rede caída ou 504 DEPOIS de gravar — a tela relê e diz que a nota está registrada, nas 3 aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    for (const fall of ["rede", "504"] as const) {
      panelServer();
      const { container, unmount } = await mount(panel(appearance), ISSUE);
      try {
        loseIssueAnswer(fall, true, "chg-canc");
        await sendReissue(container);
        assert.deepEqual(notesOf("chg-canc"), ["DRAFT", "CANCELLED"], "o servidor gravou");
        const shown = text(dialogOf(container)!);
        assert.match(shown, /a nota deste serviço está registrada\. Situação: Na fila de envio\./, `${appearance}/${fall}`);
        assert.doesNotMatch(shown, FALSE_CLAIM, `${appearance}/${fall}: não nega a nota gravada`);
        assert.equal(buttons(container, /^(Conferir|Tentar) de novo$/).length, 0, `${appearance}/${fall}: nada mais a conferir`);
      } finally {
        await unmount();
      }
    }
  }
});

test("[CA-55] T-60: queda ANTES de gravar — a tela diz que a nota não aparece no servidor; repetir usa a mesma chave e a mesma intenção", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      loseIssueAnswer("504", false, "chg-canc");
      await sendReissue(container);
      assert.match(text(dialogOf(container)!), /a nota nova não aparece no servidor/, appearance);
      assert.doesNotMatch(text(dialogOf(container)!), FALSE_CLAIM, appearance);
      await press(one(dialogOf(container)!, /^Tentar de novo$/));
      const [first, second] = emitPosts();
      assert.equal(second!.body?.client_action_id, first!.body?.client_action_id, `${appearance}: mesma chave`);
      assert.equal(second!.body?.reissue, true, `${appearance}: mesma intenção`);
      assert.deepEqual(notesOf("chg-canc"), ["DRAFT", "CANCELLED"], `${appearance}: uma nota nova só`);
      assert.match(text(dialogOf(container)!), /pedido aceito/, appearance);
    } finally {
      await unmount();
    }
  }
});

test("[CA-55] T-60: a releitura também cai — a tela diz que não deu para confirmar e 'Conferir de novo' relê sem emitir", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      const state = loseIssueAnswer("rede", true, "chg-canc");
      state.rereadDown = true;
      await sendReissue(container);
      assert.match(text(dialogOf(container)!), /Não deu para confirmar se a nota foi registrada/, appearance);
      assert.doesNotMatch(text(dialogOf(container)!), FALSE_CLAIM, appearance);
      assert.equal(buttons(dialogOf(container)!, /^Tentar de novo$/).length, 0, `${appearance}: sem conferir, não oferece repetir`);
      await press(one(dialogOf(container)!, /^Conferir de novo$/));
      assert.match(text(dialogOf(container)!), /Não deu para confirmar/, `${appearance}: ainda fora do ar`);
      state.rereadDown = false;
      await press(one(dialogOf(container)!, /^Conferir de novo$/));
      assert.match(text(dialogOf(container)!), /a nota deste serviço está registrada/, appearance);
      assert.equal(emitPosts().length, 1, `${appearance}: conferir não emite`);
    } finally {
      await unmount();
    }
  }
});

test("[CA-55] T-60: no lote, só o serviço sem resposta fica por conferir; repetir não reenvia os outros, nas 3 aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    panelServer();
    const { container, unmount } = await mount(panel(appearance), ISSUE);
    try {
      loseIssueAnswer("rede", false, "chg-rej");
      await sendBatch(container, appearance);
      assert.match(text(container), /Estadia rejeitada: A resposta do servidor não chegou, e a nota nova não aparece no servidor/, appearance);
      const before = emitPosts().length;
      await press(one(container, /^Tentar de novo$/));
      const again = emitPosts().slice(before);
      assert.deepEqual(again.map(chargeOf), ["chg-rej"], `${appearance}: só ele`);
      assert.equal(again[0]!.body?.client_action_id, emitPosts().find((c) => chargeOf(c) === "chg-rej")!.body?.client_action_id, `${appearance}: mesma chave`);
      assert.match(text(container), /Estadia rejeitada: pedido aceito/, appearance);
      if (appearance !== "A") assert.match(text(container), /Remoção nova: pedido aceito/, `${appearance}: o resultado do outro fica`);
      assert.deepEqual(notesOf("chg-rej"), ["DRAFT", "REJECTED"]);
    } finally {
      await unmount();
    }
  }
});

test("[CA-55] T-60: fechar a janela com o resultado por conferir não some com ele; reabrir e enviar reusa a chave", async () => {
  panelServer();
  const { container, unmount } = await mount(panel("A"), ISSUE);
  try {
    const state = loseIssueAnswer("rede", false, "chg-canc");
    state.rereadDown = true;
    await sendReissue(container);
    await press(one(dialogOf(container)!, /^Fechar$/));
    assert.ok(!dialogOf(container), "a janela fechou");
    assert.match(text(container), /Diária cancelada: Não deu para confirmar se a nota foi registrada/, "o resultado passou para o painel");
    state.rereadDown = false;
    await press(one(container, /^Conferir de novo$/));
    assert.match(text(container), /a nota nova não aparece no servidor/);
    await press(one(container, /^Emitir de novo$/));
    await pickRole(dialogOf(container)!);
    await press(one(dialogOf(container)!, /^Emitir nota$/));
    const [first, second] = emitPosts();
    assert.equal(second!.body?.client_action_id, first!.body?.client_action_id, "a mesma chave atravessa a janela");
    assert.deepEqual(notesOf("chg-canc"), ["DRAFT", "CANCELLED"]);
  } finally {
    await unmount();
  }
});

test("[CA-55] T-60: dois cliques seguidos em 'Emitir nota' mandam UM pedido", async () => {
  panelServer();
  const { container, unmount } = await mount(panel("A"), ISSUE);
  try {
    await press(row(container, "chg-canc"));
    await press(one(container, /^Emitir de novo$/));
    await pickRole(dialogOf(container)!);
    const send = propsOf(one(dialogOf(container)!, /^Emitir nota$/)).onClick as () => void;
    await act(async () => {
      send();
      send();
    });
    await settle();
    assert.equal(emitPosts().length, 1);
  } finally {
    await unmount();
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// [CA-55] T-61 — cancelar, arquivar e atualizar com resultado desconhecido, e o resultado que não some com a linha.

type ActionKind = "cancel" | "archive" | "refresh";
/** O servidor aplica (ou não) a ação e a resposta se perde; com `rereadDown`, a releitura cai também. */
function loseActionAnswer(kind: ActionKind, apply: ((d: ServerDoc) => void) | null) {
  const state = { lost: 0, rereadDown: false };
  override = (call) => {
    if (call.method === "GET" && state.rereadDown && state.lost > 0) throw new TypeError("Failed to fetch");
    if (call.method === "POST" && call.url.endsWith(`/${kind}`)) {
      state.lost += 1;
      if (state.lost > 1) return null;
      apply?.(docs[0]!);
      throw new TypeError("Failed to fetch");
    }
    return null;
  };
  return state;
}
/** O item do menu REAL de aparências, do grupo DESTA tela (o menu lista as outras telas também). */
async function chooseAppearance(container: MiniDomNode, letter: "A" | "B" | "C") {
  const group = elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-documentos-fiscais")[0];
  assert.ok(group, "o grupo da tela está no menu");
  await press(elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(`${letter} · `))[0]);
  assert.equal(elements(container, (el) => el.hasAttribute("data-aparencia"))[0]?.getAttribute("data-aparencia"), letter, `a aparência ${letter} está na tela`);
}
const actionPosts = (kind: ActionKind) => POSTS(new RegExp(`/${kind}$`));

test("[CA-55] T-61: a releitura também cai — cancelar, arquivar e atualizar dizem que não deu para confirmar e conferem de novo, nas 3 aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    // Cancelar: o servidor registrou o pedido.
    resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
    let mounted = await mount(h(FiscalDocumentsPage));
    try {
      await chooseAppearance(mounted.container, appearance);
      const state = loseActionAnswer("cancel", (d) => Object.assign(d, { status: "CANCELLING", cancelReason: "Valor errado" }));
      state.rereadDown = true;
      await openCancel(mounted.container);
      await typeInto(reasonField(mounted.container), "Valor errado");
      await submitForm(cancelForm(mounted.container));
      assert.match(cancelResult(mounted.container), /Não deu para confirmar se o pedido de cancelamento foi registrado\. Não use esta nota até conferir de novo\./, appearance);
      state.rereadDown = false;
      await press(one(cancelForm(mounted.container)!, /^Conferir de novo$/));
      assert.match(cancelResult(mounted.container), /Cancelamento enviado\./, appearance);
      assert.equal(actionPosts("cancel").length, 1, `${appearance}: conferir não reenvia`);
    } finally {
      await mounted.unmount();
    }
    // Arquivar: o servidor arquivou.
    resetServer([serverDoc({ id: "doc-rej", status: "REJECTED" })], { "doc-rej": { ...NO_CAPS, canArchive: true } });
    mounted = await mount(h(FiscalDocumentsPage));
    try {
      await chooseAppearance(mounted.container, appearance);
      const state = loseActionAnswer("archive", (d) => Object.assign(d, { archivedAt: "2026-12-20T10:00:00.000Z" }));
      state.rereadDown = true;
      await openDetail(mounted.container, "doc-rej");
      await press(one(mounted.container, /^Arquivar$/));
      await press(one(dialogOf(mounted.container)!, /^Arquivar$/));
      assert.match(text(dialogOf(mounted.container)!), /Não deu para confirmar se a nota foi arquivada\./, appearance);
      assert.doesNotMatch(text(dialogOf(mounted.container)!), /continua na lista/, `${appearance}: não afirma sem reler`);
      state.rereadDown = false;
      await press(one(dialogOf(mounted.container)!, /^Conferir de novo$/));
      assert.match(text(mounted.container), /Nota arquivada\. Ela sai da lista/, appearance);
      assert.equal(actionPosts("archive").length, 1);
    } finally {
      await mounted.unmount();
    }
    // Atualizar: a prefeitura confirmou.
    resetServer([serverDoc({ id: "doc-proc", status: "PROCESSING" })], { "doc-proc": { ...NO_CAPS, canRefresh: true } });
    mounted = await mount(h(FiscalDocumentsPage));
    try {
      await chooseAppearance(mounted.container, appearance);
      const state = loseActionAnswer("refresh", (d) => Object.assign(d, { status: "CONFIRMED", number: "2026/90" }));
      state.rereadDown = true;
      await openDetail(mounted.container, "doc-proc");
      await press(one(mounted.container, /^Atualizar situação$/));
      assert.match(text(mounted.container), /Não deu para confirmar o resultado da consulta à prefeitura/, appearance);
      state.rereadDown = false;
      await press(one(mounted.container, /^Conferir de novo$/));
      assert.match(text(mounted.container), /No nosso servidor a situação é "Emitida"\./, appearance);
      assert.equal(actionPosts("refresh").length, 1);
    } finally {
      await mounted.unmount();
    }
  }
});

test("[CA-55] T-61: com o filtro ligado, a nota sai da lista e o resultado da ação FICA, nas 3 aparências (P-2)", async () => {
  const filterBy = async (container: MiniDomNode, label: RegExp) => {
    await press(elements(container, (el) => el.localName === "button" && el.hasAttribute("aria-pressed") && label.test(text(el).trim()) && !/^[ABC]\b/.test(text(el).trim()))[0]);
  };
  for (const appearance of ["A", "B", "C"] as const) {
    resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
    let mounted = await mount(h(FiscalDocumentsPage));
    try {
      await chooseAppearance(mounted.container, appearance);
      await filterBy(mounted.container, /Emitida/);
      override = (call) => {
        if (call.method !== "POST" || !call.url.endsWith("/cancel")) return null;
        Object.assign(docs[0]!, { status: "CANCELLING", cancelReason: "Valor errado" });
        return json(202, actionBody(docs[0]!));
      };
      await openCancel(mounted.container);
      await typeInto(reasonField(mounted.container), "Valor errado");
      await submitForm(cancelForm(mounted.container));
      assert.ok(!row(mounted.container, "doc-ok"), `${appearance}: a nota saiu da lista filtrada`);
      assert.match(cancelResult(mounted.container), /Cancelamento enviado\. A prefeitura ainda vai confirmar\./, `${appearance}: a janela continua com o resultado`);
    } finally {
      await mounted.unmount();
    }
    // Atualizar: a frase vai para o aviso da página, porque a linha fechou.
    resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
    mounted = await mount(h(FiscalDocumentsPage));
    try {
      await chooseAppearance(mounted.container, appearance);
      await filterBy(mounted.container, /Emitida/);
      override = (call) => {
        if (call.method !== "POST" || !call.url.endsWith("/refresh")) return null;
        docs[0]!.status = "CANCELLED";
        return json(200, actionBody(docs[0]!));
      };
      await openDetail(mounted.container, "doc-ok");
      await press(one(mounted.container, /^Atualizar situação$/));
      assert.ok(!row(mounted.container, "doc-ok"));
      assert.match(text(mounted.container), /a situação agora é "Cancelada"/, appearance);
    } finally {
      await mounted.unmount();
    }
  }
  // Arquivar uma nota que outra pessoa já arquivou: a recusa fica na janela.
  resetServer([serverDoc({ id: "doc-rej", status: "REJECTED" })], { "doc-rej": { ...NO_CAPS, canArchive: true } });
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    override = (call) => {
      if (call.method !== "POST" || !call.url.endsWith("/archive")) return null;
      docs[0]!.archivedAt = "2026-12-20T10:00:00.000Z";
      return apiError(422, "archive_invalid_state");
    };
    await openDetail(container, "doc-rej");
    await press(one(container, /^Arquivar$/));
    await press(one(dialogOf(container)!, /^Arquivar$/));
    assert.ok(!row(container, "doc-rej"), "a linha saiu");
    assert.match(text(dialogOf(container)!), /Só nota rejeitada que ainda não foi arquivada pode ser arquivada\. A lista foi atualizada\./);
  } finally {
    await unmount();
  }
});

test("[CA-55] T-61: fechar a janela com o cancelamento no ar leva o resultado para o aviso da página; recusa sem releitura não diz que a lista foi atualizada", async () => {
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
  let mounted = await mount(h(FiscalDocumentsPage));
  try {
    let answer: (() => void) | undefined;
    override = (call) => {
      if (call.method !== "POST" || !call.url.endsWith("/cancel")) return null;
      return new Promise<Response>((resolve) => {
        answer = () => {
          Object.assign(docs[0]!, { status: "CANCELLING", cancelReason: "Valor errado" });
          resolve(json(202, actionBody(docs[0]!)));
        };
      });
    };
    await openCancel(mounted.container);
    await typeInto(reasonField(mounted.container), "Valor errado");
    await submitForm(cancelForm(mounted.container));
    await press(one(cancelForm(mounted.container)!, /^Voltar$/));
    assert.ok(!cancelForm(mounted.container));
    await act(async () => answer!());
    await settle();
    assert.match(text(mounted.container), /Cancelamento enviado\. A prefeitura ainda vai confirmar\./);
  } finally {
    await mounted.unmount();
  }
  resetServer([serverDoc({ id: "doc-ok", number: "2026/77" })], { "doc-ok": ALL });
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    await openCancel(mounted.container);
    let refused = false;
    override = (call) => {
      if (call.method === "GET" && refused) throw new TypeError("Failed to fetch");
      if (call.method !== "POST") return null;
      refused = true;
      return apiError(422, "cancel_invalid_state");
    };
    await typeInto(reasonField(mounted.container), "Valor errado");
    await submitForm(cancelForm(mounted.container));
    assert.match(cancelResult(mounted.container), /Não deu para atualizar a lista agora\./);
    assert.doesNotMatch(cancelResult(mounted.container), /A lista foi atualizada/);
  } finally {
    await mounted.unmount();
  }
});
