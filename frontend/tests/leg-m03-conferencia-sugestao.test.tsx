// B-LEG-M03-CONFERENCIA-PERIODO (F8) — T-37: a janela da conferência já preenchida pelo resumo do sistema antigo. React de
// verdade + mini-DOM; a rede (fetch) é o único dublê, no contrato da F7. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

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
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { ConferenciaPeriodoModal } = await import("../src/modules/patios/legacy-billing/ConferenciaPeriodoModal");
const { adaptReview, legacyBillingErrorMessage } = await import("../src/modules/patios/legacy-billing/legacy-billing.service");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ================================================ Dados ================================================

const PID = "00000000-0000-4000-8000-000000001001";
const ME = mockSession.user.name;
const PID_DIVERGENT = "00000000-0000-4000-8000-000000001002";
const YARD = "00000000-0000-4000-8000-0000000000a1";
const YARD_2 = "00000000-0000-4000-8000-0000000000a2";
const CHECK_1 = "00000000-0000-4000-8000-00000000c001";
const CHECK_2 = "00000000-0000-4000-8000-00000000c002";
const REMOVAL = "00000000-0000-4000-8000-00000000d001";

const row = (processId: string, plate: string, status: string, yardId = YARD) => ({
  processId,
  plate,
  vehicle: "Marca Modelo",
  yardId,
  yardName: yardId === YARD ? "Pátio Norte" : "Pátio Sul",
  enteredAt: "2026-06-10T17:30:00.000Z",
  status,
  legacyBilledThrough: null,
  checkedAt: null,
  legacyPaidOn: "2026-06-15",
});
const QUEUE = {
  data: [row(PID, "TST1A11", "pending"), row(PID_DIVERGENT, "TST2B22", "divergent", YARD_2)],
  meta: {
    total: 2,
    limit: 25,
    offset: 0,
    counts: { pending: 7, divergent: 2, confirmed: 5, promoted: 1 },
    pendingByYard: [
      { yardId: YARD, yardName: "Pátio Norte", count: 4 },
      { yardId: YARD_2, yardName: "Pátio Sul", count: 3 },
    ],
  },
};

type Json = Record<string, unknown>;
const record = (id: string, status: string, through: string | null, by: string, otherCharges: string | null = "none", note: string | null = null): Json => ({
  id,
  status,
  legacyBilledThrough: through,
  otherCharges,
  note,
  checkedAt: "2026-06-20T13:00:00.000Z",
  checkedBy: by,
});
function review(through: string | null, current: Json | null = null, extra: Json = {}, effect: Json = {}): Json {
  return {
    data: {
      status: current?.status ?? "pending",
      blockedReason: null,
      current,
      history: current ? [current] : [],
      entryDay: "2026-06-10",
      today: "2026-06-20",
      lastCapDay: "2026-12-06",
      legacy: { paidOn: "2026-06-15", items: null },
      otherCharges: [],
      canPostNewItems: true,
      effect: {
        legacyBilledThrough: through,
        requiresPrepaid: through !== null && through > "2026-06-20",
        firstErpDay: through === null ? "2026-06-10" : "2026-06-15",
        dailyCount: through === null ? 10 : 5,
        unitAmount: "45.00",
        total: through === null ? "450.00" : "225.00",
        remainingCapDays: 100,
        reversedDailies: 0,
        settledDays: [],
        blocked: null,
        ...effect,
      },
      ...extra,
    },
  };
}
const CREATED = { data: { id: CHECK_1, status: "confirmed", legacyBilledThrough: "2026-06-14", checkedAt: "2026-06-20T13:00:00.000Z", effect: { reversedDailies: 0, postedDailies: 5, postingBlocked: false } } };

// ================================================ Rede ================================================

type Call = { readonly method: string; readonly url: string; readonly body: Json | null; readonly signal?: AbortSignal };
type Handler = (call: Call) => Response | Promise<Response>;
let calls: Call[] = [];
let onQueue: Handler;
let onReview: Handler;
let onPost: Handler;
let onGate: Handler;
let onRelease: Handler;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });
const offline: Handler = () => {
  throw new TypeError("Failed to fetch");
};
const throughOf = (call: Call) => new URL(call.url, "http://x").searchParams.get("through");
const posts = () => calls.filter((call) => call.method === "POST" && call.url.includes("legacy-billed-period"));

