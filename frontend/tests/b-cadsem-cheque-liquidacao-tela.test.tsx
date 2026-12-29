import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toChequeDto, toChequeListDto } from "../../src/modules/cheques/cheque.dto";
import type { Cheque as ServerCheque } from "../../src/modules/cheques/cheque.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// CADASTROS F17 (tela): o cheque nasce "À vista" ou "Bom para" (com data), as recusas do servidor aparecem no campo
// certo e a edição manda só o que mudou. Tela REAL, rede dublada com os bytes do servidor.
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

const TENANT_ID = "org-cheques";
const FINANCE = ["cheques:read", "cheques:create", "cheques:update", "financial_entries:read", "financial_entries:create", "financial_accounts:read", "financial_titles:read"];

const at = new Date("2026-11-01T12:00:00.000Z");
function serverCheque(over: Partial<ServerCheque>): ServerCheque {
  return { id: "chq-x", tenantId: TENANT_ID, accountId: "acc-bb", direction: "received", chequeNumber: "000100", bank: "Banco do Brasil", amount: 100, currency: "BRL", status: "registered", createdAt: at, updatedAt: at, ...over };
}

const FIXTURE: ServerCheque[] = [
  serverCheque({ id: "chq-data", chequeNumber: "010245", dueDate: new Date("2026-11-09T03:00:00.000Z"), isSight: false }),
  serverCheque({ id: "chq-vista", chequeNumber: "087120", isSight: true }),
];
const SUMMARY = {
  receivable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  payable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-11", inflow: 0, outflow: 0 },
  cash: { totalBalance: 0, accountCount: 1, currency: "BRL" },
  cheques: { pendingReceivedCount: 2, pendingReceivedAmount: 5550, pendingIssuedCount: 1, pendingIssuedAmount: 760, linkedPendingCount: 0, linkedPendingAmount: 0 },
  cashFlow: [],
  recentTitles: [],
};
const ACCOUNTS = { items: [{ id: "acc-bb", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 0, bankName: "BB", status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } };

type Call = { readonly method: string; readonly url: string; readonly body: unknown };
type Override = (call: Call) => Response | Promise<Response> | null;
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function listResponse(url: URL): Response {
  const status = url.searchParams.get("status");
  const direction = url.searchParams.get("direction");
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const rows = FIXTURE.filter((c) => (!status || c.status === status) && (!direction || c.direction === direction));
  return json(200, toChequeListDto({ items: rows.slice(offset, offset + limit), total: rows.length, limit, offset }));
}

function installFetch(override?: Override) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call: Call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const custom = await override?.(call);
    if (custom) return custom;
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (call.method === "GET" && path === "/cheques") return listResponse(parsed);
    const one = /^\/cheques\/([^/]+)$/.exec(path);
    if (call.method === "GET" && one) {
      const found = FIXTURE.find((c) => c.id === one[1]);
      return found ? json(200, { data: toChequeDto(found) }) : json(404, { error: { code: "NOT_FOUND", reason: "cheque_not_found", message: "x" } });
    }
    if (call.method === "GET" && path === "/financial-summary") return json(200, { data: SUMMARY });
    if (call.method === "GET" && path === "/financial-accounts") return json(200, ACCOUNTS);
    if (call.method === "GET" && /^\/financial-accounts\/[^/]+\/balance$/.test(path)) return json(200, { data: { accountId: "acc-bb", currency: "BRL", openingBalance: 0, in: 0, out: 0, balance: 0 } });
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

async function mount(options: { override?: Override; permissions?: readonly string[]; settleAfter?: boolean } = {}) {
  seed(options.permissions ?? FINANCE);
  installFetch(options.override);
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/finance/cheques"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ChequesPage))))));
  });
  if (options.settleAfter !== false) await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const button = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const dialog = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog")[0];
const clickProps = (el: MiniDomElement) => ({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => {
    (propsOf(el).onClick as (ev: unknown) => void)(clickProps(el));
  });
  await settle();
}

const named = (container: MiniDomNode, name: string, value?: string) =>
  elements(dialog(container)!, (el) => propsOf(el).name === name && (value === undefined || propsOf(el).value === value))[0];

async function change(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  await act(async () => {
    (propsOf(el).onChange as (ev: unknown) => void)({ currentTarget: { value, checked: true }, target: { value, checked: true } });
  });
}

