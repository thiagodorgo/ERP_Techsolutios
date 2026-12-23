import assert from "node:assert/strict";
import test, { after } from "node:test";

import { YardCashSessionService } from "../../src/modules/financial-cash-sessions/yard-cash-session.service";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — o caixa do pátio em Liberações. Monta a PÁGINA real no DOM mínimo; o `fetch` é o
// único dublê e responde com o contrato da C1a. Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { adaptYardCashBoard, adaptYardCashDetail, parseDrawerAmount } = await import("../src/modules/patios/release/cash/yard-cash-session.adapter");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const COUNTER = ["impound:read", "charging:settle", "screen:impound_settlement"];
const CASH_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date().toISOString();
const YESTERDAY = new Date(Date.now() - 30 * 3_600_000).toISOString();

const current = (over: Record<string, unknown> = {}) => ({ id: CASH_ID, openedAt: NOW, openedBy: "Ana", received: "300.00", expected: "350.00", ...over });
const line = (over: Record<string, unknown> = {}) => ({ yardId: "yard-1", yardName: "Pátio Norte", accountName: "Conta do Norte", problem: null, current: null, ...over });
const receipt = (over: Record<string, unknown> = {}) => ({ amount: "200.00", occurredAt: NOW, receivedBy: "Ana", origin: "settlement", postClosure: false, ...over });
const detail = (over: Record<string, unknown> = {}) => ({
  opening: "50.00", received: "300.00", otherInflow: "20.00", otherOutflow: "20.00", expected: "350.00", counted: null, difference: null, differenceJustification: null as string | null,
  openedBy: "Ana", openedAt: NOW, closedBy: null, closedAt: null, receipts: [receipt(), receipt({ amount: "100.00", receivedBy: "Bia" })], receiptTotal: 2, ...over,
});
const CLOSED = { counted: "340.00", difference: "-10.00", differenceJustification: "Troco errado", closedBy: "Bia", closedAt: NOW };

type Reply = { readonly status: number; readonly body: unknown } | "offline" | Promise<Reply>;
const ok = (data: unknown): Reply => ({ status: 200, body: { data } });
const refusal = (status: number, reason?: string): Reply => ({ status, body: { error: { code: "X", reason, message: "technical message" } } });

let boards: Reply[] = [];
let details: Reply[] = [];
let opens: Reply[] = [];
let closes: Reply[] = [];
let calls: { readonly method: string; readonly path: string; readonly body: Record<string, unknown> | null }[] = [];
const cashCalls = () => calls.filter((call) => call.path.startsWith("/yard-cash-sessions"));
const sent = () => cashCalls().filter((call) => call.method === "POST");

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
  const answer = async (queue: Reply[]): Promise<Response> => {
    // A última resposta da fila vale para as leituras seguintes; a fila vazia é erro do teste.
    const reply = await (queue.length > 1 ? queue.shift() : queue[0]);
    if (!reply) throw new Error(`sem resposta prevista: ${method} ${path}`);
    if (reply === "offline") throw new TypeError("Failed to fetch");
    const { status, body } = reply as { status: number; body: unknown };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  if (path === "/yard-cash-sessions") return answer(boards);
  if (path === "/yard-cash-sessions/open") return answer(opens);
  if (path === `/yard-cash-sessions/${CASH_ID}`) return answer(details);
  if (path === `/yard-cash-sessions/${CASH_ID}/close`) return answer(closes);
  return answer([{ status: 200, body: { data: [], items: [], pagination: { total: 0, limit: 100, offset: 0 } } }]);
}) as typeof fetch;

async function mountPage(permissions: readonly string[] = COUNTER) {
  dom.storage.clear();
  calls = [];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LiberacoesPage)))))));
  await idle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const find = (root: MiniDomNode, tag: string, match: (el: MiniDomElement) => boolean) => elements(root, (el) => el.localName === tag && match(el))[0];
