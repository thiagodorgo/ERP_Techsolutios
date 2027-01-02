import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M04-05 (05b) — aceite da janela de quitação: o que faltava provar. O corpo enviado, as recusas e o reenvio (T-B-01,
// T-B-05 e T-B-06) já têm prova em `b-fecha-balcao-quitacao.test.tsx`; o adaptador e as aparências (T-B-02 e T-B-08), em
// `leg-quitacao-recebimento.test.tsx`. Aqui: a moldura e o foco, o valor que envelheceu, a chave de cada abertura, as portas
// (T-B-03) e o caminho até o recibo e o extrato do Financeiro (T-B-07).
// Monta a janela REAL no DOM mínimo; o `fetch` é o único dublê. Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: unknown) => void tab.set(key, String(value)),
  removeItem: (key: string) => void tab.delete(key),
};
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));

// O prazo de validade do valor é o único relógio de 5 minutos da janela: o teste o guarda e o dispara quando quer.
const FIVE_MINUTES = 5 * 60_000;
const realSetTimeout = globalThis.setTimeout;
const expiries = new Map<object, () => void>();
globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== FIVE_MINUTES) return realSetTimeout(fn, ms, ...(rest as []));
  const handle = realSetTimeout(() => undefined, 0);
  expiries.set(handle, fn);
  return handle;
}) as typeof setTimeout;
const realClearTimeout = globalThis.clearTimeout;
globalThis.clearTimeout = ((handle: object) => {
  expiries.delete(handle);
  realClearTimeout(handle as never);
}) as typeof clearTimeout;
const realNow = Date.now;
after(() => {
  console.error = originalConsoleError;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  Date.now = realNow;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { emptyFinancialSummary } = await import("../src/modules/finance/dashboard/financial-summary.types");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { useFinanceStatementAccess } = await import("../src/modules/finance/pages/financeiro.access");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { QuitacaoModal } = await import("../src/modules/patios/release/components/QuitacaoModal");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { entriesFiltersFor, readFinanceState } = await import("../src/modules/finance/pages/financeiro.state");
const { entriesListPath } = await import("../src/modules/finance/entries/financial-entries.service");
const { parseOptionalFilterDate } = await import("../../src/modules/financial-entries/financial-entry.validators");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => realSetTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const ENTRY_ID = "550e8400-e29b-41d4-a716-446655440001";
const PROCESS = { id: PID, vehiclePlate: "TST0A00", vehicleBrand: "Marca", vehicleModel: "Modelo", yardId: "yard-1" };
const PERMISSIONS = ["impound:read", "charging:read", "charging:settle", "screen:impound_settlement"];
const PREVIEW = {
  kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 0, account: { id: "acc-1", name: "Conta do pátio" },
  accountProblem: null, today: "2026-12-22", earliestPaidOn: "2026-12-20", cashSessionOpen: null,
};
const SETTLED = {
  data: {
    settledTotal: "300.00", settledCount: 3, estornoCount: 0, chargeIds: ["c-1"], replayed: false,
    settlement: { id: "s-1", titleId: "t-1", entryId: ENTRY_ID, accountId: "acc-1", paymentMethod: "pix", amount: "300.00", currency: "BRL", paidAt: "2026-12-22T13:05:00.000Z" },
  },
};

type Reply = { readonly status: number; readonly body: unknown } | "offline" | Promise<Reply>;
const ok = (body: unknown): Reply => ({ status: 200, body });
const preview = (over: Record<string, unknown> = {}): Reply => ok({ data: { ...PREVIEW, ...over } });
const refusal = (status: number, reason: string): Reply => ({ status, body: { error: { code: "CHARGE_CONFLICT", reason } } });
let previews: Reply[] = [];
let settles: Reply[] = [];
let sent: Record<string, unknown>[] = [];
let reads = 0;
let calls: string[] = [];
let entryQueries: URLSearchParams[] = [];
let accountLocation: "first-page" | "later-page" | "missing" = "first-page";
let entryLocation: "first-page" | "later-page" | "missing" | "other-day" = "first-page";
const paymentEntry = () => ({
  id: ENTRY_ID, accountId: ACCOUNT, direction: "in", amount: 300, currency: "BRL", paymentMethod: "pix",
  occurredAt: "2026-12-23T02:59:59.999Z", competencia: "2026-12", description: "Pagamento do pátio", reconciled: false, active: true,
});


const RECEIPT = {
  version: 1, id: "s-1", processId: PID, titleId: "t-1", entryId: "e-1", originalAmount: "300.00", paidAmount: "300.00", paidAt: "2026-12-22T13:05:00.000Z",
  paymentMethod: "pix", accountId: "acc-1", currency: "BRL", partyName: "PESSOA FICTÍCIA", note: null, settledTotal: "300.00",
  lines: [{ chargeId: "c-1", kind: "REMOVAL", kindLabel: "Remoção", refDate: null, description: "Remoção do veículo", amount: "300.00" }],
  reversal: null,
};
const RELEASE = { id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" };

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const path = url.pathname;
  calls.push(`${init?.method ?? "GET"} ${path}`);
  let queue: Reply[] = [];
  if (path.endsWith("/charges/settlement-preview")) {
    reads++;
    queue = previews;
  } else if (path.endsWith("/charges/settle")) {
    sent.push(JSON.parse(String(init?.body)));
    queue = settles;
  } else if (path.endsWith("/release")) queue = [ok({ data: RELEASE, checks: [] })];
  else if (path.endsWith("/settlement-receipts")) queue = [ok({ data: [] })];
  else if (path.endsWith("/settlement-receipt/s-1")) queue = [ok({ data: RECEIPT })];
  else if (path === "/financial-summary") queue = [ok({ data: emptyFinancialSummary() })];
  else if (path === "/financial-accounts") {
    const items = accountLocation === "first-page" ? [PAYMENT_ACCOUNT] : [OTHER_ACCOUNT];
    queue = [ok({ items, pagination: { limit: 100, offset: 0, total: accountLocation === "later-page" ? 101 : 1 } })];
  } else if (path === "/financial-accounts/" + ACCOUNT && accountLocation === "later-page") {
    queue = [ok({ data: PAYMENT_ACCOUNT })];
  } else if (path === "/financial-entries") {
    entryQueries.push(url.searchParams);
    const movements = entryLocation === "first-page" ? [paymentEntry()] : [
      ...Array.from({ length: entryLocation === "later-page" ? 101 : 102 }, (_, index) => ({ ...paymentEntry(), id: `other-${index}`, description: "Outro movimento" })),
      ...(entryLocation === "later-page" ? [paymentEntry()] : []),
    ];
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const items = url.searchParams.get("account_id") === ACCOUNT ? movements.slice(offset, offset + 100) : [];
    queue = [ok({ items, pagination: { limit: 100, offset, total: url.searchParams.get("account_id") === ACCOUNT ? movements.length : 0 } })];
  } else if (path === "/financial-entries/" + ENTRY_ID && entryLocation !== "missing") {
    queue = [ok({ data: entryLocation === "other-day" ? { ...paymentEntry(), occurredAt: "2026-12-23T13:05:00.000Z" } : paymentEntry() })];
  } else if (path === "/financial-titles" || path === "/financial-entries/aggregate") queue = [ok({ items: [] })];
  else queue = [{ status: 404, body: { error: { code: "NOT_FOUND", reason: "not_found" } } }];
  const reply = await (queue.length > 1 ? queue.shift() : queue[0]);
  if (!reply) throw new Error(`sem resposta prevista: ${path}`);
  if (reply === "offline") throw new TypeError("Failed to fetch");
  const { status, body } = reply as { status: number; body: unknown };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

/** Uma página com o botão que abre a janela, como no cartão Quitação. */
function Page() {
  const canOpenStatement = useFinanceStatementAccess();
  const [open, setOpen] = React.useState(false);
  return h(React.Fragment, null,
    h("button", { type: "button", "data-abre": "", onClick: () => setOpen(true) }, "Registrar quitação"),
    open ? h(QuitacaoModal, { process: PROCESS as never, context: {}, canOpenStatement, canViewReceipt: false, canSeeOnlinePayment: false, onChanged: () => undefined, onClose: () => setOpen(false) }) : null);
}

/** O painel de Liberação de verdade, com as portas dele. */
const Panel = () => h(LiberacaoPanel, {
  process: { ...PROCESS, profileId: "p-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Em liberação", enteredAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-19T13:00:00.000Z" } as never,
  statement: null, context: {}, onDone: () => undefined,
});

async function mount(options: { previews: Reply[]; settles?: Reply[]; permissions?: readonly string[]; panel?: boolean; appearance?: "A" | "B" | "C"; accountLocation?: typeof accountLocation }) {
  const permissions = options.permissions ?? PERMISSIONS;
  previews = options.previews;
  settles = options.settles ?? [];
  sent = [];
  reads = 0;
  calls = [];
  entryQueries = [];
  accountLocation = options.accountLocation ?? "first-page";
  tab.clear();
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  dom.storage.set("techsol.aparencia.org-1.user-1", JSON.stringify({ financeiro: options.appearance ?? "A" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(options.panel ? Panel : Page)))))));
  await idle();
  if (!options.panel) await openWindow(container);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      dom.doc.activeElement = dom.doc.body;
    },
  };
}