async function submit(container: MiniDomNode) {
  const form = elements(dialog(container)!, (el) => el.localName === "form")[0]!;
  await act(async () => {
    (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}

const fieldText = (container: MiniDomNode, campo: string) => text(elements(dialog(container)!, (el) => el.getAttribute("data-campo") === campo)[0]!);
const writes = () => calls.filter((c) => c.method !== "GET");

async function openRegister(override?: Override) {
  const mounted = await mount({ override });
  await press(button(mounted.container, "Registrar cheque"));
  await change(named(mounted.container, "cheque_number"), "123");
  await change(named(mounted.container, "bank"), "Sicredi");
  await change(named(mounted.container, "amount"), "10,00");
  return mounted;
}

const refuse = (status: number, reason: string): Override => (call) => (call.method === "GET" ? null : json(status, { error: { code: "X", reason, message: "x" } }));

test("registrar exige a escolha e, no 'Bom para', a data; o erro fica no campo da liquidação", async () => {
  const { container, unmount } = await openRegister();
  await submit(container);
  assert.match(fieldText(container, "liquidacao"), /Escolha À vista ou Bom para\./);
  await change(named(container, "settlement", "date"), "date");
  await submit(container);
  assert.match(fieldText(container, "liquidacao"), /Informe a data do Bom para\./);
  assert.equal(writes().length, 0);
  await unmount();
});

test("'À vista' manda is_sight sem data; 'Bom para' manda a data", async () => {
  const sight = await openRegister();
  await change(named(sight.container, "settlement", "sight"), "sight");
  await submit(sight.container);
  const first = writes()[0]!.body as Record<string, unknown>;
  assert.equal(first.is_sight, true);
  assert.equal("due_date" in first, false);
  await sight.unmount();

  const dated = await openRegister();
  await change(named(dated.container, "settlement", "date"), "date");
  await change(named(dated.container, "due_date"), "2027-01-15");
  await submit(dated.container);
  const second = writes()[0]!.body as Record<string, unknown>;
  assert.equal(second.due_date, "2027-01-15");
  assert.equal("is_sight" in second, false);
  await dated.unmount();
});

test("as recusas do servidor aparecem no campo certo, sem 'o cheque mudou'", async () => {
  for (const [status, reason, campo, message] of [
    [409, "cheque_number_exists", "numero", /Já existe um cheque com este número nesta conta\./],
    [422, "cheque_settlement_required", "liquidacao", /Escolha À vista ou Bom para\./],
    [422, "cheque_settlement_conflict", "liquidacao", /não os dois/],
    [409, "cheque_settlement_locked", "liquidacao", /precisa continuar/],
  ] as const) {
    const { container, unmount } = await openRegister(refuse(status, reason));
    await change(named(container, "settlement", "sight"), "sight");
    const reads = () => calls.filter((c) => c.method === "GET" && c.url.startsWith("/cheques?")).length;
    const before = reads();
    await submit(container);
    assert.equal(reads(), before, `${reason}: recusa de campo não relê a lista`);
    assert.match(fieldText(container, campo), message, reason);
    assert.doesNotMatch(text(container), /O cheque mudou/, reason);
    await unmount();
  }
});

test("editar manda só o que mudou; trocar data por 'À vista' limpa a data", async () => {
  const bank = await mount();
  await press(row(bank.container, "chq-data"));
  await press(button(bank.container, "Editar"));
  await change(named(bank.container, "bank"), "Itaú");
  await submit(bank.container);
  assert.deepEqual(writes()[0]!.body, { bank: "Itaú" });
  await bank.unmount();

  const swap = await mount();
  await press(row(swap.container, "chq-data"));
  await press(button(swap.container, "Editar"));
  await change(named(swap.container, "settlement", "sight"), "sight");
  await submit(swap.container);
  assert.deepEqual(writes()[0]!.body, { is_sight: true, due_date: null });
  await swap.unmount();

  const back = await mount();
  await press(row(back.container, "chq-vista"));
  await press(button(back.container, "Editar"));
  await change(named(back.container, "settlement", "date"), "date");
  await change(named(back.container, "due_date"), "2027-02-01");
  await submit(back.container);
  assert.deepEqual(writes()[0]!.body, { is_sight: false, due_date: "2027-02-01" });
  await back.unmount();
});

test("o cheque à vista aparece como 'À vista' na linha e no detalhe", async () => {
  const { container, unmount } = await mount();
  assert.match(text(row(container, "chq-vista")!), /À vista/);
  await press(row(container, "chq-vista"));
  assert.match(text(elements(container, (el) => el.getAttribute("data-detalhe-de") === "chq-vista")[0]!), /À vista/);
  await unmount();
});

test("escolher o título não troca o valor digitado: avisa o saldo e só troca no clique", async () => {
  const at = "2026-11-01T12:00:00.000Z";
  const openTitle = (id: string, openBalanceCents: number) => ({ id, direction: "receivable", partyType: "customer", partyName: `Cliente ${id}`, amount: 900, paidAmount: 0, abatementAmount: 0, openBalanceCents, currency: "BRL", dueDate: "2026-11-20T00:00:00.000Z", status: "open", createdAt: at, updatedAt: at });
  const titles: Override = (call) => (call.method === "GET" && call.url.startsWith("/financial-titles?") ? json(200, { items: [openTitle("t1", 34550), openTitle("t2", 1000)], pagination: { limit: 100, offset: 0, total: 2 } }) : null);
  const { container, unmount } = await openRegister(titles);
  const amount = () => propsOf(named(container, "amount")!).value;
  const notice = /O valor digitado foi mantido\. O saldo em aberto deste título é R\$\s345,50/;
  await change(named(container, "title_id"), "t1");
  assert.equal(amount(), "10,00", "o valor digitado fica");
  assert.match(text(dialog(container)!), notice);
  const use = () => elements(dialog(container)!, (el) => el.localName === "button" && /^Usar R\$\s345,50$/.test(text(el).trim()))[0];
  await press(use());
  assert.equal(amount(), "345,50");
  assert.doesNotMatch(text(dialog(container)!), notice);
  await change(named(container, "title_id"), "t2");
  assert.equal(amount(), "10,00", "valor aceito da tela, não digitado: acompanha o título");
  await change(named(container, "amount"), "10,00");
  await change(named(container, "title_id"), "t2");
  assert.equal(use(), undefined, "valor digitado igual ao saldo não avisa");
  await change(named(container, "amount"), "");
  await change(named(container, "title_id"), "t1");
  assert.equal(amount(), "345,50", "sem valor digitado, a sugestão entra");
  await unmount();
});
