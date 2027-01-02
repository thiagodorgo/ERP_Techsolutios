import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { parseSettlementBody } from "../../src/modules/charging/charge.validators";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FECHA-BALCAO-QUITACAO-TELA (fatia B) — o balcão recebe a quitação pela tela. Monta o painel de Liberação REAL no DOM
// mínimo; o `fetch` é o único dublê e responde com os exemplos do contrato da prévia. O corpo que a tela envia passa pelo
// leitor REAL do servidor (`parseSettlementBody`): é a prova que faltou quando a tela passou a mandar o corpo vazio.
// Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tabStorage = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tabStorage.get(key) ?? null,
  setItem: (key: string, value: unknown) => void tabStorage.set(key, String(value)),
  removeItem: (key: string) => void tabStorage.delete(key),
};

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
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const ACCOUNT = { id: "7d5b1f0e-0000-4000-8000-000000000001", name: "Conta do pátio" };
const TITLE_ID = "0b9d8c7a-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const SETTLE = ["impound:read", "charging:read", "charging:settle", "screen:impound_settlement"];

const PREVIEW = {
  kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 0,
  account: ACCOUNT, accountProblem: null, today: "2026-12-22", earliestPaidOn: "2026-12-20", cashSessionOpen: null as boolean | null,
};
const NOTHING = { ...PREVIEW, kind: "nothing_due", amount: "0.00", chargeCount: 0 };
const RECONCILE = { ...PREVIEW, kind: "reconciliation", amount: "0.00", chargeCount: 0, reversedDailyCount: 2 };
const settled = (over: Record<string, unknown> = {}) => ({
  data: {
    settledTotal: "300.00", settledCount: 3, estornoCount: 0, chargeIds: ["c-1"], replayed: false,
    settlement: { id: "s-1", titleId: TITLE_ID, entryId: "e-1", accountId: ACCOUNT.id, paymentMethod: "pix", amount: "300.00", currency: "BRL", paidAt: "2026-12-22T13:05:00.000Z" },
    ...over,
  },
});
/** Um ato de `amount` num veículo que já tinha pago antes: o livro do processo (`settledTotal`) é maior que o ato. */
const settledAfterEarlier = (amount: string, settledTotal: string, over: Record<string, unknown> = {}) =>
  settled({ settledTotal, settlement: { ...settled().data.settlement, amount }, ...over });
const RECONCILED = settled({ settledTotal: "0.00", settledCount: 0, estornoCount: 2, settlement: null });

const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", kindLabel: "Restituição definitiva", status: "IN_PROGRESS", statusLabel: "Em andamento",
  repairOverdue: false, createdAt: "2026-12-19T13:00:00.000Z", updatedAt: "2026-12-19T13:00:00.000Z",
};
const PROCESS = {
  id: PID, vehiclePlate: "ABC1D23", vehicleBrand: "Marca", vehicleModel: "Modelo", yardId: "yard-1", profileId: "prof-1", status: "RELEASE_IN_PROGRESS",
  statusLabel: "Em liberação", enteredAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-19T13:00:00.000Z",
};
const STATEMENT = {
  processId: PID, currency: "BRL", lines: [], subtotals: [], total: "500.00", paidTotal: "200.00", balance: "300.00", asOfSource: "now",
  cap: null, asOf: "2026-12-22T13:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
};

type Reply = { readonly status: number; readonly body: unknown } | "offline" | Promise<Reply>;
const ok = (body: unknown): Reply => ({ status: 200, body });
const preview = (data: unknown): Reply => ok({ data });
const refusal = (status: number, reason?: string): Reply => ({ status, body: { error: { code: "CHARGE_CONFLICT", reason, message: "technical message" } } });

// C1c — o caixa do pátio, no contrato da C1a.
const CASH_ID = "11111111-1111-4111-8111-111111111111";
const CASH_LINE = { yardId: "yard-1", yardName: "Pátio Norte", accountName: "Conta do pátio", problem: null, current: null as unknown };
const CASH_DETAIL = {
  opening: "0.00", received: "0.00", otherInflow: "0.00", otherOutflow: "0.00", expected: "0.00", counted: null, difference: null, differenceJustification: null,
  openedBy: "Ana", openedAt: new Date().toISOString(), closedBy: null, closedAt: null, receipts: [], receiptTotal: 0,
};
let boards: Reply[] = [];
let previews: Reply[] = [];
let settles: Reply[] = [];
let onlineStatus: string | null = null;
let calls: { readonly method: string; readonly path: string; readonly body: Record<string, unknown> | null }[] = [];
const sent = () => calls.filter((call) => call.method === "POST" && call.path.endsWith("/charges/settle")).map((call) => call.body as Record<string, unknown>);
const previewReads = () => calls.filter((call) => call.path.endsWith("/settlement-preview")).length;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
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
  if (path === `/impound-processes/${PID}/release`) return answer([ok({ data: RELEASE, checks: [] })]);
  if (path === `/impound-processes/${PID}/charges/settlement-preview`) return answer(previews);
  if (path === `/impound-processes/${PID}/charges/settle`) return answer(settles);
  if (path === `/impound-processes/${PID}/online-payment`) return answer([ok({ data: { intent: onlineStatus ? { id: "p-1", status: onlineStatus, currency: "BRL", amountCents: 30000 } : null } })]);
  if (path === `/impound-processes/${PID}/online-payments`) return answer([ok({ data: [] })]);
  if (path === "/yard-cash-sessions") return answer(boards);
  if (path === "/yard-cash-sessions/open") return answer([{ status: 201, body: { data: { id: CASH_ID } } }]);
  if (path === `/yard-cash-sessions/${CASH_ID}`) return answer([ok({ data: CASH_DETAIL })]);
  return answer([refusal(404, "not_found")]);
}) as typeof fetch;