const opener = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-abre") !== null)[0]!;
const dialog = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const said = (root: MiniDomNode) => text(dialog(root)!).replace(/\u00a0/g, " ");
const button = (root: MiniDomNode, label: RegExp) => elements(dialog(root)!, (el) => el.localName === "button" && label.test(el.getAttribute("aria-label") ?? text(el)))[0];
const field = (root: MiniDomNode, name: string) => elements(dialog(root)!, (el) => ["input", "textarea"].includes(el.localName) && propsOf(el).name === name);
const form = (root: MiniDomNode) => elements(dialog(root)!, (el) => el.localName === "form")[0];
const focused = () => dom.doc.activeElement;

async function openWindow(root: MiniDomNode) {
  opener(root).focus();
  await press(opener(root));
}
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "o botão existe");
  await act(async () => el.click());
  await idle();
}
async function key(name: string, shiftKey = false) {
  let stopped = false;
  await act(async () => void (dom.win.dispatchEvent as (event: unknown) => void)({ type: "keydown", key: name, shiftKey, preventDefault: () => (stopped = true) }));
  await idle();
  return stopped;
}
async function submit(root: MiniDomNode, times = 1) {
  const send = propsOf(form(root)!).onSubmit as (event: unknown) => void;
  await act(async () => {
    for (let i = 0; i < times; i++) send({ preventDefault() {} });
  });
  await idle();
}
async function chooseCounter(root: MiniDomNode) {
  const option = field(root, "meio").find(element => propsOf(element).value === "counter_received");
  assert.ok(option, "a opcao conjunta de balcao esta disponivel");
  await act(async () => (propsOf(option).onChange as () => void)());
}
async function expire() {
  assert.equal(expiries.size, 1, "há um prazo de validade correndo, e só um");
  await act(async () => [...expiries.values()].forEach((fn) => fn()));
  await idle();
}

