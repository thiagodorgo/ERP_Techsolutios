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
const { MemoryRouter } = await import("react-router-dom");
const { FiscalDocumentsPage } = await import("../src/modules/finance/pages/InvoicesPage");
const { NfseProcessPanel } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
const { AppearanceChoices } = await import("../src/modules/appearance");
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
const READ = ["fiscal_documents:read"];
const ISSUE = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"];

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

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
    const emit = /^\/impound-processes\/([^/]+)\/charges\/([^/]+)\/nfse$/.exec(path);
    if (call.method === "POST" && emit) {
      const created = serverDoc({ id: `doc-new-${emit[2]}`, processId: emit[1]!, chargeId: emit[2]!, status: "DRAFT", totalAmount: "10.00" });
      docs = [created, ...docs];
      return json(202, { data: { id: created.id, status: "DRAFT", totalAmount: created.totalAmount, currency: "BRL", recipientRole: "OWNER" } });
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance"], scope: "tenant" }),
  );
}

async function mount(child: React.ReactElement, permissions: readonly string[] = READ) {
  seed(permissions);
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/finance/documentos-fiscais"] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), child)))),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      override = undefined;
    },
  };
}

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
      assert.match(cancelResult(container), /Não foi possível confirmar o pedido de cancelamento: o servidor não o registrou\. A nota continua valendo/);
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