let doneCount = 0;
async function mountPanel(options: { permissions?: readonly string[]; userId?: string; statement?: unknown; keepTab?: boolean } = {}) {
  const permissions = options.permissions ?? SETTLE;
  dom.storage.clear();
  if (!options.keepTab) tabStorage.clear();
  calls = [];
  doneCount = 0;
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: options.userId ?? "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const node = h(LiberacaoPanel, { process: PROCESS as never, statement: (options.statement === undefined ? STATEMENT : options.statement) as never, context: {}, onDone: () => void doneCount++ });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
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
const button = (root: MiniDomNode, label: RegExp) => find(root, "button", (el) => label.test(el.getAttribute("aria-label") ?? text(el)));
const dialog = (root: MiniDomNode) => find(root, "section", (el) => el.getAttribute("role") === "dialog");
const said = (root: MiniDomNode) => text(dialog(root)!).replace(/\u00a0/g, " ");
const method = (root: MiniDomNode, value: string) => find(root, "input", (el) => propsOf(el).name === "meio" && propsOf(el).value === value)!;
const dateField = (root: MiniDomNode) => find(root, "input", (el) => propsOf(el).name === "data")!;
const disabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
}
async function change(el: MiniDomElement, value: string) {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
}
async function submitTimes(root: MiniDomNode, times = 1) {
  const form = find(root, "form", (el) => el.getAttribute("aria-label") === "Registrar quitação");
  assert.ok(form, "o formulário da quitação está aberto");
  const onSubmit = propsOf(form).onSubmit as (event: unknown) => void;
  await act(async () => {
    for (let i = 0; i < times; i++) onSubmit({ preventDefault() {} });
  });
  await idle();
}
const open = async (root: MiniDomNode) => press(button(root, /^(Registrar quitação|Conferir envio da quitação)$/), "o botão da quitação no cartão");

/** Abre o pop-up, escolhe o recebido no balcão e envia. */
async function sendCounter(options: { previews: Reply[]; settles: Reply[]; times?: number }) {
  previews = options.previews;
  settles = options.settles;
  const view = await mountPanel();
  await open(view.container);
  await change(method(view.container, "counter_received"), "counter_received");
  await submitTimes(view.container, options.times);
  return view;
}
const NOT_RECORDED = /não foi registrada|nada foi gravado|nada foi registrado|falhou ao registrar/i;
const RECORDED = /Quitação registrada|já estava registrada/;
const TECHNICAL = /[a-z]+_[a-z_]+|undefined|null|NaN|tenant|technical message|[0-9a-f]{8}-[0-9a-f]{4}/;

test("T-B-01: settleCharges envia payload snake_case completo e nunca body vazio (tela: o corpo enviado e aceito pelo leitor do servidor)", async () => {
  for (const [value, serverMethod] of [["pix", "pix"], ["card", "card"], ["counter_received", "counter_received"], ["transfer", "transfer"], ["boleto", "boleto"]] as const) {
    previews = [preview(PREVIEW), preview(NOTHING)];
    settles = [ok(settled())];
    const view = await mountPanel();
    await open(view.container);
    assert.match(said(view.container), /R\$ 300,00/, "o total é o da prévia");
    assert.match(said(view.container), /3 cobranças em aberto/);
    assert.match(said(view.container), /22\/12\/2026/, "a posição do débito tem data");
    await change(method(view.container, value), value);
    await change(dateField(view.container), "2026-12-21");
    await submitTimes(view.container);
    const [body] = sent();
    const { client_action_id: key, ...rest } = body;
    assert.match(String(key), /^[0-9a-f-]{36}$/);
    assert.deepEqual(rest, { amount: "300.00", account_id: ACCOUNT.id, payment_method: value, occurred_at: "2026-12-21" }, "os cinco campos e nada mais");
    const parsed = parseSettlementBody(body, new Date("2026-12-22T15:00:00.000Z"));
    assert.equal(parsed.kind, "settlement");
    assert.equal((parsed as { paymentMethod: string }).paymentMethod, serverMethod);
    assert.match(said(view.container), RECORDED);
    assert.ok(doneCount > 0, "a liberação e a guia são relidas depois do registro");
    await view.unmount();
  }

  previews = [preview(RECONCILE), preview(NOTHING)];
  settles = [ok(RECONCILED)];
  const view = await mountPanel();
  await open(view.container);
  assert.match(said(view.container), /Não há valor a receber\. Falta acertar 2 diárias\./);
  await submitTimes(view.container);
  const [body] = sent();
  assert.deepEqual(Object.keys(body).sort(), ["amount", "client_action_id"], "o acerto não manda conta, meio nem data");
  assert.equal(parseSettlementBody(body, new Date()).kind, "reconciliation");
  assert.match(said(view.container), /Acerto registrado/);
  await view.unmount();
});

test("tela: dois cliques fazem um envio", async () => {
  const view = await sendCounter({ previews: [preview(PREVIEW)], settles: [ok(settled())], times: 2 });
  assert.equal(sent().length, 1, "um clique duplo, um envio");
  await view.unmount();
});