const CSS = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const start = CSS.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, `a regra ${selector} existe`);
  return CSS.slice(start, CSS.indexOf("}", start));
};

test("T-B-04: pop-up paisagem mostra valor somente leitura, conta, meio, data e ações acessíveis", async (t) => {
  await t.test("três colunas na janela grande, valor fora de campo, tudo com rótulo e rodapé preso ao pé", async () => {
    const view = await mount({ previews: [preview()] });
    const window_ = dialog(view.container)!;
    assert.ok(hasClass(window_, "ui-modal--lg"), "a janela grande da biblioteca");
    assert.equal(window_.getAttribute("aria-modal"), "true");
    const columns = elements(window_, (el) => hasClass(el, "quitacao__colunas"))[0]!;
    assert.equal(columns.childNodes.length, 3);
    assert.match(said(view.container), /Total a receberR\$ 300,00/);
    assert.match(said(view.container), /Conta do pátioConta do pátio/);
    assert.deepEqual(field(view.container, "meio").map(el => propsOf(el).value), [
      "pix", "card", "counter_received", "transfer", "boleto", "cash",
    ]);
    assert.match(said(view.container), /Outra forma, no balc\u00e3o/);
    const fields = elements(window_, (el) => ["input", "textarea", "select"].includes(el.localName));
    assert.deepEqual([...new Set(fields.map((el) => propsOf(el).name))], ["meio", "data", "observacao"], "nem valor nem conta se digitam");
    for (const el of fields) assert.ok(el.closest("label") && text(el.closest("label")!).trim() !== "", `${String(propsOf(el).name)} tem rótulo`);
    const footer = form(view.container)!.lastChild as MiniDomElement;
    assert.ok(hasClass(footer, "quitacao__rodape"));
    assert.deepEqual(elements(footer, (el) => el.localName === "button").map(text), ["Cancelar", "Registrar R$\u00a0300,00"]);
    await view.unmount();

    assert.match(rule(".quitacao__rodape"), /position: sticky; bottom: 0;/, "o rodapé não rola");
    assert.match(rule(".ui-modal--lg > .ui-modal__body"), /overflow-y: auto;/, "quem rola é o miolo");
    assert.match(rule(".quitacao__colunas"), /grid-template-columns: minmax\(0, 4fr\) minmax\(0, 6fr\) minmax\(0, 4fr\)/);
  });

  await t.test("o foco entra na janela, dá a volta nas duas pontas e volta para quem abriu", async () => {
    const view = await mount({ previews: [preview()] });
    const root = view.container;
    const first = button(root, /^Fechar$/)!;
    const last = button(root, /^Registrar R\$/)!;
    assert.equal(focused(), field(root, "meio")[0], "entra na primeira escolha");

    first.focus();
    assert.equal(await key("Tab", true), true, "Shift+Tab no X não sai da janela");
    assert.equal(focused(), last);
    assert.equal(await key("Tab"), true, "Tab no último botão não sai da janela");
    assert.equal(focused(), first);
    assert.equal(await key("Tab"), false, "no meio do caminho, quem anda é o navegador");

    opener(root).focus();
    assert.equal(await key("Tab"), true, "foco que escapou volta");
    assert.ok(dialog(root)!.contains(focused()));

    await key("Escape");
    assert.equal(dialog(root), undefined);
    assert.equal(focused(), opener(root), "volta para o botão que abriu");
    await view.unmount();
  });

  await t.test("enviando, com os campos travados, o foco continua na janela", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const view = await mount({ previews: [preview()], settles: [new Promise<Reply>((resolve) => (answer = resolve))] });
    await chooseCounter(view.container);
    await submit(view.container);
    assert.match(said(view.container), /Registrando…/);
    assert.equal(focused(), dialog(view.container)!.querySelector("[data-quitacao]"));
    answer(ok(SETTLED));
    await idle();
    assert.match(said(view.container), /Quitação registrada/);
    assert.equal(text(focused()), "Fechar");
    await view.unmount();
  });
});