const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
const button = (root: MiniDomNode, label: RegExp) => find(root, "button", (el) => label.test(el.getAttribute("aria-label") ?? plain(el)));
const block = (root: MiniDomNode) => find(root, "div", (el) => el.getAttribute("data-caixa-patio") !== null);
const card = (root: MiniDomNode, yard: RegExp) => find(root, "button", (el) => el.getAttribute("data-caixa") !== null && yard.test(plain(el)));
const dialog = (root: MiniDomNode) => find(root, "section", (el) => el.getAttribute("role") === "dialog");
const said = (root: MiniDomNode) => plain(dialog(root)!);
const phaseOf = (root: MiniDomNode) => find(root, "div", (el) => el.getAttribute("data-caixa-janela") !== null)?.getAttribute("data-caixa-janela");
const field = (root: MiniDomNode, name: string) => elements(dialog(root)!, (el) => ["input", "textarea"].includes(el.localName) && propsOf(el).name === name)[0];

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
}
async function type(root: MiniDomNode, name: string, value: string) {
  const el = field(root, name);
  assert.ok(el, `não achei o campo ${name}`);
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
}
async function submit(root: MiniDomNode, times = 1) {
  const form = find(dialog(root)!, "form", () => true);
  assert.ok(form, "há um formulário na janela");
  const onSubmit = propsOf(form).onSubmit as (event: unknown) => void;
  await act(async () => {
    for (let i = 0; i < times; i++) onSubmit({ preventDefault() {} });
  });
  await idle();
}
async function openWindow(yard = /Pátio Norte/) {
  const view = await mountPage();
  await press(card(view.container, yard), "o cartão do pátio");
  return view;
}

const TECHNICAL = /[a-z]+_[a-z_]+|undefined|null|NaN|tenant|technical message|[0-9a-f]{8}-[0-9a-f]{4}/;
const SAYS_OPEN = /Caixa aberto|abriu este caixa/;
const SAYS_CLOSED = /Caixa fechado|fechou este caixa/;