test("T-B-06: mesma abertura reutiliza client_action_id no erro/reenvio (tela: queda de rede nao afirma e reenvia a mesma chave)", async (t) => {
  await t.test("o mesmo valor segue em aberto: reenvia o mesmo pedido, e o servidor devolve o registro", async () => {
    for (const failure of ["offline", refusal(500, "unknown_error"), refusal(400, "invalid_request"), ok({ data: {} })] as Reply[]) {
      const view = await sendCounter({ previews: [preview(PREVIEW)], settles: [failure, ok(settled({ replayed: true }))] });
      assert.doesNotMatch(said(view.container), RECORDED, "sem resposta do servidor, não diz que registrou");
      assert.doesNotMatch(said(view.container), NOT_RECORDED, "nem que falhou");
      assert.match(said(view.container), /continua em aberto/);
      await press(button(dialog(view.container)!, /Enviar de novo/), "Enviar de novo");
      assert.equal(sent().length, 2);
      assert.deepEqual(sent()[1], sent()[0], "mesma chave e mesmo corpo");
      assert.match(said(view.container), /já estava registrada/);
      assert.equal(tabStorage.size, 0, "com a resposta, nada fica pendente");
      await view.unmount();
    }
  });

  await t.test("nada em aberto: reenvia uma vez e mostra o que o servidor tem", async () => {
    const own = await sendCounter({ previews: [preview(PREVIEW), preview(NOTHING)], settles: ["offline", ok(settled({ replayed: true }))] });
    assert.deepEqual(sent()[1], sent()[0]);
    assert.match(said(own.container), /já estava registrada/);
    await own.unmount();

    const other = await sendCounter({ previews: [preview(PREVIEW), preview(NOTHING)], settles: ["offline", refusal(409, "no_pending_charges")] });
    assert.equal(sent().length, 2);
    assert.match(said(other.container), /já foi quitado em outro registro/);
    assert.doesNotMatch(said(other.container), RECORDED);
    await other.unmount();

    const silent = await sendCounter({ previews: [preview(PREVIEW), preview(NOTHING)], settles: ["offline"] });
    assert.equal(sent().length, 2, "um reenvio só, sem laço");
    assert.match(said(silent.container), /não foi possível confirmar/i);
    assert.doesNotMatch(said(silent.container), NOT_RECORDED);
    assert.doesNotMatch(said(silent.container), RECORDED);
    await silent.unmount();
  });

  await t.test("o valor mudou depois do envio perdido: pergunta ao servidor com o mesmo pedido", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW), preview({ ...PREVIEW, amount: "50.00", chargeCount: 1 })], settles: ["offline", ok(settled({ replayed: true }))] });
    assert.deepEqual(sent()[1], sent()[0], "o corpo é o antigo, não o valor novo");
    assert.match(said(view.container), /já estava registrada/);
    assert.match(said(view.container), /R\$ 50,00, em 22\/12\/2026/, "e mostra o que ficou em aberto");
    await view.unmount();
  });

  await t.test("a releitura falhou: não afirma, e confere de novo", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW), "offline", preview(PREVIEW)], settles: ["offline"] });
    assert.match(said(view.container), /não foi possível confirmar/i);
    assert.doesNotMatch(said(view.container), NOT_RECORDED);
    await press(button(dialog(view.container)!, /Conferir de novo/), "Conferir de novo");
    assert.equal(sent().length, 1, "conferir não envia");
    assert.match(said(view.container), /Enviar de novo/);
    await view.unmount();
  });

  await t.test("reenvio recusado pelo mês fechado com o ato já gravado: não diz que falhou", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW), preview(PREVIEW), preview(NOTHING)], settles: ["offline", refusal(422, "period_closed")] });
    await press(button(dialog(view.container)!, /Enviar de novo/), "Enviar de novo");
    assert.doesNotMatch(said(view.container), NOT_RECORDED);
    assert.doesNotMatch(said(view.container), RECORDED);
    assert.match(said(view.container), /não foi possível confirmar/i);
    await view.unmount();
  });

  await t.test("página recarregada: a mesma chave continua valendo, só para a mesma pessoa", async () => {
    const before = await sendCounter({ previews: [preview(PREVIEW)], settles: ["offline"] });
    const [first] = sent();
    await before.unmount();

    const stranger = await mountPanel({ keepTab: true, userId: "user-2" });
    assert.ok(button(stranger.container, /^Registrar quitação$/), "outra pessoa não herda o envio");
    await stranger.unmount();

    settles = [ok(settled({ replayed: true }))];
    const reloaded = await mountPanel({ keepTab: true });
    assert.match(text(reloaded.container), /Há um envio sem confirmação/);
    await open(reloaded.container);
    assert.equal(sent().length, 0, "abrir confere, não envia");
    await press(button(dialog(reloaded.container)!, /Enviar de novo/), "Enviar de novo");
    assert.deepEqual(sent()[0], first, "mesma chave e mesmo corpo de antes de recarregar");
    assert.match(said(reloaded.container), /já estava registrada/);
    await reloaded.unmount();
  });
});

test("tela: valor mudou mostra o novo e pede nova confirmacao", async () => {
  const view = await sendCounter({ previews: [preview(PREVIEW), preview({ ...PREVIEW, amount: "350.00", chargeCount: 4 })], settles: [refusal(409, "amount_mismatch"), ok(settled({ settledTotal: "350.00" }))] });
  assert.match(said(view.container), /O valor mudou de R\$ 300,00 para R\$ 350,00\. Confira com quem está pagando e confirme de novo\./);
  assert.equal(sent().length, 1, "não reenvia sozinha");
  await submitTimes(view.container);
  assert.equal(sent()[1].amount, "350.00");
  assert.notEqual(sent()[1].client_action_id, sent()[0].client_action_id, "corpo novo, chave nova");
  await view.unmount();
});

test("tela: concorrencia repete a chave; chave ja usada nasce outra", async () => {
  const conflict = await sendCounter({ previews: [preview(PREVIEW)], settles: [refusal(409, "ledger_conflict_retry"), ok(settled())] });
  await press(button(dialog(conflict.container)!, /Enviar de novo/), "Enviar de novo");
  assert.deepEqual(sent()[1], sent()[0]);
  assert.match(said(conflict.container), /Quitação registrada/);
  await conflict.unmount();

  const duplicate = await sendCounter({ previews: [preview(PREVIEW)], settles: [refusal(409, "duplicate_action"), ok(settled())] });
  assert.equal(previewReads(), 2, "relê antes de tentar");
  await submitTimes(duplicate.container);
  assert.notEqual(sent()[1].client_action_id, sent()[0].client_action_id);
  await duplicate.unmount();
});

test("tela: sem permissao nao ha botao nem chamada", async () => {
  previews = [preview(PREVIEW)];
  for (const missing of ["charging:settle", "screen:impound_settlement"]) {
    const view = await mountPanel({ permissions: SETTLE.filter((permission) => permission !== missing) });
    assert.equal(button(view.container, /Registrar quitação/), undefined, `sem ${missing}, o botão não existe`);
    assert.equal(previewReads(), 0);
    await view.unmount();
  }
  const both = await mountPanel();
  assert.ok(button(both.container, /Registrar quitação/), "com as duas, o botão existe");
  await both.unmount();
});