test("T-B-05: contas loading, empty, error, stale e sem acesso não permitem confirmar", async (t) => {
  const cannotConfirm = (root: MiniDomNode, state: string) => {
    assert.equal(form(root), undefined, `${state}: não há formulário para enviar`);
    assert.equal(button(root, /^Registrar/), undefined, `${state}: não há botão de registrar`);
  };

  await t.test("carregando, vazio, erro e sem acesso", async () => {
    const cases: readonly (readonly [string, Reply, RegExp])[] = [
      ["carregando", new Promise<Reply>(() => undefined), /Registrar quitação/],
      ["vazio", preview({ kind: "nothing_due", amount: "0.00", chargeCount: 0 }), /Nada em aberto/],
      ["erro", "offline", /Não foi possível carregar o valor a receber/],
      ["sem acesso", refusal(403, "permission_required"), /Valor não disponível para o seu perfil/],
    ];
    for (const [state, reply, phrase] of cases) {
      const view = await mount({ previews: [reply] });
      assert.match(said(view.container), phrase, state);
      cannotConfirm(view.container, state);
      assert.ok(dialog(view.container)!.contains(focused()), `${state}: o foco está na janela`);
      await view.unmount();
    }
  });

  await t.test("valor lido há 5 minutos: avisa, não envia, e só volta a registrar depois de atualizar", async () => {
    const view = await mount({ previews: [preview()], settles: [ok(SETTLED)] });
    const root = view.container;
    await chooseCounter(root);
    assert.doesNotMatch(said(root), /desatualizado/i);
    await expire();
    assert.match(said(root), /Valor desatualizado/);
    assert.equal(button(root, /^Registrar/), undefined);
    await submit(root, 2);
    assert.equal(sent.length, 0, "o botão que sobrou só relê");
    assert.equal(reads, 2, "dois cliques, uma leitura");
    assert.match(said(root), /Valor atualizado.*continua em R\$ 300,00/);
    assert.equal(propsOf(field(root, "meio").find((element) => propsOf(element).value === "counter_received")!).checked, true, "o que já estava preenchido fica");
    await submit(root);
    assert.equal(sent.length, 1);
    assert.match(said(root), /Quitação registrada/);
    await view.unmount();
  });

  await t.test("o valor mudou nesse tempo: mostra os dois e envia o novo", async () => {
    const view = await mount({ previews: [preview(), preview({ amount: "350.00", chargeCount: 4 })], settles: [ok(SETTLED)] });
    await chooseCounter(view.container);
    await expire();
    await submit(view.container);
    assert.match(said(view.container), /O valor mudou de R\$ 300,00 para R\$ 350,00/);
    await submit(view.container);
    assert.equal(sent[0]!.amount, "350.00");
    assert.equal(sent[0]!.payment_method, "counter_received");
    await view.unmount();
  });

  await t.test("não deu para atualizar: segue sem confirmar", async () => {
    const view = await mount({ previews: [preview(), "offline", preview()] });
    await expire();
    await submit(view.container);
    cannotConfirm(view.container, "falha ao atualizar");
    await press(button(view.container, /^Tentar de novo$/));
    assert.ok(button(view.container, /^Registrar R\$/));
    await view.unmount();
  });

  await t.test("computador que dormiu com a janela aberta: o relógio decide, mesmo sem o prazo ter disparado", async () => {
    const view = await mount({ previews: [preview()] });
    await chooseCounter(view.container);
    const opened = realNow();
    Date.now = () => opened + FIVE_MINUTES + 1_000;
    await submit(view.container);
    Date.now = realNow;
    assert.equal(sent.length, 0);
    assert.match(said(view.container), /Valor desatualizado/);
    await view.unmount();
  });
});

