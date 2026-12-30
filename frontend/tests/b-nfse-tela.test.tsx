import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-NFSE-TELA (F2–F4) — Documentos fiscais com o menu real de aparências e a apresentação fixa.
// A página mantém a lista e o detalhe vindos do servidor, os estados de erro e as permissões da ficha.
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
const { NfseProcessPanel, NfseReleaseTrigger } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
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

const TENANT_ID = "org-fiscal";
const READ = ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
const ISSUE = [...READ, "fiscal_documents:issue", "screen:patios:processo:nfse"];

const doc = (over: Record<string, unknown>) => ({
  id: "doc-x",
  processId: "proc-1",
  chargeId: "chg-x",
  yardId: "yard-1",
  documentType: "NFSE",
  status: "PROCESSING",
  isStuck: false,
  totalAmount: "100.00",
  currency: "BRL",
  recipientRole: "OWNER",
  number: null,
  issuedAt: "2026-12-19T12:00:00.000Z",
  ...over,
});
const DOCS = [
  doc({ id: "doc-ok", chargeId: "chg-ok", status: "CONFIRMED", number: "2026/77", totalAmount: "250.00" }),
  doc({ id: "doc-stuck", chargeId: "chg-stuck", status: "PROCESSING", isStuck: true, totalAmount: "80.00" }),
  doc({ id: "doc-rej", chargeId: "chg-rej", status: "REJECTED", totalAmount: "40.00" }),
];
const PAGE = {
  data: {
    items: DOCS,
    total_amount_cents: 37000,
    summary: { total: 3, byStatus: { DRAFT: 0, PROCESSING: 1, UNKNOWN: 0, CONFIRMED: 1, REJECTED: 1, CANCELLING: 0, CANCELLED: 0 }, stuck: 1, totalAmount: "370.00" },
    filteredSummary: { stuck: 1, byStatus: {
      DRAFT: { count: 0, totalAmount: "0.00" },
      PROCESSING: { count: 1, totalAmount: "80.00" },
      UNKNOWN: { count: 0, totalAmount: "0.00" },
      CONFIRMED: { count: 1, totalAmount: "250.00" },
      REJECTED: { count: 1, totalAmount: "40.00" },
      CANCELLING: { count: 0, totalAmount: "0.00" },
      CANCELLED: { count: 0, totalAmount: "0.00" },
    } },
    pagination: { page: 1, pageSize: 25, totalItems: 3, totalPages: 1 },
  },
};

type Call = { readonly method: string; readonly url: string };
type Override = (call: Call) => Response | Promise<Response> | null;
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let override: Override | undefined;

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call: Call = { method: init?.method ?? "GET", url };
    calls.push(call);
    const custom = await override?.(call);
    if (custom) return custom;
    const path = new URL(`http://x${url}`).pathname;
    if (call.method === "GET" && path === "/fiscal/documents") return json(200, PAGE);
    const one = /^\/fiscal\/documents\/([^/]+)$/.exec(path);
    if (call.method === "GET" && one) {
      const found = DOCS.find((d) => d.id === one[1])!;
      return json(200, { data: { ...found, confirmedAt: found.status === "CONFIRMED" ? "2026-12-19T13:00:00.000Z" : null, cancelledAt: null, rejectionMessage: found.status === "REJECTED" ? "Tomador sem CPF" : null } });
    }
    if (call.method === "GET" && path.endsWith("/nfse/eligibility")) return json(200, { data: { status: "ready", canManageSelectedYard: false } });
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

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const rowKeys = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")).sort();
const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const detailText = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-detalhe-de")).map((el) => text(el)).join(" | ");
const buttonsWith = (container: MiniDomNode, pattern: RegExp) => elements(container, (el) => el.localName === "button" && pattern.test(text(el)));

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

test("[CA-05] Documentos fiscais tem uma apresentação, sem seletor, com a lista e o detalhe do servidor", async () => {
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "A");
    assert.equal(elements(container, (element) => element.getAttribute("aria-labelledby") === "aparencia-documentos-fiscais").length, 0);
    assert.deepEqual(rowKeys(container), ["doc-ok", "doc-rej", "doc-stuck"]);
    await press(row(container, "doc-rej"));
    const detail = detailText(container);
    assert.match(detail, /ValorR\$ 40,00/);
    assert.match(detail, /Motivo da recusaTomador sem CPF/);
    assert.match(detail, /SituaçãoRejeitada/);
    assert.doesNotMatch(detail, /SituaçãoEmitida/);
    assert.equal(calls.filter((call) => call.url.startsWith("/fiscal/documents?")).length, 1);
    assert.match(text(pageRoot(container)!), /R\$ 370,00/, "o total filtrado vem do servidor (total_amount_cents)");
    assert.match(text(container), /Parada na prefeitura/, "parada só pelo isStuck do servidor");
  } finally {
    await unmount();
  }
});