test("tela: sem permissao de valor diz isso, nunca zero", async () => {
  previews = [refusal(403, "permission_required")];
  const view = await mountPanel({ permissions: SETTLE.filter((permission) => permission !== "charging:read"), statement: null });
  assert.match(text(view.container), /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(text(view.container), /R\$/);
  await open(view.container);
  assert.match(said(view.container), /Valor não disponível para o seu perfil/);
  assert.doesNotMatch(said(view.container), /R\$|Tentar de novo/);
  assert.equal(sent().length, 0);
  await view.unmount();
});

test("tela: o cartao mostra o que falta, nao o total com o ja pago", async () => {
  const view = await mountPanel();
  const shown = text(view.container).replace(/\u00a0/g, " ");
  assert.match(shown, /Total devidoR\$ 300,00/);
  assert.match(shown, /Já pago: R\$ 200,00/);
  await view.unmount();
});

test("T-B-05: contas loading, empty, error e sem acesso não permitem confirmar (tela: estados e recusas em portugues)", async (t) => {
  await t.test("cada recusa do ato tem frase própria, e a anterior não se perde na genérica", async () => {
    const reasons: readonly (readonly [number, string])[] = [
      [409, "settle_after_auction_list"], [409, "legacy_billed_period_unconfirmed"], [422, "fiscal_rito_required"], [422, "settlement_date_in_future"],
      [422, "settlement_date_before_freeze"], [422, "period_closed"], [422, "account_inactive"], [422, "currency_mismatch"], [422, "cash_session_required"],
      [422, "settlement_cash_date_not_today"],
      [422, "cheque_required"], [400, "invalid_account_reference"], [400, "unknown_field"],
    ];
    const phrases = new Set<string>();
    for (const [status, reason] of reasons) {
      const view = await sendCounter({ previews: [preview(PREVIEW)], settles: [refusal(status, reason)] });
      const alert = elements(dialog(view.container)!, (el) => el.getAttribute("role") === "alert").map(text).join(" ");
      assert.match(alert, /A quitação não foi registrada/, `${reason}: recusa do primeiro envio é definitiva`);
      assert.doesNotMatch(said(view.container), TECHNICAL, `${reason}: nenhum código técnico`);
      phrases.add(alert);
      assert.equal(previewReads(), 2, `${reason}: relê a prévia`);
      await view.unmount();
    }
    assert.equal(phrases.size, reasons.length, "uma frase por motivo");
  });

  await t.test("recusas e falhas da prévia", async () => {
    const cases: readonly (readonly [Reply, RegExp, boolean])[] = [
      [refusal(409, "legacy_billed_period_unconfirmed"), /veio do sistema antigo e ainda está em conferência/, false],
      [refusal(409, "settle_after_auction_list"), /lote de leilão/, false],
      [refusal(404, "process_not_found"), /não está disponível para você/, false],
      [refusal(500), /Não foi possível carregar o valor a receber/, true],
      ["offline", /Não foi possível carregar o valor a receber/, true],
      [preview({ ...PREVIEW, amount: undefined }), /Não foi possível carregar o valor a receber/, true],
      [preview({ ...PREVIEW, amount: 300 }), /Não foi possível carregar o valor a receber/, true],
      [preview({ ...PREVIEW, today: undefined }), /Não foi possível carregar o valor a receber/, true],
    ];
    for (const [reply, phrase, retryable] of cases) {
      previews = [reply, preview(PREVIEW)];
      const view = await mountPanel();
      await open(view.container);
      assert.match(said(view.container), phrase);
      assert.doesNotMatch(said(view.container), /R\$/, "sem prévia, nenhum valor");
      assert.doesNotMatch(said(view.container), TECHNICAL);
      const retry = button(dialog(view.container)!, /Tentar de novo/);
      assert.equal(Boolean(retry), retryable);
      if (retry) {
        await press(retry, "Tentar de novo");
        assert.match(said(view.container), /R\$ 300,00/);
      }
      await view.unmount();
    }
  });

  await t.test("CA-1f: mostra as diárias pendentes antes e depois de registrar", async () => {
    const dailyPending = { code: "NO_CURRENT_TARIFF", message: "Cadastre a tarifa da categoria." };
    previews = [preview({ ...NOTHING, dailyPending })];
    const nothing = await mountPanel();
    await open(nothing.container);
    assert.match(said(nothing.container), /Há diárias que ainda não foram lançadas/);
    assert.match(said(nothing.container), /Cadastre a tarifa da categoria/);
    assert.doesNotMatch(said(nothing.container), /Nada em aberto/);
    await nothing.unmount();

    previews = [preview({ ...PREVIEW, dailyPending }), preview({ ...NOTHING, dailyPending: null })];
    settles = [ok(settled())];
    const view = await mountPanel();
    await open(view.container);
    assert.match(said(view.container), /O pagamento de agora vale para as cobranças lançadas/);
    assert.doesNotMatch(said(view.container), /Nada do que é devido|Fica em aberto/);
    await change(method(view.container, "counter_received"), "counter_received");
    await change(dateField(view.container), PREVIEW.today);
    await submitTimes(view.container);
    assert.match(said(view.container), /Quitação registrada/);
    assert.match(said(view.container), /Há diárias que ainda não foram lançadas/);
    assert.doesNotMatch(said(view.container), /Nada, em|Nada em aberto|Fica em aberto/);
    await view.unmount();

    previews = [preview({ ...NOTHING, dailyPending: null })];
    const clear = await mountPanel();
    await open(clear.container);
    assert.match(said(clear.container), /Nada em aberto/);
    assert.doesNotMatch(said(clear.container), /Há diárias que ainda não foram lançadas/);
    await clear.unmount();
  });

  await t.test("P-DIARIA: atraso com tarifa vigente não pede cadastro", async () => {
    const dailyPending = { code: "DAILY_POSTING_PENDING", message: "As diárias atrasadas ainda serão lançadas." };
    previews = [preview({ ...PREVIEW, dailyPending }), preview({ ...NOTHING, dailyPending: null })];
    settles = [ok(settled())];
    const view = await mountPanel();
    await open(view.container);
    assert.match(said(view.container), /As diárias atrasadas ainda serão lançadas/);
    assert.doesNotMatch(said(view.container), /após o cadastro|depois do cadastro/);
    await change(method(view.container, "counter_received"), "counter_received");
    await change(dateField(view.container), PREVIEW.today);
    await submitTimes(view.container);
    assert.match(said(view.container), /Quitação registrada/);
    assert.doesNotMatch(said(view.container), /Há diárias que ainda não foram lançadas/);
    await view.unmount();
  });

  await t.test("nada em aberto e pátio sem conta: explica e não deixa enviar", async () => {
    previews = [preview(NOTHING)];
    const nothing = await mountPanel();
    await open(nothing.container);
    assert.match(said(nothing.container), /Nada em aberto/);
    assert.equal(find(nothing.container, "form", (el) => el.getAttribute("aria-label") === "Registrar quitação"), undefined);
    await nothing.unmount();

    for (const [problem, phrase] of [["yard_account_missing", /não tem conta de recebimento/], ["yard_account_inactive", /está desativada/], ["account_currency_mismatch", /outra moeda/]] as const) {
      previews = [preview({ ...PREVIEW, account: null, accountProblem: problem })];
      const view = await mountPanel();
      await open(view.container);
      assert.match(said(view.container), phrase);
      assert.match(said(view.container), /R\$ 300,00/, "o valor continua à vista");
      await change(method(view.container, "counter_received"), "counter_received");
      await submitTimes(view.container);
      assert.equal(sent().length, 0);
      await view.unmount();
    }
  });

  await t.test("falta escolher o meio ou a data é inválida: aponta e não envia", async () => {
    previews = [preview(PREVIEW)];
    const view = await mountPanel();
    await open(view.container);
    await submitTimes(view.container);
    assert.match(said(view.container), /Escolha como o pagamento entrou/);
    await change(method(view.container, "counter_received"), "counter_received");
    for (const date of ["2026-12-23", "2026-12-19", ""]) {
      await change(dateField(view.container), date);
      await submitTimes(view.container);
      assert.match(said(view.container), /Informe uma data de 20\/12\/2026 a 22\/12\/2026/);
    }
    assert.equal(sent().length, 0);
    await view.unmount();
  });

  await t.test("cobrança on-line aberta: avisa antes de registrar", async () => {
    for (const [status, warns] of [["pending", true], ["settled", false]] as const) {
      onlineStatus = status;
      previews = [preview(PREVIEW)];
      const view = await mountPanel({ permissions: [...SETTLE, "impound_payments:read", "screen:impound_online_payment"] });
      await open(view.container);
      assert.equal(/Há uma cobrança on-line aberta para este veículo/.test(said(view.container)), warns, status);
      await view.unmount();
    }
    onlineStatus = null;
  });

  await t.test("enviando: tudo travado e a janela não fecha; Escape fecha quando não está enviando", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const view = await sendCounter({ previews: [preview(PREVIEW)], settles: [new Promise<Reply>((resolve) => (answer = resolve))] });
    assert.match(said(view.container), /Registrando…/);
    assert.ok(disabled(method(view.container, "counter_received")) && disabled(dateField(view.container)), "o corpo enviado não muda");
    const escape = async () => {
      await act(async () => void dom.win.dispatchEvent({ type: "keydown", key: "Escape" } as never));
      await idle();
    };
    await escape();
    assert.ok(dialog(view.container), "enviando, a janela fica");
    answer(ok(settled()));
    await idle();
    assert.match(said(view.container), /Quitação registrada/);
    await escape();
    assert.equal(dialog(view.container), undefined);
    await view.unmount();
  });
});