function resetNetwork() {
  calls = [];
  onQueue = () => json(200, QUEUE);
  onReview = (call) => json(200, review(throughOf(call)));
  onPost = () => json(201, CREATED);
  onRelease = () => refuse(404, "release_not_found");
  onGate = () => json(200, { data: { applies: true, status: "pending", checkedAt: null, legacyBilledThrough: null } });
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), body: init?.body ? (JSON.parse(String(init.body)) as Json) : null, signal: init?.signal ?? undefined };
  calls.push(call);
  if (call.url.includes("/legacy-billed-periods/queue")) return onQueue(call);
  if (call.url.includes("/legacy-billed-period/review")) return onReview(call);
  if (call.url.includes("/release/legacy-billed-period")) return call.method === "POST" ? onPost(call) : onGate(call);
  if (call.url.endsWith("/release")) return onRelease(call);
  if (call.url.includes("/impound-processes")) return json(200, { items: [], pagination: { total: 0, limit: 100, offset: 0 } });
  if (call.url.includes("/yards")) return json(200, { items: [], pagination: { total: 0, limit: 100, offset: 0 } });
  return json(404, {});
}) as typeof fetch;

// ================================================ Arnês ================================================

const CONTEXT = { tenantId: "org-teste" };
const BOTH = ["impound:read", "charging:settle", "release:process", "charging:create"];

async function mount(node: React.ReactElement, permissions: string[], path = "/patios/liberacoes?aba=conferencia", roles: string[] = []) {
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: roles as never } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))) as never) as never);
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
const mountPage = (permissions = BOTH) => mount(h(LiberacoesPage), permissions);

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const button = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label))[0];
const input = (root: MiniDomNode, name: string, value?: string) =>
  all(root, (el) => (el.localName === "input" || el.localName === "textarea") && propsOf(el).name === name && (value === undefined || propsOf(el).value === value))[0];