test("tela do caixa: abre, confere e fecha com o nome de cada um", async (t) => {
  await t.test("sem uma das chaves, nem bloco nem chamada", async () => {
    boards = [ok([line()])];
    for (const permissions of [["impound:read"], ["impound:read", "charging:settle"], ["impound:read", "screen:impound_settlement"]]) {
      const view = await mountPage(permissions);
      assert.equal(block(view.container), undefined, permissions.join());
      assert.deepEqual(cashCalls(), [], permissions.join());
      await view.unmount();
    }
  });

  await t.test("o quadro: fechado, aberto, aberto de outro dia e pátio sem conta", async () => {
    boards = [ok([line({ current: current() }), line({ yardId: "yard-2", yardName: "Pátio Sul" }), line({ yardId: "yard-3", yardName: "Pátio Leste", accountName: null, problem: "yard_account_missing" })])];
    let view = await mountPage();
    const shown = plain(block(view.container)!);
    assert.match(shown, /Aberto por Ana às \d{2}:\d{2}/);
    assert.match(shown, /Quitações em dinheiro: R\$ 300,00.*Esperado agora: R\$ 350,00/);
    assert.match(plain(card(view.container, /Pátio Sul/)!), /Caixa fechado.*Abrir caixa/);
    assert.match(shown, /Este pátio não tem conta de recebimento\. Peça ao gestor para cadastrar em Pátios\./);
    assert.equal(card(view.container, /Pátio Leste/), undefined, "sem conta não há o que abrir");
    assert.doesNotMatch(shown, TECHNICAL);
    await view.unmount();

    boards = [ok([line({ problem: "yard_account_inactive", current: current({ openedAt: YESTERDAY }) })])];
    view = await mountPage();
    assert.match(plain(card(view.container, /Pátio Norte/)!), /Aberto desde \d{2}\/\d{2}\. Feche e abra um novo\./, "conta desativada não impede fechar o caixa aberto");
    await view.unmount();
  });

  await t.test("mais de três pátios: um seletor, começando pelo que tem caixa aberto", async () => {
    boards = [ok([1, 2, 3, 4].map((n) => line({ yardId: `yard-${n}`, yardName: `Pátio ${n}`, current: n === 3 ? current() : null })))];
    const view = await mountPage();
    const cards = () => elements(view.container, (el) => el.getAttribute("data-caixa") !== null).map((el) => plain(el));
    assert.equal(cards().length, 1);
    assert.match(cards()[0]!, /Pátio 3/);
    const select = find(block(view.container)!, "select", () => true)!;
    await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value: "yard-2" } }));
    assert.match(cards()[0]!, /Pátio 2.*Caixa fechado/);
    await view.unmount();
  });

  await t.test("abre: valor obrigatório, corpo exato e o nome de quem abriu", async () => {
    boards = [ok([line()]), ok([line()]), ok([line({ current: current() })])];
    opens = [{ status: 201, body: { data: { id: CASH_ID } } }];
    details = [ok(detail({ received: "0.00", receipts: [], receiptTotal: 0 }))];
    const view = await openWindow();
    assert.equal(phaseOf(view.container), "open_form");
    assert.match(said(view.container), /Conta do Norte/);
    assert.match(said(view.container), /Você ficará registrado como quem abriu o caixa\./);
    await submit(view.container);
    assert.match(said(view.container), /Informe o valor em reais/);
    assert.equal(sent().length, 0, "sem valor, nada sai");
    await type(view.container, "valor", "1.050,5");
    await submit(view.container, 2);
    assert.deepEqual(sent().map((call) => [call.path, call.body]), [["/yard-cash-sessions/open", { yard_id: "yard-1", opening_amount: "1050.50" }]], "dois cliques, um envio");
    assert.match(said(view.container), /Caixa aberto.*Ana ficou como quem abriu/);
    assert.match(said(view.container), /Nada entrou em dinheiro neste caixa ainda/);
    assert.equal(propsOf(field(view.container, "valor")!).value, "", "o valor da abertura não vira o contado");
    assert.match(plain(block(view.container)!), /Aberto por Ana/, "o quadro foi relido");
    await view.unmount();
  });

  await t.test("confere: os números são os do servidor, mesmo que não somem", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail({ expected: "999.99" }))];
    const view = await openWindow();
    const shown = said(view.container);
    for (const part of [/Na gaveta ao abrir ?R\$ 50,00/, /Quitações em dinheiro ?R\$ 300,00/, /Outras entradas ?R\$ 20,00/, /Outras saídas ?R\$ 20,00/, /Esperado na gaveta agora ?R\$ 999,99/, /Entradas e estornos \(2\)/, /Ana ?R\$ 200,00/, /Bia ?R\$ 100,00/]) assert.match(shown, part);
    assert.doesNotMatch(shown, TECHNICAL);
    await view.unmount();
  });

  await t.test("a lista cortada diz quantos faltam e busca o resto", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail({ receiptTotal: 3 })), ok(detail({ receipts: [receipt(), receipt(), receipt({ receivedBy: "Caio", amount: "-50.00" })], receiptTotal: 3 }))];
    const view = await openWindow();
    assert.match(said(view.container), /Mostrando 2 de 3/);
    await press(button(dialog(view.container)!, /Mostrar mais/), "Mostrar mais");
    assert.match(said(view.container), /Caio \(estorno\) ?-R\$ 50,00/);
    assert.doesNotMatch(said(view.container), /Mostrando/);
    await view.unmount();
  });

  await t.test("fecha com diferença: pede o motivo antes de enviar e mostra quem fechou", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail()), ok(detail(CLOSED))];
    closes = [ok({ id: CASH_ID })];
    const view = await openWindow();
    assert.equal(field(view.container, "motivo"), undefined, "sem diferença não há motivo a pedir");
    await type(view.container, "valor", "340");
    await submit(view.container);
    assert.match(said(view.container), /Escreva o motivo da diferença/);
    assert.equal(sent().length, 0);
    await type(view.container, "motivo", " Troco errado ");
    await submit(view.container, 2);
    assert.deepEqual(sent().map((call) => [call.path, call.body]), [[`/yard-cash-sessions/${CASH_ID}/close`, { counted_amount: "340.00", difference_justification: "Troco errado" }]]);
    assert.equal(phaseOf(view.container), "closed");
    assert.match(said(view.container), /Fechado por ?Bia, às/);
    assert.match(said(view.container), /Contado na gaveta ?R\$ 340,00/);
    assert.match(said(view.container), /Diferença ?-R\$ 10,00 ?Motivo da diferença ?Troco errado/, "quem confere depois lê o motivo");
    await view.unmount();
  });

  await t.test("fecha batendo: sem motivo no corpo", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail()), ok(detail({ ...CLOSED, counted: "350.00", difference: "0.00", differenceJustification: null }))];
    closes = [ok({ id: CASH_ID })];
    const view = await openWindow();
    await type(view.container, "valor", "350,00");
    await submit(view.container);
    assert.deepEqual(sent()[0]!.body, { counted_amount: "350.00" });
    assert.match(said(view.container), /Diferença ?Nenhuma/);
    assert.doesNotMatch(said(view.container), /Motivo da diferença/, "sem motivo, sem a linha");
    await view.unmount();
  });

  await t.test("entrou dinheiro durante a contagem: o servidor recusa, a tela relê o esperado e pede o motivo", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail()), ok(detail({ expected: "400.00", received: "350.00", receiptTotal: 3 }))];
    closes = [refusal(422, "cash_session_difference_justification_required")];
    const view = await openWindow();
    await type(view.container, "valor", "350,00");
    await submit(view.container);
    assert.match(said(view.container), /O caixa não foi fechado/);
    assert.match(said(view.container), /Esperado na gaveta agora ?R\$ 400,00/);
    assert.ok(field(view.container, "motivo"));
    assert.equal(propsOf(field(view.container, "valor")!).value, "350,00", "o que a pessoa contou fica na tela");
    await view.unmount();
  });

  await t.test("recusas em português, sem código", async () => {
    boards = [ok([line()])];
    for (const [status, reason, phrase] of [
      [422, "yard_account_missing", /não tem conta de recebimento/],
      [422, "account_inactive", /está desativada/],
      [403, "permission_denied", /não inclui o caixa do pátio/],
    ] as const) {
      opens = [refusal(status, reason)];
      const view = await openWindow();
      await type(view.container, "valor", "0");
      await submit(view.container);
      assert.match(said(view.container), /O caixa não foi aberto/);
      assert.match(said(view.container), phrase);
      assert.doesNotMatch(said(view.container), TECHNICAL);
      assert.equal(sent()[0]!.body!.opening_amount, "0.00", "gaveta vazia é um valor");
      await view.unmount();
    }
  });

  await t.test("colega na frente: já aberto e já fechado, com o nome dele", async () => {
    boards = [ok([line()]), ok([line()]), ok([line({ current: current({ openedBy: "Bia" }) })])];
    opens = [refusal(409, "cash_session_already_open")];
    details = [ok(detail({ openedBy: "Bia" }))];
    let view = await openWindow();
    await type(view.container, "valor", "10");
    await submit(view.container);
    assert.match(said(view.container), /Bia abriu este caixa às \d{2}:\d{2}/);
    assert.equal(phaseOf(view.container), "session");
    await view.unmount();

    boards = [ok([line({ current: current() })])];
    details = [ok(detail()), ok(detail(CLOSED))];
    closes = [refusal(404, "cash_session_not_found")];
    view = await openWindow();
    await type(view.container, "valor", "350");
    await submit(view.container);
    assert.match(said(view.container), /Bia já fechou este caixa às/);
    assert.equal(phaseOf(view.container), "closed");
    await view.unmount();
  });

  await t.test("foco e teclado: o foco entra no campo, Esc fecha a janela e nada se perde durante o envio", async () => {
    boards = [ok([line()])];
    let answer!: (reply: Reply) => void;
    opens = [new Promise<Reply>((resolve) => (answer = resolve))];
    const view = await openWindow();
    assert.ok(field(view.container, "valor")!.getAttribute("data-foco") !== null);
    const escape = () => act(async () => void dom.win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" })));
    await type(view.container, "valor", "5");
    await submit(view.container);
    await escape();
    assert.ok(dialog(view.container), "enviando, a janela não fecha");
    answer(refusal(422, "account_inactive"));
    await idle();
    await escape();
    assert.equal(dialog(view.container), undefined);
    await view.unmount();
  });
});