test("dinheiro: so com caixa aberto e data de hoje", async () => {
  for (const cashSessionOpen of [null, false]) {
    previews = [preview({ ...PREVIEW, cashSessionOpen })];
    const view = await mountPanel();
    await open(view.container);
    assert.equal(disabled(method(view.container, "cash")), true, `${cashSessionOpen}: Dinheiro desligado`);
    assert.equal(disabled(method(view.container, "counter_received")), false, "o recebido no balcão não depende do caixa");
    assert.match(said(view.container), /Para receber em dinheiro, o caixa do pátio precisa estar aberto\./);
    await view.unmount();
  }
  previews = [preview({ ...PREVIEW, cashSessionOpen: true })];
  settles = [ok(settled())];
  const view = await mountPanel();
  await open(view.container);
  await change(dateField(view.container), "2026-12-20");
  await change(method(view.container, "cash"), "cash");
  assert.equal(disabled(dateField(view.container)), true, "em dinheiro, a data é a de hoje");
  await submitTimes(view.container);
  assert.equal(sent()[0].occurred_at, "2026-12-22");
  assert.equal(sent()[0].payment_method, "cash");
  await view.unmount();
});

test("dinheiro: abre o caixa ali mesmo e volta com o que ja estava preenchido", async (t) => {
  const field = (root: MiniDomNode, name: string) => elements(root, (el) => ["input", "textarea"].includes(el.localName) && propsOf(el).name === name)[0]!;
  const dialogs = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog").map((el) => el.getAttribute("aria-label"));
  const openCashWindow = async (root: MiniDomNode) => press(button(dialog(root)!, /^Abrir caixa$/), "Abrir caixa, na quitação");
  /** Na janela do caixa: informa a gaveta vazia, abre e volta. */
  async function openCashAndReturn(root: MiniDomNode) {
    await change(field(dialog(root)!, "valor"), "0");
    const form = find(root, "form", (el) => el.getAttribute("aria-label") === "Abrir caixa")!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await idle();
    assert.match(said(root), /Caixa aberto.*Ana ficou como quem abriu/);
    // Quem veio da quitação volta para ela: é o botão em destaque e onde o foco cai; fechar o caixa é o secundário.
    const back = button(dialog(root)!, /^Voltar para a quitação$/);
    const look = (el: MiniDomElement | undefined) => String(propsOf(el!).className);
    assert.match(look(back), /ui-button--primary/);
    assert.match(look(button(dialog(root)!, /^Fechar caixa$/)), /ui-button--secondary/);
    assert.deepEqual(elements(dialog(root)!, (el) => el.getAttribute("data-foco") !== null), [back]);
    await press(back, "Voltar para a quitação");
  }

  await t.test("caixa fechado: explica, abre e recebe em dinheiro com a data de hoje", async () => {
    previews = [preview({ ...PREVIEW, cashSessionOpen: false }), preview({ ...PREVIEW, cashSessionOpen: false }), preview({ ...PREVIEW, cashSessionOpen: true })];
    settles = [ok(settled())];
    boards = [ok({ data: [CASH_LINE] })];
    const view = await mountPanel();
    const root = view.container;
    await open(root);
    await change(method(root, "counter_received"), "counter_received");
    await change(dateField(root), "2026-12-21");
    await change(field(root, "observacao"), "Pago pelo irmão");
    await openCashWindow(root);
    assert.deepEqual(dialogs(root), ["Abrir caixa"], "uma janela por vez");
    assert.match(said(root), /Pátio Norte/);

    // Escape sai do caixa, não da quitação.
    await act(async () => void dom.win.dispatchEvent({ type: "keydown", key: "Escape" } as never));
    await idle();
    assert.deepEqual(dialogs(root), ["Registrar quitação"]);
    assert.equal(previewReads(), 2, "de volta do caixa, relê a prévia");
    assert.equal(disabled(method(root, "cash")), true, "sem abrir, segue desligado");

    await openCashWindow(root);
    await openCashAndReturn(root);
    assert.deepEqual(dialogs(root), ["Registrar quitação"]);
    assert.equal(propsOf(method(root, "counter_received")).checked, true, "o meio escolhido volta");
    assert.equal(propsOf(dateField(root)).value, "2026-12-21", "a data volta");
    assert.equal(propsOf(field(root, "observacao")).value, "Pago pelo irmão", "a observação volta");
    assert.equal(button(dialog(root)!, /^Abrir caixa$/), undefined, "com caixa aberto não há o que abrir");
    assert.equal(sent().length, 0, "abrir o caixa não quita nada");

    await change(method(root, "cash"), "cash");
    await submitTimes(root);
    const { client_action_id: _key, ...body } = sent()[0]!;
    assert.deepEqual(body, { amount: "300.00", account_id: ACCOUNT.id, payment_method: "cash", occurred_at: "2026-12-22", note: "Pago pelo irmão" });
    assert.match(said(root), /Quitação registrada/);
    await view.unmount();
  });

  await t.test("caixa fechado por outra pessoa entre abrir a janela e enviar: explica, e só envia de novo com caixa aberto", async () => {
    previews = [preview({ ...PREVIEW, cashSessionOpen: true }), preview({ ...PREVIEW, cashSessionOpen: false }), preview({ ...PREVIEW, cashSessionOpen: true })];
    settles = [refusal(422, "cash_session_required"), ok(settled())];
    boards = [ok({ data: [CASH_LINE] })];
    const view = await mountPanel();
    const root = view.container;
    await open(root);
    await change(method(root, "cash"), "cash");
    await submitTimes(root);
    assert.match(said(root), /A quitação não foi registrada/);
    assert.match(said(root), /o caixa do pátio precisa estar aberto/);
    assert.doesNotMatch(said(root), TECHNICAL);
    await submitTimes(root);
    assert.equal(sent().length, 1, "com o caixa fechado, nada sai");
    assert.match(said(root), /O caixa está fechado\. Abra o caixa ou escolha outra forma\./);

    await openCashWindow(root);
    await openCashAndReturn(root);
    assert.doesNotMatch(said(root), /não foi registrada|está fechado/, "o aviso antigo não fica");
    await submitTimes(root);
    assert.equal(sent().length, 2);
    assert.equal(sent()[1]!.payment_method, "cash", "a escolha foi mantida");
    assert.match(said(root), /Quitação registrada/);
    await view.unmount();
  });

  await t.test("o dia virou com a janela aberta: a data do dinheiro acompanha a do servidor", async () => {
    previews = [preview({ ...PREVIEW, cashSessionOpen: true }), preview({ ...PREVIEW, today: "2026-12-23", cashSessionOpen: true })];
    settles = [refusal(422, "settlement_cash_date_not_today"), ok(settled())];
    const view = await mountPanel();
    await open(view.container);
    await change(method(view.container, "cash"), "cash");
    await submitTimes(view.container);
    assert.match(said(view.container), /Dinheiro só é registrado com a data de hoje/);
    await submitTimes(view.container);
    assert.deepEqual(sent().map((body) => body.occurred_at), ["2026-12-22", "2026-12-23"]);
    await view.unmount();
  });

  await t.test("sem resposta, ou pátio fora do acesso: fica na quitação, com aviso", async () => {
    for (const [reply, phrase] of [["offline", /Não foi possível abrir a janela do caixa\. Tente de novo\./], [ok({ data: [] }), /Este pátio não está no seu acesso/], [refusal(403, "permission_required"), /não inclui o caixa do pátio/]] as const) {
      previews = [preview({ ...PREVIEW, cashSessionOpen: false })];
      boards = [reply];
      const view = await mountPanel();
      await open(view.container);
      await openCashWindow(view.container);
      assert.deepEqual(dialogs(view.container), ["Registrar quitação"]);
      assert.match(said(view.container), phrase);
      assert.doesNotMatch(said(view.container), TECHNICAL);
      assert.equal(disabled(button(dialog(view.container)!, /^Abrir caixa$/)!), false, "dá para tentar de novo");
      await view.unmount();
    }
  });

  await t.test("pátio sem conta: não oferece abrir o caixa", async () => {
    previews = [preview({ ...PREVIEW, account: null, accountProblem: "yard_account_missing", cashSessionOpen: null })];
    const view = await mountPanel();
    await open(view.container);
    assert.equal(button(dialog(view.container)!, /^Abrir caixa$/), undefined);
    await view.unmount();
  });
});

