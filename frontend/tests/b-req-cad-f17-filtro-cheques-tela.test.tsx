import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toChequeDto, toChequeListDto } from "../../src/modules/cheques/cheque.dto";
import type { Cheque as ServerCheque } from "../../src/modules/cheques/cheque.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// CADASTROS F17 (tela) — o controle "Sem bom-para" da tela de Cheques REAL: o filtro é do SERVIDOR
// (`GET /cheques?missing_settlement=true`), vale antes da paginação, reinicia o offset, conserva os demais filtros e o
// total mostrado é o que o servidor devolve. A rede é dublada com os bytes do DTO do servidor e o dublê filtra ANTES de
// paginar, como o repositório.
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
const { ChequesPage } = await import("../src/modules/finance/cheques/ChequesPage");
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

const TENANT_ID = "org-cheques-f17";
const FINANCE = ["cheques:read", "financial_accounts:read"];
const at = new Date("2026-11-01T12:00:00.000Z");

function serverCheque(over: Partial<ServerCheque>): ServerCheque {
  return { id: "chq-x", tenantId: TENANT_ID, accountId: "acc-bb", direction: "received", chequeNumber: "000100", bank: "Banco do Brasil", amount: 100, currency: "BRL", status: "registered", createdAt: at, updatedAt: at, ...over };
}

// 25 cheques com data e 23 antigos sem data nem "à vista", todos recebidos e registrados, mais 1 depositado sem data.
const WITH_DATE = Array.from({ length: 25 }, (_, i) => serverCheque({ id: `com-${i}`, chequeNumber: `C${i}`, dueDate: new Date("2026-11-09T03:00:00.000Z"), isSight: false }));
const WITHOUT = Array.from({ length: 23 }, (_, i) => serverCheque({ id: `sem-${i}`, chequeNumber: `S${i}` }));
const DEPOSITED = [serverCheque({ id: "sem-dep", chequeNumber: "SD", status: "deposited" })];
const FIXTURE: ServerCheque[] = [...WITH_DATE, ...WITHOUT, ...DEPOSITED];

const SUMMARY = {
  receivable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  payable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-11", inflow: 0, outflow: 0 },
  cash: { totalBalance: 0, accountCount: 1, currency: "BRL" },
  cheques: { pendingReceivedCount: 49, pendingReceivedAmount: 4900, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 0, linkedPendingAmount: 0 },
  cashFlow: [],
  recentTitles: [],
};
const ACCOUNTS = { items: [{ id: "acc-bb", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 0, bankName: "BB", status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } };

type Override = (url: URL) => Promise<Response> | null;
const calls: URL[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function listResponse(url: URL): Response {
  const q = url.searchParams;
  const limit = Number(q.get("limit") ?? 20);
  const offset = Number(q.get("offset") ?? 0);
  const rows = FIXTURE.filter(
    (c) =>
      (!q.get("status") || c.status === q.get("status")) &&
      (!q.get("direction") || c.direction === q.get("direction")) &&
      (!q.get("account_id") || c.accountId === q.get("account_id")) &&
      (q.get("missing_settlement") !== "true" || (c.dueDate == null && c.isSight !== true)),
  );
  return json(200, toChequeListDto({ items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }));
}

function installFetch(override?: Override) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    calls.push(url);
    const custom = override?.(url);
    if (custom) return custom;
    if (url.pathname === "/cheques") return listResponse(url);
    const one = /^\/cheques\/([^/]+)$/.exec(url.pathname);
    if (one) return json(200, { data: toChequeDto(FIXTURE.find((c) => c.id === one[1])!) });
    if (url.pathname === "/financial-summary") return json(200, { data: SUMMARY });
    if (url.pathname === "/financial-accounts") return json(200, ACCOUNTS);
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

async function mount(override?: Override) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...FINANCE] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions: FINANCE, enabledModules: ["dashboard", "finance"], scope: "tenant" }),
  );
  installFetch(override);
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/finance/cheques"] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), h(ChequesPage))))),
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