test("tela do caixa: queda de rede rele antes de falar", async (t) => {
  const FAILURES = ["offline", refusal(500, "unknown_error"), refusal(400, "motivo_que_a_tela_nao_conhece")] as Reply[];

  await t.test("abrir sem resposta, e consta no servidor", async () => {
    for (const failure of FAILURES) {
      boards = [ok([line()]), ok([line()]), ok([line({ current: current() })])];
      opens = [failure];
      details = [ok(detail())];
      const view = await openWindow();
      await type(view.container, "valor", "50");
      await submit(view.container);
      assert.match(said(view.container), /Ana abriu este caixa às .*isto é o que consta no servidor/);
      assert.equal(sent().length, 1);
      await view.unmount();
    }
  });

  await t.test("abrir sem resposta, e não consta: não diz que abriu e guarda o valor", async () => {
    boards = [ok([line()])];
    opens = ["offline"];
    const view = await openWindow();
    await type(view.container, "valor", "50");
    await submit(view.container);
    assert.match(said(view.container), /A abertura não consta no servidor/);
    assert.doesNotMatch(said(view.container), SAYS_OPEN);
    assert.equal(propsOf(field(view.container, "valor")!).value, "50");
    await view.unmount();
  });

  await t.test("abrir sem resposta e sem releitura: não afirma nada", async () => {
    boards = [ok([line()]), ok([line()]), "offline"];
    opens = ["offline"];
    const view = await openWindow();
    await type(view.container, "valor", "50");
    await submit(view.container);
    assert.equal(phaseOf(view.container), "unknown");
    assert.doesNotMatch(said(view.container), SAYS_OPEN);
    assert.match(said(view.container), /Não dá para dizer se o caixa abriu/);
    boards = [ok([line({ current: current() })])];
    details = [ok(detail())];
    await press(button(dialog(view.container)!, /Conferir de novo/), "Conferir de novo");
    assert.equal(phaseOf(view.container), "session");
    await view.unmount();
  });

  await t.test("fechar sem resposta, e consta fechado", async () => {
    for (const failure of FAILURES) {
      boards = [ok([line({ current: current() })])];
      details = [ok(detail()), ok(detail(CLOSED))];
      closes = [failure];
      const view = await openWindow();
      await type(view.container, "valor", "350");
      await submit(view.container);
      assert.equal(phaseOf(view.container), "closed");
      assert.match(said(view.container), /Bia fechou este caixa às/);
      await view.unmount();
    }
  });

  await t.test("fechar sem resposta, e segue aberto ou não se sabe", async () => {
    boards = [ok([line({ current: current() })])];
    details = [ok(detail())];
    closes = ["offline"];
    let view = await openWindow();
    await type(view.container, "valor", "350");
    await submit(view.container);
    assert.match(said(view.container), /O fechamento não consta no servidor/);
    assert.doesNotMatch(said(view.container), SAYS_CLOSED);
    assert.equal(propsOf(field(view.container, "valor")!).value, "350");
    await view.unmount();

    details = [ok(detail()), "offline"];
    view = await openWindow();
    await type(view.container, "valor", "350");
    await submit(view.container);
    assert.equal(phaseOf(view.container), "unknown");
    assert.match(said(view.container), /Não dá para dizer se o caixa fechou/);
    assert.doesNotMatch(said(view.container), SAYS_CLOSED);
    await view.unmount();
  });

  await t.test("o servidor confirmou, mas o detalhe não veio: diz o que ele confirmou", async () => {
    boards = [ok([line()])];
    opens = [{ status: 201, body: { data: { id: CASH_ID } } }];
    details = ["offline"];
    const view = await openWindow();
    await type(view.container, "valor", "50");
    await submit(view.container);
    assert.match(said(view.container), /O caixa foi aberto, mas não foi possível mostrar os dados/);
    await view.unmount();
  });

  await t.test("o quadro sem resposta, ou fora do contrato, não diz fechado", async () => {
    for (const failure of ["offline", refusal(500), ok([{ yardId: "yard-1", yardName: "Pátio Norte" }]), ok([line({ current: { id: CASH_ID } })])] as Reply[]) {
      boards = [failure];
      const view = await mountPage();
      assert.match(plain(block(view.container)!), /Não dá para dizer se há caixa aberto/);
      assert.doesNotMatch(plain(block(view.container)!), /Caixa fechado/);
      await view.unmount();
    }
  });

  await t.test("contrato: o que o servidor REAL monta é aceito pela tela, aberto e fechado", async () => {
    const session = { id: CASH_ID, tenantId: "org-1", yardId: "yard-1", accountId: "acc-1", status: "open", openingAmountCents: 5000n, openedBy: "u-ana", openedAt: new Date(NOW) };
    const closed = { ...session, status: "closed", expectedAmountCents: 35000n, countedAmountCents: 34000n, differenceAmountCents: -1000n, differenceJustification: "Troco errado", closedBy: "u-bia", closedAt: new Date(NOW) };
    const flows = { inflowCents: 37000n, outflowCents: 7000n, otherInflowCents: 2000n, otherOutflowCents: 2000n, receiptTotal: 2 };
    const rows = [
      { id: "e-1", amountCents: 35000n, occurredAt: new Date(NOW), createdBy: "u-ana", origin: "settlement" },
      { id: "e-2", amountCents: -5000n, occurredAt: new Date(NOW), createdBy: "u-saiu", origin: "settlement" },
    ];
    const serverFor = (current: typeof session) => {
      const ctx = {
        resolveScopeYards: async () => ({ organizationWide: false, yardIds: ["yard-1", "yard-2"] }),
        canAccessYard: async () => true,
        findSessionWithYard: async () => ({ session: current, yardFinancialAccountId: "acc-1" }),
        sumSessionFlows: async () => new Map([[CASH_ID, flows]]),
        findReceiptRows: async () => rows,
        findUserNames: async () => new Map([["u-ana", "Ana"], ["u-bia", "Bia"]]),
        findBoardRows: async () => [
          { yardId: "yard-1", yardName: "Pátio Norte", accountName: "Conta", accountIsActive: true, openSessionId: CASH_ID, openSessionOpenedAt: new Date(NOW), openSessionOpenedBy: "u-ana", openSessionOpeningCents: 5000n },
          { yardId: "yard-2", yardName: "Pátio Sul", accountName: null, accountIsActive: null, openSessionId: null, openSessionOpenedAt: null, openSessionOpenedBy: null, openSessionOpeningCents: null },
        ],
      };
      return new YardCashSessionService({ run: async (_tenant: string, work: (value: unknown) => unknown) => work(ctx) } as never, {} as never);
    };
    const actor = { tenantId: "org-1", userId: "u-ana" } as never;
    const overTheWire = (data: unknown) => JSON.parse(JSON.stringify({ data }));

    const [north, south] = adaptYardCashBoard(overTheWire(await serverFor(session).board(actor)));
    assert.deepEqual(north!.current, { id: CASH_ID, openedAt: NOW, openedBy: "Ana", received: "300.00", expected: "350.00" });
    assert.deepEqual([south!.problem, south!.current], ["yard_account_missing", null]);
    const open = adaptYardCashDetail(overTheWire(await serverFor(session).detail(actor, CASH_ID, {})));
    assert.deepEqual([open.opening, open.received, open.otherInflow, open.otherOutflow, open.expected, open.closedAt], ["50.00", "300.00", "20.00", "20.00", "350.00", null]);
    assert.deepEqual(open.receipts.map((item) => [item.amount, item.receivedBy]), [["350.00", "Ana"], ["-50.00", "Usuário removido"]]);
    const done = adaptYardCashDetail(overTheWire(await serverFor(closed as never).detail(actor, CASH_ID, {})));
    assert.deepEqual([done.counted, done.difference, done.differenceJustification, done.closedBy], ["340.00", "-10.00", "Troco errado", "Bia"]);
  });

  await t.test("contrato: campo ausente é erro, nunca zero; o valor digitado não passa por arredondamento", () => {
    for (const key of Object.keys(detail())) assert.throws(() => adaptYardCashDetail({ data: { ...detail(), [key]: undefined } }), key);
    for (const key of Object.keys(line())) assert.throws(() => adaptYardCashBoard({ data: [{ ...line(), [key]: undefined }] }), key);
    const typed = { "0": "0.00", "1.500": "1500.00", "1.500,5": "1500.50", "1500,55": "1500.55", "10.5": "10.50", "R$ 2,00": "2.00", "007": "7.00" };
    for (const [raw, expected] of Object.entries(typed)) assert.equal(parseDrawerAmount(raw), expected, raw);
    for (const raw of ["", "abc", "-1", "1,234", "1.50,00", "12345678901", "1e3"]) assert.equal(parseDrawerAmount(raw), null, raw);
  });
});