// ── Conserto da junta: valor DESTE ato, quitação desfeita e envio deixado de lado ─────────────────────────────────────

const cardSays = (root: MiniDomNode) => text(root).replace(/\u00a0/g, " ");
const AFTER_EARLIER = { ...PREVIEW, amount: "50.00", chargeCount: 1 };

test("tela: com quitacao anterior, mostra o que entrou neste ato", async (t) => {
  await t.test("pagamento: o valor e as cobranças são deste ato; o total do veículo tem rótulo próprio", async () => {
    // 50,00 entram agora; o livro soma 350,00; o servidor carimbou 3 linhas, duas delas diárias estornadas.
    const view = await sendCounter({
      previews: [preview({ ...AFTER_EARLIER, reversedDailyCount: 2 }), preview(NOTHING)],
      settles: [ok(settledAfterEarlier("50.00", "350.00", { settledCount: 3, estornoCount: 2 }))],
    });
    assert.match(said(view.container), /Total recebidoR\$ 50,00/);
    assert.match(said(view.container), /Cobranças quitadas1Diárias acertadas2/, "a diária estornada não é cobrança quitada");
    assert.match(said(view.container), /Total pago neste veículo, com esteR\$ 350,00/);
    await press(button(dialog(view.container)!, /^Fechar$/), "Fechar");
    assert.match(cardSays(view.container), /Recebido nesta quitaçãoR\$ 50,00/);
    assert.match(cardSays(view.container), /Quitação registrada1 encargo[^s]/);
    assert.match(cardSays(view.container), /Total pago neste veículo, com esta quitação: R\$ 350,00/);
    assert.doesNotMatch(cardSays(view.container), /Total quitado/);
    await view.unmount();
  });

  await t.test("sem pagamento anterior, o total do veículo não aparece", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW), preview(NOTHING)], settles: [ok(settled())] });
    assert.match(said(view.container), /Total recebidoR\$ 300,00/);
    assert.doesNotMatch(said(view.container), /Total pago neste veículo/);
    await view.unmount();
  });

  await t.test("depois de recarregar, a contagem continua a do envio, não a da prévia nova", async () => {
    const before = await sendCounter({ previews: [preview(AFTER_EARLIER)], settles: ["offline"] });
    await before.unmount();
    previews = [preview({ ...PREVIEW, amount: "80.00", chargeCount: 7 })];
    settles = [ok(settledAfterEarlier("50.00", "350.00", { replayed: true, settledCount: 3, estornoCount: 2 }))];
    const view = await mountPanel({ keepTab: true });
    await open(view.container);
    assert.match(said(view.container), /Total recebidoR\$ 50,00Cobranças quitadas1D/);
    await view.unmount();
  });

  await t.test("acerto: nenhum valor recebido; o que já estava pago aparece como anterior", async () => {
    previews = [preview(RECONCILE), preview(NOTHING)];
    settles = [ok({ data: { ...RECONCILED.data, settledTotal: "100.00", settledCount: 2 } })];
    const view = await mountPanel();
    await open(view.container);
    await submitTimes(view.container);
    assert.match(said(view.container), /Acerto registrado/);
    assert.doesNotMatch(said(view.container), /Total recebido|Cobranças quitadas/);
    assert.match(said(view.container), /Já pago antes neste veículoR\$ 100,00/);
    await press(button(dialog(view.container)!, /^Fechar$/), "Fechar");
    assert.match(cardSays(view.container), /Foi um acerto, sem valor recebido\.Já pago antes neste veículo: R\$ 100,00/);
    assert.doesNotMatch(cardSays(view.container), /Recebido nesta quitação/);
    await view.unmount();
  });

  await t.test("resposta de pagamento sem o valor do ato não vira registro", async () => {
    for (const settlement of [null, { ...settled().data.settlement, amount: undefined }]) {
      const view = await sendCounter({ previews: [preview(PREVIEW)], settles: [ok(settled({ settlement }))] });
      assert.doesNotMatch(said(view.container), RECORDED);
      assert.match(said(view.container), /continua em aberto/);
      await view.unmount();
    }
  });
});