test("[CA-06] falha em segundo plano mantém as linhas e mostra 'Dados desatualizados'", async () => {
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    assert.deepEqual(rowKeys(container), ["doc-ok", "doc-rej", "doc-stuck"]);
    override = (call) => (call.url.startsWith("/fiscal/documents?") ? json(500, { error: { code: "INTERNAL", reason: "x", message: "x" } }) : null);
    await tick();
    assert.deepEqual(rowKeys(container), ["doc-ok", "doc-rej", "doc-stuck"], "as linhas ficam");
    assert.match(text(container), /Dados desatualizados/);
  } finally {
    await unmount();
  }
});

test("[CA-06] sem dado: erro com 'Tentar novamente'; 403 do servidor: acesso não permitido", async () => {
  override = (call) => (call.url.startsWith("/fiscal/documents?") ? json(500, { error: { code: "INTERNAL", reason: "x", message: "x" } }) : null);
  let mounted = await mount(h(FiscalDocumentsPage));
  try {
    assert.equal(rowKeys(mounted.container).length, 0);
    assert.ok(buttonsWith(mounted.container, /Tentar novamente/).length > 0);
  } finally {
    await mounted.unmount();
  }
  override = (call) => (call.url.startsWith("/fiscal/documents?") ? json(403, { error: { code: "FORBIDDEN", reason: "permission_denied", message: "x" } }) : null);
  mounted = await mount(h(FiscalDocumentsPage));
  try {
    assert.match(text(mounted.container), /Acesso não permitido/);
  } finally {
    await mounted.unmount();
  }
});

test("[CA-06] resposta velha que chega depois não apaga a lista nova (guarda da última requisição)", async () => {
  const { container, unmount } = await mount(h(FiscalDocumentsPage));
  try {
    let release: (() => void) | undefined;
    override = (call) => {
      if (!call.url.startsWith("/fiscal/documents?")) return null;
      if (call.url.includes("status=REJECTED")) {
        return json(200, { data: { ...PAGE.data, items: DOCS.filter((d) => d.status === "REJECTED"), pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 } } });
      }
      return new Promise<Response>((resolve) => {
        release = () => resolve(json(200, PAGE));
      });
    };
    // 1) a atualização automática sai e fica pendurada; 2) o usuário filtra "Rejeitada"; 3) a resposta velha chega.
    for (const interval of dom.intervals) if (interval.fn) await act(async () => interval.fn!());
    const block = elements(container, (el) => el.localName === "button" && el.hasAttribute("aria-pressed") && /^Rejeitada/.test(el.getAttribute("aria-label") ?? ""))[0];
    await press(block);
    assert.deepEqual(rowKeys(container), ["doc-rej"], "o filtro mostra só a rejeitada");
    assert.ok(release, "a atualização automática ficou pendurada");
    await act(async () => release!());
    await settle();
    assert.deepEqual(rowKeys(container), ["doc-rej"], "a resposta velha não sobrescreve o filtro");
  } finally {
    await unmount();
  }
});

const LINES = [
  { id: "chg-rej", kindLabel: "Diária", description: null, serviceCatalogName: "Diária de pátio", periodSeq: null, totalAmount: "40.00", settledAt: "2026-12-19T10:00:00.000Z" },
  { id: "chg-new", kindLabel: "Remoção", description: null, serviceCatalogName: "Remoção", periodSeq: null, totalAmount: "120.00", settledAt: "2026-12-19T10:00:00.000Z" },
];

test("[CA-03] na ficha, 'Emitir' só aparece com a ação E a tela; o pedido vai filtrado pelo processo", async () => {
  for (const [permissions, expected] of [[READ, false], [[...READ, "fiscal_documents:issue"], false], [ISSUE, true]] as const) {
    const { container, unmount } = await mount(h(NfseProcessPanel, { processId: "proc-1", released: true, lines: LINES, appearance: "B" }), permissions);
    try {
      assert.ok(calls.some((c) => c.url.startsWith("/fiscal/documents?") && c.url.includes("processId=proc-1")), "o filtro do processo vai ao servidor");
      assert.equal(buttonsWith(container, /^Emitir/).length > 0, expected, `perfil ${permissions.join(",")}`);
    } finally {
      await unmount();
    }
  }
});