const rowKeys = (c: MiniDomNode) => elements(c, (el) => el.localName === "tr" && el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key")!);
const button = (c: MiniDomNode, label: string) => elements(c, (el) => el.localName === "button" && text(el).trim() === label)[0];
const toggle = (c: MiniDomNode) => button(c, "Sem bom-para")!;
const byAria = (c: MiniDomNode, start: string) => elements(c, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith(start))[0];
const range = (c: MiniDomNode) => text(elements(c, (el) => el.getAttribute("class") === "pat-pager__range")[0]!);
const pageCalls = () => calls.filter((u) => u.pathname === "/cheques" && u.searchParams.get("limit") === "20");
const lastPageCall = () => pageCalls().at(-1)!;
// A escolha da aparência vale na sessão (cópia em memória): os casos abaixo partem sempre da A.
// O rótulo da A se repete em outras telas do menu: o item sai do grupo "Cheques".
const menuItem = (c: MiniDomNode, label: string) =>
  elements(c, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-cheques")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label)))[0];
const chooseA = (c: MiniDomNode) => press(menuItem(c, "A · Abas do Financeiro"));
const next = (c: MiniDomNode) => elements(c, (el) => el.localName === "button" && text(el).trim() === "Próxima")[0];

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => {
    (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

test("T-F17-UI o parâmetro vai ao servidor, o offset recomeça e o total é o do servidor, página por página", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(toggle(container).getAttribute("aria-pressed"), "false");
    await press(next(container));
    assert.equal(lastPageCall().searchParams.get("offset"), "20", "estava na 2ª página antes de filtrar");

    await press(toggle(container));
    assert.equal(lastPageCall().searchParams.get("missing_settlement"), "true");
    assert.equal(lastPageCall().searchParams.get("offset"), null, "alternar o filtro volta à 1ª página");
    assert.equal(toggle(container).getAttribute("aria-pressed"), "true");
    assert.equal(range(container), "1–20 de 24 cheques", "total retornado pelo servidor");
    assert.equal(rowKeys(container).length, 20);
    assert.ok(rowKeys(container).every((key) => key.startsWith("sem-")), "só cheques sem bom-para");
    assert.match(text(container), /Sem bom-para/);
    assert.match(text(container), /Filtro: sem bom-para/);

    await press(next(container));
    assert.equal(lastPageCall().searchParams.get("missing_settlement"), "true", "a 2ª página conserva o filtro");
    assert.equal(range(container), "21–24 de 24 cheques");
    assert.equal(rowKeys(container).length, 4);

    await press(toggle(container));
    assert.equal(lastPageCall().searchParams.get("missing_settlement"), null);
    assert.equal(lastPageCall().searchParams.get("offset"), null);
    assert.equal(range(container), "1–20 de 49 cheques");
  } finally {
    await unmount();
  }
});

test("T-F17-UI conserva direção, conta e situação; pendentes pede o filtro nas DUAS consultas", async () => {
  const { container, unmount } = await mount();
  try {
    await press(elements(container, (el) => el.getAttribute("role") === "tab" && text(el) === "A receber")[0]);
    await press(byAria(container, "Registrado:"));
    await press(toggle(container));
    const q = lastPageCall().searchParams;
    assert.equal(q.get("direction"), "received");
    assert.equal(q.get("status"), "registered");
    assert.equal(q.get("missing_settlement"), "true");

    // Um bloco mostra o número da situação inteira: clicar nele tira o "sem bom-para" (a lista bate com o número).
    await press(byAria(container, "Depositado:"));
    assert.equal(lastPageCall().searchParams.get("missing_settlement"), null);
    assert.equal(toggle(container).getAttribute("aria-pressed"), "false");

    await press(byAria(container, "A receber pendentes:"));
    const before = calls.length;
    await press(toggle(container));
    const pending = calls.slice(before).filter((u) => u.pathname === "/cheques" && u.searchParams.get("limit") === "100");
    assert.deepEqual(pending.map((u) => u.searchParams.get("status")).sort(), ["deposited", "registered"]);
    assert.ok(pending.every((u) => u.searchParams.get("missing_settlement") === "true" && u.searchParams.get("direction") === "received"));
    assert.equal(rowKeys(container).length, 24);
    assert.match(text(container), /Pendentes: 23 registrados e 1 depositados\./);
    assert.equal(byAria(container, "A receber pendentes:")!.getAttribute("aria-pressed"), "false", "o indicador não é o mesmo recorte");

    await press(elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Limpar o filtro da lista")[0]);
    assert.equal(toggle(container).getAttribute("aria-pressed"), "false");
  } finally {
    await unmount();
  }
});

test("T-F17-UI o controle existe e filtra nas três aparências", async () => {
  const { container, unmount } = await mount();
  try {
    for (const label of ["B · Visão analítica", "C · Agenda do bom para"]) {
      await press(menuItem(container, label));
      assert.equal(toggle(container).getAttribute("aria-pressed"), "false", label);
      const before = calls.length;
      await press(toggle(container));
      assert.ok(calls.slice(before).some((u) => u.pathname === "/cheques" && u.searchParams.get("missing_settlement") === "true"), label);
      assert.ok(rowKeys(container).length > 0 && rowKeys(container).every((key) => key.startsWith("sem-")), label);
      await press(toggle(container));
    }
  } finally {
    await unmount();
  }
});

test("T-F17-UI resposta atrasada do filtro ligado não substitui a lista depois de desligar; vazio e erro ditos", async () => {
  let release: (() => void) | null = null;
  let hold = true;
  const { container, unmount } = await mount((url) => {
    if (url.pathname !== "/cheques" || url.searchParams.get("limit") !== "20" || url.searchParams.get("missing_settlement") !== "true" || !hold) return null;
    return new Promise<Response>((resolve) => {
      release = () => resolve(listResponse(url));
    });
  });
  try {
    await chooseA(container);
    await press(toggle(container));
    assert.ok(release, "a consulta filtrada ficou em voo");
    await press(toggle(container));
    await act(async () => release!());
    await settle();
    assert.equal(range(container), "1–20 de 49 cheques", "a resposta antiga foi descartada");
    assert.ok(rowKeys(container).some((key) => key.startsWith("com-")));
    hold = false;
  } finally {
    await unmount();
  }
});

test("T-F17-UI filtro sem resultado diz 'com este filtro' e falha do servidor não vira lista vazia", async () => {
  let mode: "empty" | "fail" = "empty";
  const { container, unmount } = await mount((url) => {
    if (url.pathname !== "/cheques" || url.searchParams.get("missing_settlement") !== "true") return null;
    return Promise.resolve(mode === "empty" ? json(200, toChequeListDto({ items: [], total: 0, limit: 20, offset: 0 })) : json(500, { error: { code: "X", reason: "x", message: "x" } }));
  });
  try {
    await chooseA(container);
    await press(toggle(container));
    assert.match(text(container), /Nenhum cheque com este filtro\./);
    await press(toggle(container));
    mode = "fail";
    await press(toggle(container));
    assert.match(text(container), /Não foi possível carregar os cheques/);
    assert.doesNotMatch(text(container), /Nenhum cheque com este filtro/);
  } finally {
    await unmount();
  }
});