test("tela: quitacao desfeita comeca outra, com chave nova", async (t) => {
  await t.test("o reenvio de um ato estornado diz que foi desfeito e abre uma quitação nova", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW)], settles: ["offline", refusal(409, "settlement_reversed"), ok(settled())] });
    await press(button(dialog(view.container)!, /Enviar de novo/), "Enviar de novo");
    assert.match(said(view.container), /Esta quitação foi desfeita/);
    assert.match(said(view.container), /foi estornada/);
    assert.equal(button(dialog(view.container)!, /Enviar de novo/), undefined, "o envio antigo não volta a ser oferecido");
    assert.equal(tabStorage.size, 0, "e não fica guardado");
    assert.equal(Boolean(propsOf(method(view.container, "counter_received")).checked), false, "quem atende escolhe a forma de novo");
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.notEqual(sent()[2].client_action_id, sent()[0].client_action_id, "quitação nova, chave nova");
    assert.match(said(view.container), RECORDED);
    await view.unmount();
  });

  await t.test("desfeita e sem nada em aberto: diz as duas coisas", async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW), preview(NOTHING)], settles: ["offline", refusal(409, "settlement_reversed")] });
    assert.match(said(view.container), /Nada em aberto/);
    assert.match(said(view.container), /foi estornada/);
    assert.doesNotMatch(said(view.container), /outro registro/);
    await view.unmount();
  });
});