test("02c-R · a ficha sugere o tomador do recibo sem escolher por quem emite", async () => {
  for (const [owner, driver, expected] of [
    [true, true, "Proprietário"],
    [false, true, "Condutor"],
    [false, false, null],
  ] as const) {
    override = (call) => call.method === "GET" && call.url === "/impound-processes/proc-1/nfse"
      ? json(200, { data: {
        withNoteTotal: "160.00", settledTotal: "160.00", reconciled: true, lines: [{ situation: "to_issue" }],
        recipients: [
          { role: "OWNER", present: owner, foreign: false, missing: [] },
          { role: "ATTORNEY", present: true, foreign: false, missing: [] },
          { role: "DRIVER", present: driver, foreign: false, missing: [] },
        ],
      } })
      : null;
    const { container, unmount } = await mount(h(NfseProcessPanel, {
      processId: "proc-1", released: true, lines: LINES, appearance: "C",
    }), ISSUE);
    try {
      assert.ok(calls.some((call) => call.method === "GET" && call.url === "/impound-processes/proc-1/nfse"));
      const suggestions = elements(container, (node) => node.hasAttribute("data-tomador-sugerido"));
      assert.deepEqual(suggestions.map(text), expected ? ["Sugestão do recibo: " + expected + "."] : []);
      const radios = elements(container, (node) => node.localName === "input" && propsOf(node).type === "radio" && propsOf(node).name === "nfse-recipient");
      assert.equal(radios.length, 3);
      assert.ok(radios.every((node) => propsOf(node).checked === false));
      assert.ok(!calls.some((call) => call.method === "POST"));
    } finally {
      await unmount();
    }
  }
});

test("02c-R · a liberação conta só a pendência do ato e informa recusas à parte", async () => {
  for (const releasePending of [true, false]) {
    override = (call) => call.method === "GET" && call.url === "/impound-processes/proc-1/nfse"
      ? json(200, { data: {
        withNoteTotal: "160.00", settledTotal: "160.00", reconciled: true,
        lines: [{ chargeId: "chg-new", situation: "to_issue", releasePending }],
      } })
      : null;
    const { container, unmount } = await mount(h(NfseReleaseTrigger, { processId: "proc-1", lines: LINES }), ISSUE);
    try {
      const banner = elements(container, (node) => node.hasAttribute("data-gatilho-nfse"))[0];
      assert.ok(banner);
      const message = text(banner);
      assert.match(message, /1 rejeitada/);
      if (releasePending) assert.match(message, /1 nota de serviço a emitir/);
      else assert.doesNotMatch(message, /nota de serviço a emitir/);
      assert.ok(!calls.some((call) => call.method === "POST"));
    } finally {
      await unmount();
    }
  }
});

test("02c · A emitir filtra a ficha sem emitir e o segundo clique limpa", async () => {
  const { container, unmount } = await mount(h(NfseProcessPanel, { processId: "proc-1", released: true, lines: LINES, appearance: "C" }), READ);
  try {
    const card = () => buttonsWith(container, /A emitir/)[0];
    assert.match(text(container), /Diária de pátio/);
    await press(card());
    assert.doesNotMatch(text(container), /Diária de pátio/);
    assert.match(text(container), /Remoção/);
    await press(card());
    assert.match(text(container), /Diária de pátio/);
    assert.equal(calls.some(call => call.method === "POST"), false);
  } finally {
    await unmount();
  }
});

test("02c · filtro sem serviços explica como voltar à lista completa", async () => {
  override = call => call.url.startsWith("/fiscal/documents?")
    ? json(200, { ...PAGE, data: { ...PAGE.data, items: DOCS.filter(item => item.id !== "doc-stuck") } })
    : null;
  const { container, unmount } = await mount(h(NfseProcessPanel, { processId: "proc-1", released: true, lines: LINES, appearance: "C" }), READ);
  try {
    await press(buttonsWith(container, /Em andamento/)[0]);
    assert.match(text(container), /Nenhum serviço nesta situação/);
    await press(buttonsWith(container, /Mostrar todos os serviços/)[0]);
    assert.match(text(container), /Remoção/);
  } finally {
    await unmount();
  }
});