test("T-B-06: mesma abertura reutiliza client_action_id no erro/reenvio e nova abertura gera outra chave", async () => {
  const view = await mount({ previews: [preview()], settles: ["offline", refusal(422, "period_closed"), ok(SETTLED)] });
  const root = view.container;
  await chooseCounter(root);
  await submit(root, 2);
  assert.equal(sent.length, 1, "clique duplo, um envio");
  await expire();
  await press(button(root, /^Enviar de novo$/));
  assert.deepEqual(sent[1], sent[0], "o reenvio repete o mesmo pedido, ainda que o valor na tela já tenha 5 minutos");
  await view.unmount();

  const again = await mount({ previews: [preview()], settles: [refusal(422, "account_inactive")] });
  const keys: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    await chooseCounter(again.container);
    await submit(again.container);
    keys.push(sent.at(-1)!.client_action_id);
    await key("Escape");
    if (i === 0) await openWindow(again.container);
  }
  assert.match(String(keys[0]), /^[0-9a-f-]{36}$/);
  assert.notEqual(keys[0], keys[1], "nova abertura, outra chave");
  await again.unmount();
});

// O servidor é a autoridade: as portas saem da rota do ato, lida no código dele.
const ROUTES = readFileSync(new URL("../../src/modules/charging/charge.routes.ts", import.meta.url), "utf8");
const settleRoute = ROUTES.slice(ROUTES.indexOf('"/impound-processes/:processId/charges/settle"'));
const settleGates = [...settleRoute.slice(0, settleRoute.indexOf("handleAsyncRoute")).matchAll(/requirePermission\(([\w.]+)\)/g)].map((match) => match[1]);

const PAGE_LINKS = /Ver recebimento|Ver no extrato/;
const links = (root: MiniDomNode, label: RegExp) => elements(root, (el) => el.localName === "a" && label.test(text(el)));
const settleButton = (root: MiniDomNode) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Registrar quitação")[0];
const TITLE = "0f9b2c1d-1111-4222-8333-444455556666";
const ACCOUNT = "7d5b1f0e-0000-4000-8000-000000000001";
const PAYMENT_ACCOUNT = { id: ACCOUNT, name: "Conta do pátio", kind: "bank", isActive: true, currency: "BRL" };
const OTHER_ACCOUNT = { ...PAYMENT_ACCOUNT, id: "acc-banco", name: "Outra conta" };
const READ_ENTRIES = "financial_entries:read";
const READ_ACCOUNTS = "financial_accounts:read";
const READ_TITLES = "financial_titles:read";
const EXTRATO_SCREENS = ["screen:finance.statement", "screen:finance.reconciliation"];
const settledWith = (over: Record<string, unknown>) => ok({ data: { ...SETTLED.data, settlement: { ...SETTLED.data.settlement, titleId: TITLE, accountId: ACCOUNT, ...over } } });
const DAY_STATEMENT = `/finance?aba=ext&conta=${ACCOUNT}&filtro=dia%3A2026-12-22`;
const EXTRATO = `${DAY_STATEMENT}&lancamento=${ENTRY_ID}`;

/** Do cartão Quitação até a etapa final, pelo painel. */
async function settleFromPanel(permissions: readonly string[], reply: Reply = settledWith({}), first: Reply = preview({ account: { id: ACCOUNT, name: "Conta do pátio" } }), options: { appearance?: "A" | "B" | "C"; accountLocation?: typeof accountLocation } = {}) {
  const view = await mount({ previews: [first, preview({ kind: "nothing_due", amount: "0.00", chargeCount: 0 })], settles: [reply], permissions, panel: true, ...options });
  await press(settleButton(view.container));
  if (field(view.container, "meio")[0]) await chooseCounter(view.container);
  await submit(view.container);
  assert.match(said(view.container), /Quitação registrada|Acerto registrado/);
  return view;
}