test("tela: envio que o servidor nao recebeu pode ser trocado ou deixado de lado, sem gravar duas vezes", async (t) => {
  const lostCounter = async () => {
    const view = await sendCounter({ previews: [preview(PREVIEW)], settles: ["offline"] });
    assert.match(said(view.container), /Enviar de novo/);
    return view;
  };

  await t.test("trocar a forma: o envio novo leva a MESMA chave, e o servidor só aceita um dos dois", async () => {
    const view = await lostCounter();
    const reads = previewReads();
    await press(button(dialog(view.container)!, /Trocar a forma/), "Trocar a forma");
    assert.equal(previewReads(), reads + 1, "confere no servidor antes de largar o envio");
    assert.equal(sent().length, 1, "trocar não envia");
    assert.match(said(view.container), /Escolha de novo como o pagamento entrou/);
    settles = [ok(settled())];
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.equal(sent()[1].payment_method, "transfer");
    assert.equal(sent()[1].client_action_id, sent()[0].client_action_id, "a mesma chave: o pedido antigo, se chegar, é recusado");
    assert.match(said(view.container), /Quitação registrada/);
    assert.equal(tabStorage.size, 0);
    await view.unmount();
  });

  await t.test("o pedido antigo chega antes do novo: a tela mostra o que entrou, e não o que foi escolhido", async () => {
    const view = await lostCounter();
    await press(button(dialog(view.container)!, /Trocar a forma/), "Trocar a forma");
    previews = [preview(NOTHING)];
    settles = [refusal(409, "duplicate_action"), ok(settled({ replayed: true }))];
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.deepEqual(sent()[2], sent()[0], "pergunta com o pedido antigo, igual");
    assert.match(said(view.container), /O envio anterior chegou ao servidor e foi registrado/);
    assert.match(said(view.container), /Outra forma, no balcão/);
    assert.match(said(view.container), /Nada entrou em dobro/);
    assert.doesNotMatch(said(view.container), /Cartão/);
    assert.equal(tabStorage.size, 0);
    await view.unmount();
  });

  await t.test("a chave já tem registro e a resposta não vem: não afirma, e guarda tudo", async () => {
    const view = await lostCounter();
    await press(button(dialog(view.container)!, /Trocar a forma/), "Trocar a forma");
    settles = [refusal(409, "duplicate_action"), "offline"];
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.match(said(view.container), /Ainda sem confirmação/);
    assert.doesNotMatch(said(view.container), RECORDED);
    assert.ok(button(dialog(view.container)!, /Conferir de novo/));
    assert.equal(tabStorage.size, 2, "o envio novo e o deixado de lado");
    await view.unmount();
  });

  await t.test("o deixado de lado foi registrado e depois estornado: diz que foi desfeito, com chave nova", async () => {
    const view = await lostCounter();
    await press(button(dialog(view.container)!, /Trocar a forma/), "Trocar a forma");
    settles = [refusal(409, "duplicate_action"), refusal(409, "settlement_reversed"), ok(settled())];
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.match(said(view.container), /Esta quitação foi desfeita/);
    await change(method(view.container, "transfer"), "transfer");
    await submitTimes(view.container);
    assert.notEqual(sent()[3].client_action_id, sent()[0].client_action_id);
    await view.unmount();
  });

  await t.test("desistir: nada é enviado, o cartão volta ao normal e a chave fica guardada", async () => {
    const view = await lostCounter();
    const [first] = sent();
    await press(button(dialog(view.container)!, /Desistir do envio/), "Desistir do envio");
    assert.equal(sent().length, 1);
    assert.match(said(view.container), /Você desistiu deste envio/);
    assert.match(said(view.container), /R\$ 300,00 continua em aberto/);
    assert.doesNotMatch(said(view.container), NOT_RECORDED);
    await press(button(dialog(view.container)!, /^Fechar$/), "Fechar");
    assert.ok(button(view.container, /^Registrar quitação$/), "sem envio à espera de conferência");
    await view.unmount();

    // O mesmo valor em aberto: abre o formulário, avisa e não reenvia o antigo.
    const again = await mountPanel({ keepTab: true });
    await open(again.container);
    assert.equal(sent().length, 0, "o pedido antigo não é repetido: poderia entrar agora");
    assert.match(said(again.container), /Há um envio anterior que você deixou de lado/);
    settles = [ok(settled())];
    await change(method(again.container, "transfer"), "transfer");
    await submitTimes(again.container);
    assert.equal(sent()[0].client_action_id, first.client_action_id, "a mesma chave, mesmo depois de recarregar");
    await again.unmount();
  });

  await t.test("o pedido chega depois da desistência: ao abrir, a tela conta o que entrou", async () => {
    const view = await lostCounter();
    const [first] = sent();
    await press(button(dialog(view.container)!, /Desistir do envio/), "Desistir do envio");
    await view.unmount();
    previews = [preview(NOTHING)];
    settles = [ok(settled({ replayed: true }))];
    const again = await mountPanel({ keepTab: true });
    await open(again.container);
    assert.deepEqual(sent(), [first]);
    assert.match(said(again.container), /O envio anterior chegou ao servidor e foi registrado/);
    await again.unmount();
  });

  await t.test("sem conseguir perguntar pelo antigo: avisa e continua guardando", async () => {
    const view = await lostCounter();
    await press(button(dialog(view.container)!, /Desistir do envio/), "Desistir do envio");
    await view.unmount();
    previews = [preview(NOTHING)];
    settles = ["offline"];
    const again = await mountPanel({ keepTab: true });
    await open(again.container);
    assert.match(said(again.container), /Não foi possível conferir agora se ele entrou/);
    assert.equal(tabStorage.size, 1);
    await again.unmount();
  });

  await t.test("sem a confirmação do servidor não dá para largar o envio", async () => {
    const view = await lostCounter();
    previews = ["offline"];
    await press(button(dialog(view.container)!, /Trocar a forma/), "Trocar a forma");
    assert.match(said(view.container), /não foi possível confirmar/i);
    assert.equal(button(dialog(view.container)!, /Trocar a forma|Desistir do envio/), undefined);
    assert.equal(tabStorage.size, 1);
    await view.unmount();

    // O débito mudou no meio: quem decide é o servidor, com o mesmo pedido.
    const changed = await lostCounter();
    previews = [preview(NOTHING)];
    settles = [ok(settled({ replayed: true }))];
    await press(button(dialog(changed.container)!, /Desistir do envio/), "Desistir do envio");
    assert.deepEqual(sent()[1], sent()[0]);
    assert.match(said(changed.container), /já estava registrada/);
    await changed.unmount();
  });
});