const dialog = (root: MiniDomNode) => all(root, (el) => el.getAttribute("role") === "dialog")[0];
const isDisabled = (el: MiniDomElement | undefined) => Boolean(el && propsOf(el).disabled);

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  assert.equal(isDisabled(el), false, `${what} está desabilitado`);
  await act(async () => {
    (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}
async function change(el: MiniDomElement | undefined, value: string, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value, checked: true } });
  });
  await settle();
}
const submitForm = (root: MiniDomNode) => {
  const form = all(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário na janela");
  return propsOf(form).onSubmit as (event: unknown) => void;
};
const differentBox = (root: MiniDomNode) => {
  const label = all(dialog(root), (el) => el.localName === "label" && text(el).includes("Confirmei que são serviços diferentes"))[0];
  return label && all(label, (el) => el.localName === "input")[0];
};
async function submit(root: MiniDomNode, times = 1) {
  // Com duas ou mais cobranças digitadas, o primeiro clique só abre a comparação; quem grava é o clique seguinte.
  const compare = primary(root);
  if (compare && text(compare).trim() === "Comparar cobranças" && !isDisabled(compare)) {
    const before = posts().length;
    const open = submitForm(root);
    await act(async () => { for (let index = 0; index < times; index += 1) open({ preventDefault() {} }); });
    await settle();
    assert.equal(posts().length, before, "comparar não grava");
    assert.match(shown(root), /Confira as cobranças juntas e retire qualquer serviço repetido/);
    assert.notEqual(text(primary(root)).trim(), "Comparar cobranças");
    assert.ok(differentBox(root), "a confirmação aparece na janela");
  }
  const box = differentBox(root);
  if (box && propsOf(box).checked !== true) {
    assert.equal(isDisabled(primary(root)), true, "sem confirmar que são serviços diferentes, não grava");
    await act(async () => (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: true }, currentTarget: { checked: true } }));
    await settle();
  }
  const send = submitForm(root);
  await act(async () => {
    for (let index = 0; index < times; index += 1) send({ preventDefault() {} });
  });
  await settle();
}
async function openRow(container: MiniDomNode, plate: string) {
  const line = all(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row") && text(el).includes(plate))[0];
  await press(line, `linha ${plate}`);
}
async function openModal(container: MiniDomNode, label = "Registrar conferência") {
  await openRow(container, "TST1A11");
  await press(button(container, label), label);
  assert.ok(dialog(container), "a janela abriu");
}
const primary = (root: MiniDomNode) => all(dialog(root), (el) => el.localName === "button" && propsOf(el).type === "submit")[0];

// ================================================ Testes ================================================

const HASH = "a".repeat(64);
const HASH_2 = "b".repeat(64);
const TOW = { kind: "REMOVAL", kindReason: null, description: "Reboque", quantity: "1", unitAmount: "1164.35", amount: "1164.35" };
const FEE = { kind: "ADDITIONAL", kindReason: null, description: "Taxa de vistoria", quantity: "1", unitAmount: "50.00", amount: "50.00" };
const noKind = (item: Json): Json => ({ ...item, kind: null, kindReason: "source_unspecified" });
const evidence = (extra: Json = {}): Json => ({ hash: HASH, signals: [], frozenUnpaid: false, openCharge: false, items: [TOW, FEE], ...extra });
const withEvidence = (value: Json, suggestion = "nothing_received", extra: Json = {}): Handler => (call) => json(200, review(throughOf(call), null, { evidence: value, suggestion, ...extra }));
const checkedOf = (root: MiniDomNode, name: string) => all(dialog(root), (el) => el.localName === "input" && propsOf(el).name === name && propsOf(el).checked === true).map((el) => propsOf(el).value);
const lines = (root: MiniDomNode) => all(dialog(root), (el) => el.getAttribute("data-cobranca-nova") !== null);
const typed = (root: MiniDomNode) => lines(root).map((line) => [propsOf(all(line, (el) => el.localName === "select")[0]!).value, ...all(line, (el) => el.localName === "input").map((el) => propsOf(el).value)]);
const pickKind = (root: MiniDomNode, index: number, kind: string) => change(all(lines(root)[index]!, (el) => el.localName === "select")[0], kind, `tipo ${index}`);
const shown = (root: MiniDomNode) => text(dialog(root)).replace(/\s+/g, " ");
const SENT_LINES = [
  { kind: "REMOVAL", description: "Reboque", amount: "1164.35" },
  { kind: "ADDITIONAL", description: "Taxa de vistoria", amount: "50.00" },
];
async function open(handler: Handler, permissions = BOTH) {
  resetNetwork();
  onReview = handler;
  const page = await mountPage(permissions);
  await openModal(page.container);
  return page;
}

test("janela preenchida pede o clique", async () => {
  // Abrir não grava; com duas cobranças, comparar vem antes de confirmar.
  let page = await open(withEvidence(evidence()));
  assert.equal(posts().length, 0, "abrir faz zero envio");
  assert.deepEqual([checkedOf(page.container, "situacao"), checkedOf(page.container, "outras")], [["nothing"], ["posted"]]);
  assert.deepEqual(typed(page.container), [["REMOVAL", "Reboque", "1.164,35"], ["ADDITIONAL", "Taxa de vistoria", "50,00"]]);
  assert.match(shown(page.container), /O antigo não recebeu nada/);
  assert.match(shown(page.container), /Sem data de pagamento, conta quitada, cobrança autorizada nem nota\./);
  assert.equal(text(primary(page.container)).trim(), "Comparar cobranças");
  assert.equal(isDisabled(primary(page.container)), false);
  await submit(page.container, 2);
  assert.equal(posts().length, 1, "clique duplo grava uma vez");
  assert.deepEqual(posts()[0].body, {
    status: "confirmed",
    legacy_billed_through: null,
    nothing_billed: true,
    prepaid: false,
    other_charges: { answer: "posted", new_items: SENT_LINES, existing_charge_ids: [] },
    note: null,
    expected_check_id: null,
    evidence_hash: HASH,
  });
  await page.unmount();

  // Tirar linha pede motivo; pôr de volta desfaz; "nenhuma em aberto" tira todas.
  page = await open(withEvidence(evidence()));
  await press(button(page.container, "Tirar a cobrança Reboque"), "tirar o reboque");
  assert.match(shown(page.container), /Falta escrever por que Reboque não será cobrado/);
  await submit(page.container);
  assert.equal(posts().length, 0, "sem motivo não envia");
  await press(button(page.container, "Pôr de volta"), "Pôr de volta");
  assert.equal(isDisabled(primary(page.container)), false);
  await change(input(page.container, "outras", "none"), "none", "Nenhuma em aberto");
  assert.match(shown(page.container), /Falta escrever por que Taxa de vistoria e Reboque|Falta escrever por que Reboque e Taxa de vistoria/);
  await submit(page.container);
  assert.equal(posts().length, 0);
  await change(input(page.container, "outras", "posted"), "posted", "Sim");
  await press(button(page.container, "Tirar a cobrança Taxa de vistoria"), "tirar a taxa");
  await change(input(page.container, "motivo"), "Taxa dispensada no recibo", "motivo");
  await submit(page.container);
  assert.deepEqual(posts().map((call) => [(call.body!.other_charges as Json).new_items, call.body!.note]), [[[SENT_LINES[0]], "Taxa dispensada no recibo"]]);
  await page.unmount();

  // Sinal de recebimento, valor travado ou cobrança aberta: nada escolhido, nada escrito, e a tela diz o que achou.
  for (const [extra, sentence] of [
    [{ signals: ["paid_date", "invoice"] }, /Há sinal de recebimento no sistema antigo: data de pagamento e nota emitida\./],
    [{ signals: ["title_settled"] }, /: conta quitada\./],
    [{ signals: ["gateway_paid"] }, /: cobrança autorizada\./],
    [{ frozenUnpaid: true }, /tem valor travado\./],
    [{ openCharge: true }, /tem conta ou cobrança a conferir\./],
  ] as [Json, RegExp][]) {
    page = await open(withEvidence(evidence(extra), "person"));
    assert.deepEqual([checkedOf(page.container, "situacao"), checkedOf(page.container, "outras"), isDisabled(primary(page.container))], [[], [], true]);
    assert.match(shown(page.container), sentence);
    await change(input(page.container, "outras", "posted"), "posted", "Sim");
    assert.deepEqual(typed(page.container), [["REMOVAL", "Reboque", ""]], "só a linha em branco de hoje");
    assert.doesNotMatch(shown(page.container), /Sugestão|paid_date|title_settled|gateway_paid/);
    await page.unmount();
  }
});

test("item sem tipo: nada escolhido, linha com valor e tipo a escolher", async () => {
  // É o que a carga grava hoje: o antigo não diz se é reboque ou outra cobrança.
  const { container, unmount } = await open(withEvidence(evidence({ items: [noKind(TOW), noKind(FEE)] }), "person"));
  assert.deepEqual([checkedOf(container, "situacao"), checkedOf(container, "outras")], [[], []]);
  assert.match(shown(container), /O sistema antigo tem 2 cobranças sem receber: Reboque e Taxa de vistoria/);
  await change(input(container, "situacao", "nothing"), "nothing", "nada");
  await change(input(container, "outras", "posted"), "posted", "Sim");
  assert.deepEqual(typed(container), [["", "Reboque", "1.164,35"], ["", "Taxa de vistoria", "50,00"]]);
  assert.match(shown(container), /Falta escolher o tipo de cada cobrança/);
  await submit(container);
  assert.equal(posts().length, 0);
  await pickKind(container, 0, "REMOVAL");
  await pickKind(container, 1, "ADDITIONAL");
  await submit(container);
  assert.deepEqual((posts()[0].body!.other_charges as Json).new_items, SENT_LINES);
  assert.equal(posts()[0].body!.evidence_hash, HASH);
  await unmount();
});

test("item sem valor, zerado, ja lancado e resumo sem cobranca", async () => {
  let page = await open(withEvidence(evidence({ items: [{ ...TOW, unitAmount: null, amount: null }, { ...FEE, amount: "0.00" }] })));
  assert.deepEqual(typed(page.container), [["REMOVAL", "Reboque", ""]], "sem valor aparece em branco, nunca zero");
  assert.match(shown(page.container), /Sem valor a cobrar no antigo: Taxa de vistoria/);
  assert.match(shown(page.container), /Falta preencher a descrição e o valor/);
  await submit(page.container);
  assert.equal(posts().length, 0);
  await page.unmount();

  const posted = [{ id: REMOVAL, kind: "REMOVAL", kindLabel: "Reboque", description: "Remoção leve", amount: "180.00", settled: false }];
  page = await open(withEvidence(evidence({ items: [TOW] }), "nothing_received", { otherCharges: posted }));
  assert.equal(lines(page.container).length, 0, "reboque já lançado não é escrito de novo");
  assert.match(shown(page.container), /Já no ERP, marque na lista: Reboque/);
  assert.equal(isDisabled(primary(page.container)), true);
  await page.unmount();

  page = await open(withEvidence(evidence({ items: [] })));
  assert.deepEqual([checkedOf(page.container, "situacao"), checkedOf(page.container, "outras")], [["nothing"], []], "sem cobrança no resumo, a resposta é da pessoa");
  await page.unmount();

  page = await open(withEvidence(evidence(), "nothing_received", { canPostNewItems: false }));
  assert.equal(lines(page.container).length, 0);
  assert.match(shown(page.container), /chame o gestor/);
  assert.equal(isDisabled(primary(page.container)), true);
  await page.unmount();
});

test("sem resumo ou com registro anterior a janela e a de hoje", async () => {
  let page = await open(withEvidence(null as never, "person"));
  assert.deepEqual([checkedOf(page.container, "situacao"), checkedOf(page.container, "outras")], [[], []]);
  assert.equal(all(dialog(page.container), (el) => el.getAttribute("data-resumo-antigo") !== null).length, 0);
  assert.equal(text(primary(page.container)).trim(), "Registrar conferência");
  await change(input(page.container, "situacao", "nothing"), "nothing", "nada");
  await change(input(page.container, "outras", "none"), "none", "Nenhuma");
  await submit(page.container);
  assert.equal("evidence_hash" in posts()[0].body!, false);
  await page.unmount();

  resetNetwork();
  onReview = (call) => json(200, review(throughOf(call), record(CHECK_1, "divergent", null, ME, null, "Recibo ilegível"), { evidence: evidence(), suggestion: "nothing_received" }));
  page = await mountPage();
  await openModal(page.container, "Corrigir conferência");
  assert.deepEqual([checkedOf(page.container, "situacao"), checkedOf(page.container, "outras")], [[], []], "correção nunca vem respondida");
  await page.unmount();
});

test("resumo mudou: rele, pede nova conferencia e nao reenvia", async () => {
  const { container, unmount } = await open(withEvidence(evidence()));
  await press(button(container, "Lançar outra cobrança"), "Lançar outra cobrança");
  await change(all(lines(container)[2]!, (el) => el.localName === "input")[0], "Chaveiro", "descrição");
  await change(all(lines(container)[2]!, (el) => el.localName === "input")[1], "30,00", "valor");
  onPost = () => {
    onReview = withEvidence(evidence({ hash: HASH_2, items: [{ ...TOW, amount: "200.00" }] }));
    return refuse(409, "legacy_billed_period_evidence_changed");
  };
  await submit(container);
  assert.equal(posts().length, 1, "não reenvia sozinho");
  assert.match(shown(container), /O resumo do sistema antigo mudou/);
  assert.doesNotMatch(shown(container), /legacy_billed|Conferência registrada/);
  assert.deepEqual([checkedOf(container, "situacao"), checkedOf(container, "outras"), isDisabled(primary(container))], [[], [], true], "a pessoa responde de novo");
  onPost = () => json(201, CREATED);
  await change(input(container, "situacao", "nothing"), "nothing", "nada");
  await change(input(container, "outras", "posted"), "posted", "Sim");
  assert.deepEqual(typed(container), [["REMOVAL", "Reboque", "200,00"], ["ADDITIONAL", "Chaveiro", "30,00"]], "linhas do resumo novo e o que a pessoa digitou");
  await submit(container);
  assert.deepEqual(posts().map((call) => call.body!.evidence_hash), [HASH, HASH_2]);
  await unmount();
});

test("resposta perdida: o segundo envio leva a mesma chave", async () => {
  const { container, unmount } = await open(withEvidence(evidence()));
  onPost = offline;
  await submit(container);
  assert.match(shown(container), /O registro ainda não aparece/);
  assert.equal(posts().length, 1);
  onPost = () => json(201, CREATED);
  await submit(container);
  assert.equal(posts().length, 2);
  assert.deepEqual(posts()[1].body, posts()[0].body, "mesmo registro lido, mesmo resumo, mesmas cobranças");
  await unmount();
});

test("trocar de veiculo: a sugestao de um nunca e gravada no outro", async () => {
  resetNetwork();
  const other = evidence({ hash: HASH_2, items: [{ ...TOW, amount: "77.00" }] });
  const both: Handler = (call) => withEvidence(call.url.includes(PID_DIVERGENT) ? other : evidence())(call);
  onReview = (call) => (call.url.includes(PID_DIVERGENT) ? new Promise<Response>(() => undefined) : both(call));
  let swap!: (id: string) => void;
  const Host = () => {
    const [id, setId] = React.useState(PID);
    swap = setId;
    return h(ConferenciaPeriodoModal, { processId: id, vehicleLabel: id, enteredAt: null, context: CONTEXT, onSaved: () => undefined, onClose: () => undefined });
  };
  let page = await mount(h(Host), BOTH);
  assert.equal(isDisabled(primary(page.container)), false);
  const stale = submitForm(page.container);
  await act(async () => swap(PID_DIVERGENT));
  await settle();
  const form = all(page.container, (el) => el.localName === "form")[0];
  await act(async () => (form ? submitForm(page.container) : stale)({ preventDefault() {} }));
  await settle();
  assert.deepEqual(posts().filter((call) => call.url.includes(PID_DIVERGENT)), [], "nada do veículo A vai para o B");
  await page.unmount();

  resetNetwork();
  onReview = both;
  page = await mount(h(Host), BOTH);
  await change(input(page.container, "motivo"), "Motivo do veículo A", "motivo");
  await act(async () => swap(PID_DIVERGENT));
  await settle();
  assert.deepEqual(typed(page.container), [["REMOVAL", "Reboque", "77,00"]]);
  await submit(page.container);
  assert.deepEqual(posts().map((call) => [call.url.includes(PID_DIVERGENT), call.body!.evidence_hash, call.body!.note]), [[true, HASH_2, null]]);
  await page.unmount();
});

test("fechar sem mexer nao pergunta; contrato quebrado e erro", async () => {
  const { container, unmount } = await open(withEvidence(evidence()));
  await press(button(container, "Cancelar"), "Cancelar");
  assert.equal(dialog(container), undefined, "só o que o sistema escreveu não é trabalho a perder");
  await unmount();

  for (const broken of [{ signals: ["novo"] }, { items: [{ ...TOW, amount: undefined }] }, { frozenUnpaid: undefined }, { hash: "" }]) {
    assert.throws(() => adaptReview(review(null, null, { evidence: evidence(broken), suggestion: "nothing_received" })), /Não foi possível falar com o sistema/);
  }
  assert.equal(adaptReview(review(null, null, { evidence: null, suggestion: "nothing_received" })).suggestion, "person", "sem resumo nunca há sugestão");
  assert.match(legacyBillingErrorMessage("legacy_billed_period_evidence_changed", 409), /O resumo do sistema antigo mudou/);
});