test("T-B-03: gate exige as portas do servidor e conta legível; atalhos exigem leitura do destino", async (t) => {
  // O plano pedia uma terceira porta (financial_entries:create). A decisão D-DONO-2612-BALCAO-QUITA a tirou do servidor:
  // quem atende também quita. A tela segue o servidor.
  assert.deepEqual(settleGates, ["CHARGING_PERMISSIONS.settle", "M03_SCREEN_PERMISSIONS.settlement"], "se a rota mudar, a tela muda junto");

  await t.test("as duas portas bastam; sem qualquer uma, nem botão nem leitura do valor", async () => {
    for (const missing of [null, "charging:settle", "screen:impound_settlement"]) {
      const view = await mount({ previews: [preview()], permissions: PERMISSIONS.filter((key) => key !== missing), panel: true });
      assert.equal(settleButton(view.container) !== undefined, missing === null, `sem ${missing}`);
      assert.equal(reads, 0);
      await view.unmount();
    }
  });

  await t.test("escrita no Financeiro não dá nem tira a quitação", async () => {
    const view = await mount({ previews: [preview()], permissions: ["impound:read", "charging:read", "financial_entries:create", "financial_entries:read"], panel: true });
    assert.equal(settleButton(view.container), undefined);
    await view.unmount();
  });

  await t.test("sem conta que receba, não há como confirmar", async () => {
    const view = await mount({ previews: [preview({ account: null, accountProblem: "yard_account_missing" })], panel: true });
    await press(settleButton(view.container));
    await chooseCounter(view.container);
    await submit(view.container);
    assert.equal(propsOf(button(view.container, /^Registrar R\$/)!).disabled, true);
    assert.equal(sent.length, 0);
    await view.unmount();
  });

  await t.test("quitar não abre o livro: cada atalho pede a leitura do seu destino", async () => {
    const cases: readonly (readonly [string, readonly string[], number, number])[] = [
      ["só quitar", [], 0, 0],
      ["escreve e não lê", ["financial_entries:create"], 0, 0],
      ["lê títulos, não lê o livro", ["financial_titles:read"], 0, 0],
      ["só a leitura antiga da página", ["finance:read"], 0, 0],
      ["lê o livro sem contas", [READ_ENTRIES], 0, 0],
      ["lê títulos e o livro sem contas", [...EXTRATO_SCREENS, READ_ENTRIES, READ_TITLES], 1, 0],
      ["lê contas e o livro", [...EXTRATO_SCREENS, READ_ENTRIES, READ_ACCOUNTS], 0, 1],
    ];
    for (const [name, extra, receivable, statement] of cases) {
      const view = await settleFromPanel([...PERMISSIONS, ...extra]);
      const count = (root: MiniDomNode) => [links(root, /Ver recebimento/).length, links(root, /Ver no extrato/).length];
      try {
        assert.deepEqual(count(dialog(view.container)!), [receivable, statement], `${name}: na janela`);
        await press(button(view.container, /^Fechar$/));
        assert.deepEqual(count(view.container), [receivable, statement], `${name}: no cartão`);
      } finally {
        await view.unmount();
      }
    }
  });
});

test("T-B-07: sucesso usa settlement.id no GET detalhado e só oferece extrato da conta/data com leitura financeira", async (t) => {
  const ALL = [...PERMISSIONS, ...EXTRATO_SCREENS, "screen:financial_receipt_detail", READ_ENTRIES, READ_ACCOUNTS];
  const receiptReads = () => calls.filter((call) => call.includes("/settlement-receipt/"));

  await t.test("o recibo é o do ato, com pagador e item; o extrato abre na conta e no dia do pagamento", async () => {
    const view = await settleFromPanel(ALL);
    assert.deepEqual(links(dialog(view.container)!, /Ver no extrato/).map((el) => el.getAttribute("href")), [EXTRATO]);
    assert.deepEqual(receiptReads(), [], "nada é lido antes do pedido");
    await press(button(view.container, /^\s*Abrir recibo$/));
    assert.deepEqual(receiptReads(), [`GET /impound-processes/${PID}/settlement-receipt/s-1`]);
    assert.match(text(dom.doc.body), /PESSOA FICTÍCIA/);
    assert.match(text(dom.doc.body), /Remoção do veículo/);
    await view.unmount();
  });

  await t.test("o dia é o do servidor no fuso do negócio, não o do relógio universal", async () => {
    const view = await settleFromPanel(ALL, settledWith({ paidAt: "2026-12-23T02:59:59.999Z" }));
    assert.deepEqual(links(dialog(view.container)!, /Ver no extrato/).map((el) => el.getAttribute("href")), [EXTRATO]);
    await view.unmount();
  });

  await t.test("uma resposta antiga sem o ID mantém o link para o dia", async () => {
    const view = await settleFromPanel(ALL, settledWith({ entryId: undefined }));
    try {
      assert.deepEqual(links(dialog(view.container)!, /Ver no extrato/).map((el) => el.getAttribute("href")), [DAY_STATEMENT]);
    } finally {
      await view.unmount();
    }
  });

  await t.test("o extrato aberto pelo atalho inclui o lançamento, do primeiro ao último instante do dia", () => {
    const query = new URL(entriesListPath(entriesFiltersFor(readFinanceState(EXTRATO.slice(EXTRATO.indexOf("?"))))), "http://x").searchParams;
    assert.equal(query.get("account_id"), ACCOUNT);
    const from = parseOptionalFilterDate(query.get("from"))!; // o leitor do servidor
    const to = parseOptionalFilterDate(query.get("to"))!;
    const inside = (iso: string) => new Date(iso) >= from && new Date(iso) <= to;
    for (const iso of ["2026-12-22T03:00:00.000Z", "2026-12-22T13:05:00.000Z", "2026-12-23T02:59:59.999Z"]) assert.ok(inside(iso), `${iso} é do dia 22`);
    for (const iso of ["2026-12-22T02:59:59.999Z", "2026-12-23T03:00:00.000Z"]) assert.ok(!inside(iso), `${iso} é de outro dia`);
  });

  await t.test("acerto sem dinheiro: nem recibo, nem atalho, nem leitura", async () => {
    const zero = ok({ data: { settledTotal: "0.00", settledCount: 1, estornoCount: 1, chargeIds: ["c-1"], replayed: false, settlement: null } });
    const view = await settleFromPanel([...ALL, "financial_titles:read"], zero, preview({ kind: "reconciliation", amount: "0.00", chargeCount: 0, reversedDailyCount: 1 }));
    assert.equal(links(view.container, PAGE_LINKS).length, 0);
    assert.equal(button(view.container, /^\s*Abrir recibo$/), undefined);
    await press(button(view.container, /^Fechar$/));
    assert.equal(links(view.container, PAGE_LINKS).length, 0);
    assert.deepEqual(receiptReads(), []);
    await view.unmount();
  });

  await t.test("resposta sem conta ou com data ilegível: sem atalho, nunca um extrato errado", async () => {
    for (const over of [{ accountId: undefined }, { paidAt: "ontem" }, { paidAt: undefined }]) {
      const view = await settleFromPanel(ALL, settledWith(over));
      assert.equal(links(view.container, /Ver no extrato/).length, 0);
      await view.unmount();
    }
  });
});

/** Abre a URL no Financeiro real com o login e a preferência deixados pela quitação. */
async function openFinance(href: string, inspect: (container: MiniDomElement) => void) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const page = h(PermissionGuard, { permissions: [READ_ENTRIES, "finance:read"] }, h(FinanceiroPage));
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [href] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, page))))));
    await idle();
    inspect(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

test("G-01: os atalhos e o extrato aplicam as mesmas permissões após o desenho único", async (t) => {
  const keys = [READ_ENTRIES, READ_ACCOUNTS, READ_TITLES];
  for (const appearance of ["A", "B", "C"] as const) {
    for (let mask = 0; mask < 8; mask++) {
      const granted = keys.filter((_, index) => (mask & (1 << index)) !== 0);
      const allowed = granted.includes(READ_ENTRIES) && granted.includes(READ_ACCOUNTS);
      await t.test(appearance + " · " + (granted.join(", ") || "sem leitura financeira"), async () => {
        const view = await settleFromPanel([...PERMISSIONS, ...EXTRATO_SCREENS, ...granted], undefined, undefined, { appearance });
        let hrefs: readonly (string | null)[];
        try {
          const statementLinks = (root: MiniDomNode) => links(root, /Ver no extrato/).map((link) => link.getAttribute("href"));
          const modalLinks = statementLinks(dialog(view.container)!);
          await press(button(view.container, /^Fechar$/));
          assert.match(text(view.container), /Quitação registrada/);
          const cardLinks = statementLinks(view.container);
          hrefs = [...modalLinks, ...cardLinks];
          for (const href of hrefs.length ? hrefs : [EXTRATO]) {
            assert.ok(href);
            entryQueries = [];
            await openFinance(href, (finance) => {
              const content = text(finance);
              assert.equal(!/Acesso não (permitido|autorizado)/.test(content), allowed, "acesso pelo endereço do extrato");
            assert.ok(!calls.includes("GET /financial-entries/" + ENTRY_ID), "sem leitura pontual quando o acesso é vedado ou o lançamento já veio");
              if (allowed) {
                assert.ok(elements(finance, (el) => el.getAttribute("data-aparencia") === "A").length);
                assert.ok(entryQueries.some((query) => query.get("account_id") === ACCOUNT));
              }
            });
          }
          assert.deepEqual({ janela: modalLinks, cartão: cardLinks }, allowed ? { janela: [EXTRATO], cartão: [EXTRATO] } : { janela: [], cartão: [] });
        } finally {
          await view.unmount();
        }
      });
    }
  }
});

test("Nota 1: o extrato abre a conta do pagamento fora da primeira página e avisa quando ela falta", async (t) => {
  for (const location of ["later-page", "missing"] as const) {
    await t.test(location, async () => {
      const view = await settleFromPanel([...PERMISSIONS, ...EXTRATO_SCREENS, READ_ENTRIES, READ_ACCOUNTS], undefined, undefined, { appearance: "B", accountLocation: location });
      try {
        const href = links(dialog(view.container)!, /Ver no extrato/)[0]?.getAttribute("href");
        assert.equal(href, EXTRATO);
        await openFinance(href!, (finance) => {
          const queried = entryQueries.map((query) => query.get("account_id"));
          assert.deepEqual([...new Set(queried)], location === "later-page" ? [ACCOUNT] : [], "contas consultadas no extrato");
          assert.ok(calls.includes("GET /financial-accounts/" + ACCOUNT), "consulta pontual da conta pedida");
          if (location === "missing") assert.match(text(finance), /Conta não encontrada/);
          else {
            assert.match(text(finance), /Conta do pátio/);
            assert.match(text(finance), /Pagamento do pátio/);
          }
        });
      } finally {
        await view.unmount();
      }
    });
  }
});

test("G-02: o extrato respeita o dia civil de São Paulo nos limites", async (t) => {
  for (const [label, day, start, end] of [
    ["dia comum", "2026-12-22", "2026-12-22T03:00:00.000Z", "2026-12-23T02:59:59.999Z"],
    ["horário de verão", "2018-12-22", "2018-12-22T02:00:00.000Z", "2018-12-23T01:59:59.999Z"],
    ["avanço à meia-noite", "2018-11-04", "2018-11-04T03:00:00.000Z", "2018-11-05T01:59:59.999Z"],
    ["retorno à meia-noite", "2019-02-16", "2019-02-16T02:00:00.000Z", "2019-02-17T02:59:59.999Z"],
  ]) {
    await t.test(label, () => {
      const query = new URL(entriesListPath({ from: day, to: day }), "http://x").searchParams;
      const from = parseOptionalFilterDate(query.get("from"))!;
      const to = parseOptionalFilterDate(query.get("to"))!;
      const movements = [new Date(Date.parse(start) - 1), new Date(start), new Date(end), new Date(Date.parse(end) + 1)];
      assert.deepEqual(movements.filter((movement) => movement >= from && movement <= to), movements.slice(1, 3));
      assert.deepEqual([from.toISOString(), to.toISOString()], [start, end]);
    });
  }
});

test("N-01: o link destaca a quitação fora da primeira página e avisa quando não a encontra", async (t) => {
  for (const [appearance, location] of [
    ["A", "later-page"], ["B", "later-page"], ["C", "later-page"], ["A", "missing"], ["A", "other-day"],
  ] as const) {
    await t.test(`${appearance} · ${location}`, async () => {
      const view = await settleFromPanel([...PERMISSIONS, ...EXTRATO_SCREENS, READ_ENTRIES, READ_ACCOUNTS, READ_TITLES], undefined, undefined, { appearance });
      entryLocation = location;
      try {
        const href = links(dialog(view.container)!, /Ver no extrato/)[0]?.getAttribute("href");
        assert.ok(href);
        await openFinance(href, (finance) => {
          if (location === "later-page") {
            assert.match(text(finance), /Pagamento do pátio/);
            const markedRows = elements(finance, (el) => el.tagName === "TR" && text(el).includes("Lançamento da quitação"));
            assert.equal(markedRows.length, 1);
            assert.match(text(markedRows[0]), /22\/12.*Pagamento do pátio/);
          } else {
            assert.match(text(finance), /Lançamento da quitação não encontrado neste extrato/);
            assert.doesNotMatch(text(finance), /Pagamento do pátio/);
          }
          // A leitura inteira já traz o lançamento das páginas seguintes; a consulta pontual só sai quando ele não veio.
          assert.equal(calls.includes("GET /financial-entries/" + ENTRY_ID), location !== "later-page");
          assert.ok(entryQueries.some((query) => query.get("offset") === "100"), "a segunda página é lida");
        });
      } finally {
        entryLocation = "first-page";
        await view.unmount();
      }
    });
  }
});
