// B-LEG-M03-CONFERENCIA-PERIODO (F3) — T-20 e T-21: a aba "Conferência do sistema antigo", a janela de registro e o aviso
// do dossiê, montados de verdade (React + mini-DOM) com a borda de rede (fetch) como único dublê, no contrato da F2.
// Todos os dados são fictícios (repositório público).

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
const { ConferenciaPeriodoAviso } = await import("../src/modules/patios/legacy-billing/ConferenciaPeriodoAba");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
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
let onBatch: Handler;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });
const offline: Handler = () => {
  throw new TypeError("Failed to fetch");
};
const throughOf = (call: Call) => new URL(call.url, "http://x").searchParams.get("through");
const legacyCalls = () => calls.filter((call) => call.url.includes("legacy-billed-period"));
const posts = () => calls.filter((call) => call.method === "POST" && call.url.includes("legacy-billed-period"));

function resetNetwork() {
  calls = [];
  onQueue = () => json(200, QUEUE);
  onReview = (call) => json(200, review(throughOf(call)));
  onPost = () => json(201, CREATED);
  onBatch = () => refuse(500, "unexpected_batch_request");
  onRelease = () => refuse(404, "release_not_found");
  onGate = () => json(200, { data: { applies: true, status: "pending", checkedAt: null, legacyBilledThrough: null } });
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), body: init?.body ? (JSON.parse(String(init.body)) as Json) : null, signal: init?.signal ?? undefined };
  calls.push(call);
  if (call.url.endsWith("/legacy-billed-periods/batch")) return onBatch(call);
  if (call.url.includes("/legacy-billed-periods/queue")) return onQueue(call);
  if (call.url.includes("/legacy-billed-period/review")) return onReview(call);
  if (call.url.includes("/release/legacy-billed-period")) return call.method === "POST" ? onPost(call) : onGate(call);
  if (call.url.endsWith("/release")) return onRelease(call);
  if (call.url.includes("/impound-processes")) return json(200, { items: [], pagination: { total: 0, limit: 100, offset: 0 } });
  if (call.url.includes("/yards")) return json(200, { items: [], pagination: { total: 0, limit: 100, offset: 0 } });
  return json(404, {});
}) as typeof fetch;

// ================================================ Arnês ================================================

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
async function submit(root: MiniDomNode, times = 1) {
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
async function fillConfirmed(container: MiniDomNode, day = "2026-06-14") {
  await change(input(container, "situacao", "through"), "through", "Conferido até um dia");
  await change(input(container, "ultimo-dia"), day, "último dia");
  await change(input(container, "outras", "none"), "none", "Nenhuma em aberto");
}
const primary = (root: MiniDomNode) => all(dialog(root), (el) => el.localName === "button" && propsOf(el).type === "submit")[0];

// ================================================ Testes ================================================

test("aba e botao so com as duas chaves", async () => {
  for (const missing of ["charging:settle", "release:process"]) {
    resetNetwork();
    const page = await mountPage(BOTH.filter((key) => key !== missing));
    assert.doesNotMatch(text(page.container), /sistema antigo/i, `sem ${missing}, a aba não aparece`);
    assert.equal(button(page.container, "Batem exatamente"), undefined);
    assert.equal(button(page.container, "Conferir em lote"), undefined);
    assert.equal(legacyCalls().length, 0, `sem ${missing}, nenhuma chamada`);
    await page.unmount();

    const notice = await mount(h(ConferenciaPeriodoAviso, { processId: PID, vehicleLabel: "TST1A11", enteredAt: null, onDone: () => undefined }), BOTH.filter((key) => key !== missing));
    assert.match(text(notice.container), /Saída bloqueada: falta conferir.*Peça a conferência a quem cuida da liberação, ao supervisor do pátio ou ao gestor\./s);
    assert.equal(button(notice.container, "Conferir período"), undefined, `sem ${missing}, sem botão no dossiê`);
    await notice.unmount();
  }

  resetNetwork();
  const page = await mountPage();
  assert.ok(button(page.container, "Conferência do sistema antigo"), "com as duas chaves, a aba aparece");
  assert.match(text(page.container), /TST1A11/);
  await page.unmount();

  resetNetwork();
  onQueue = () => refuse(403, "organization_scope_required");
  const denied = await mountPage();
  assert.match(text(denied.container), /Acesso não permitido/);
  assert.doesNotMatch(text(denied.container), /TST1A11|organization_scope/);
  await denied.unmount();

  resetNetwork();
  const notice = await mount(h(ConferenciaPeriodoAviso, { processId: PID, vehicleLabel: "TST1A11", enteredAt: null, onDone: () => undefined }), BOTH);
  await press(button(notice.container, "Conferir período"), "Conferir período");
  assert.match(text(dialog(notice.container)), /O que o recibo antigo mostra\?/, "o dossiê abre a mesma janela");
  await notice.unmount();

  // Perfil de pátio que o servidor não deixa ler a liberação pelo dossiê: o aviso e o botão continuam lá.
  resetNetwork();
  onBatch = () => refuse(500, "unexpected_batch_request");
  onRelease = () => refuse(403, "screen_permission_required");
  const process = { id: PID, status: "ACTIVE_CUSTODY", vehiclePlate: "TST1A11", vehicleBrand: null, vehicleModel: null, enteredAt: null };
  const panel = await mount(h(LiberacaoPanel, { process: process as never, statement: null, context: {}, onDone: () => undefined }), BOTH);
  assert.match(text(panel.container), /Sem acesso à liberação/);
  assert.ok(button(panel.container, "Conferir período"), "o botão não some junto com a liberação");
  await panel.unmount();

  resetNetwork();
  onGate = () => json(200, { data: { applies: false, status: "not_applicable", checkedAt: null, legacyBilledThrough: null } });
  const common = await mount(h(ConferenciaPeriodoAviso, { processId: PID, vehicleLabel: "TST1A11", enteredAt: null, onDone: () => undefined }), BOTH);
  assert.equal(text(common.container), "", "veículo comum: nada muda no dossiê");
  await common.unmount();
});

/** Relógio da busca: só as esperas de 350 ms ficam nas mãos do teste; as demais seguem o relógio de verdade. */
function holdSearchDelay() {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const waiting = new Map<number, () => void>();
  let next = -1;
  globalThis.setTimeout = ((run: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== 350) return (real.set as (...args: unknown[]) => unknown)(run, delay, ...rest);
    next -= 1;
    waiting.set(next, run);
    return next;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => (typeof id === "number" && waiting.delete(id) ? undefined : real.clear(id as number))) as typeof clearTimeout;
  return {
    pending: () => waiting.size,
    pass: async () => {
      const due = [...waiting.values()];
      waiting.clear();
      await act(async () => due.forEach((run) => run()));
      await settle();
    },
    restore: () => {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    },
  };
}
const typeSearch = async (container: MiniDomNode, value: string) => {
  const box = all(container, (el) => el.localName === "input" && propsOf(el).placeholder === "Placa ou modelo…")[0];
  await change(box, value, "campo de busca");
};

test("busca da fila espera a pessoa parar de digitar e cancela o pedido velho", async () => {
  resetNetwork();
  const queueCalls = () => calls.filter((call) => call.url.includes("/queue"));
  const clock = holdSearchDelay();
  try {
    const page = await mountPage();
    await clock.pass();
    assert.equal(queueCalls().length, 1);
    let release: (response: Response) => void = () => undefined;
    onQueue = () => new Promise<Response>((resolve) => { release = resolve; });
    for (const value of ["T", "TS", "TST", "TST2", "TST2B", "TST2B2", "TST2B22"]) await typeSearch(page.container, value);
    assert.equal(queueCalls().length, 1, "digitando, nenhum pedido");
    assert.equal(clock.pending(), 1, "cada letra recomeça a espera");
    await clock.pass();
    assert.deepEqual(queueCalls().slice(1).map((call) => new URL(call.url, "http://x").searchParams.get("q")), ["TST2B22"], "uma placa, um pedido");

    // Trocou a busca com o pedido no ar: o velho é cancelado, e a resposta atrasada dele não aparece.
    const late = release;
    onQueue = () => json(200, { ...QUEUE, data: [row(PID, "NOV4D44", "pending")] });
    await typeSearch(page.container, "NOV");
    await clock.pass();
    const [, old, current] = queueCalls();
    assert.deepEqual([old?.signal?.aborted, current?.signal?.aborted, queueCalls().length], [true, false, 3]);
    late(json(200, { ...QUEUE, data: [row(PID, "VEL0A00", "pending")] }));
    await settle();
    assert.match(text(page.container), /NOV4D44/);
    assert.doesNotMatch(text(page.container), /VEL0A00/);
    await page.unmount();
  } finally {
    clock.restore();
  }
});

test("busca nova volta para a primeira pagina num pedido so", async () => {
  resetNetwork();
  onQueue = () => json(200, { ...QUEUE, meta: { ...QUEUE.meta, total: 60 } });
  const asked = () => calls.filter((call) => call.url.includes("/queue")).map((call) => new URL(call.url, "http://x").searchParams).map((params) => [params.get("q"), params.get("offset")]);
  const clock = holdSearchDelay();
  try {
    const page = await mountPage();
    await clock.pass();
    const goNext = () => press(all(page.container, (el) => el.localName === "button" && text(el).includes("Próxima"))[0], "Próxima");
    await goNext();
    for (const value of ["TST", "", "TST"]) {
      await typeSearch(page.container, value);
      await clock.pass();
      if (value) await goNext();
    }
    assert.deepEqual(asked(), [[null, "0"], [null, "25"], ["TST", "0"], ["TST", "25"], [null, "0"], ["TST", "0"], ["TST", "25"]]);
    await page.unmount();
  } finally {
    clock.restore();
  }
});

test("efeito antes de confirmar e 409 sem reenvio", async () => {
  resetNetwork();
  const mine = record(CHECK_1, "confirmed", "2026-06-12", "Pessoa Um");
  const theirs = record(CHECK_2, "confirmed", "2026-06-16", "Pessoa Dois");
  let latest = mine;
  onReview = (call) => json(200, review(throughOf(call), latest));
  onPost = () => {
    latest = theirs;
    return refuse(409, "legacy_billed_period_changed");
  };
  const { container, unmount } = await mountPage();

  // Cartões e barras filtram.
  assert.match(calls.find((call) => call.url.includes("/queue"))!.url, /status=pending/, "abre no que falta fazer");
  await press(button(container, "Divergentes"), "cartão Divergentes");
  assert.match(calls.at(-1)!.url, /status=divergent/);
  await press(all(container, (el) => el.getAttribute("data-alvo") === YARD_2)[0], "barra do Pátio Sul");
  assert.match(calls.at(-1)!.url, new RegExp(`status=pending.*yard_id=${YARD_2}`), "a barra conta quem aguarda e a lista mostra os mesmos");

  await openModal(container, "Corrigir conferência");
  assert.equal(isDisabled(primary(container)), true, "nada vem marcado");
  await change(input(container, "situacao", "through"), "through", "Conferido até um dia");
  await change(input(container, "ultimo-dia"), "2026-06-14", "último dia");
  assert.match(text(dialog(container)), /O ERP cobra a partir de 15\/06\/2026: 5 diárias, R\$\s225,00/, "o efeito do servidor antes de confirmar");
  assert.match(text(dialog(container)), /Falta responder se ficou alguma cobrança/);
  await change(input(container, "outras", "none"), "none", "Nenhuma em aberto");
  assert.match(text(dialog(container)), /Falta escrever o motivo/, "correção pede motivo");
  await change(input(container, "motivo"), "Recibo conferido de novo", "motivo");
  await submit(container);

  assert.equal(posts().length, 1, "um envio só: nada de reenvio sozinho");
  assert.deepEqual(posts()[0].body, {
    status: "confirmed",
    legacy_billed_through: "2026-06-14",
    nothing_billed: false,
    prepaid: false,
    other_charges: { answer: "none", new_items: [], existing_charge_ids: [] },
    note: "Recibo conferido de novo",
    expected_check_id: CHECK_1,
  });
  const after409 = text(dialog(container));
  assert.match(after409, /Outra pessoa registrou esta conferência agora/);
  assert.match(after409, /Registro atual: Conferido até 16\/06\/2026.*Pessoa Dois/s);
  assert.equal(propsOf(input(container, "motivo")).value, "Recibo conferido de novo", "o que a pessoa escreveu continua lá");
  await unmount();
});

test("clique duplo grava uma vez e a conclusao diz o que acontece com a saida", async () => {
  resetNetwork();
  const { container, unmount } = await mountPage();
  await openModal(container);
  await fillConfirmed(container);
  await submit(container, 2);
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].body?.expected_check_id, null);
  assert.match(text(dialog(container)), /Conferência registrada.*Conferido até 14\/06\/2026.*5 diárias lançadas no ERP.*A conferência não bloqueia mais/s);
  await unmount();
});

test("queda de rede e 502, 503 e 504: rele antes de afirmar", async () => {
  for (const failure of [offline, () => json(502, {}), () => json(503, {}), () => json(504, {})] as Handler[]) {
    // Não gravou: diz que não consta, guarda o preenchido e deixa registrar de novo.
    resetNetwork();
    onPost = failure;
    let page = await mountPage();
    await openModal(page.container);
    await fillConfirmed(page.container);
    await submit(page.container);
    assert.match(text(dialog(page.container)), /O registro ainda não aparece/);
    assert.doesNotMatch(text(page.container), /Failed to fetch|Conferência registrada/);
    assert.equal(posts().length, 1);
    assert.equal(isDisabled(primary(page.container)), false);
    await page.unmount();

    // Gravou e a resposta se perdeu: a releitura acha o registro e a tela conclui sem novo envio.
    resetNetwork();
    let written = false;
    onPost = (call) => {
      written = true;
      return failure(call);
    };
    onReview = (call) => json(200, review(throughOf(call), written ? record(CHECK_1, "confirmed", "2026-06-14", ME) : null));
    page = await mountPage();
    await openModal(page.container);
    await fillConfirmed(page.container);
    await submit(page.container);
    assert.match(text(dialog(page.container)), /Conferência registrada/);
    assert.equal(posts().length, 1);
    await page.unmount();
  }

  // A releitura também falha: não afirma nada e só oferece verificar.
  resetNetwork();
  const { container, unmount } = await mountPage();
  await openModal(container);
  await fillConfirmed(container);
  onPost = offline;
  onReview = offline;
  await submit(container);
  assert.match(text(dialog(container)), /Ainda não sabemos se gravou/);
  assert.equal(primary(container), undefined, "sem botão de registrar enquanto não se sabe");
  onReview = (call) => json(200, review(throughOf(call)));
  await press(button(container, "Verificar o registro"), "Verificar o registro");
  assert.match(text(dialog(container)), /O registro ainda não aparece/);
  assert.equal(posts().length, 1);
  await unmount();
});

test("resposta perdida: so afirma que gravou com prova de que o registro e o proprio envio", async () => {
  const charge = (id: string, kind: string, description: string, amount: string) => ({ id, kind, kindLabel: kind, description, amount, settled: false });
  const REMOVAL_LINE = charge(REMOVAL, "REMOVAL", "Reboque", "164.00");
  const KM_LINE = charge("00000000-0000-4000-8000-00000000d002", "ADDITIONAL", "Km excedente", "240.00");
  const NOTE = "Recibo 42";
  // Quem envia: nada cobrado, reboque de 164,00 e km excedente de 240,00, com motivo. A resposta se perde.
  async function lose(current: Json, charges: Json[], effect: Json = {}) {
    resetNetwork();
    let sent = false;
    onPost = (call) => {
      sent = true;
      return offline(call);
    };
    onReview = (call) => json(200, review(throughOf(call), sent ? current : null, { otherCharges: sent ? charges : [] }, effect));
    const page = await mountPage();
    await openModal(page.container);
    await change(input(page.container, "situacao", "nothing"), "nothing", "O antigo não cobrou nada");
    await change(input(page.container, "outras", "posted"), "posted", "Sim, há cobranças em aberto");
    await press(button(page.container, "Lançar outra cobrança"), "Lançar outra cobrança");
    const fields = () => all(dialog(page.container), (el) => el.getAttribute("data-cobranca-nova") !== null).map((line) => all(line, (el) => el.localName === "input"));
    await change(fields()[0][1], "164,00", "valor do reboque");
    await change(fields()[1][0], "Km excedente", "descrição");
    await change(fields()[1][1], "240,00", "valor");
    await change(input(page.container, "motivo"), NOTE, "motivo");
    await confirmTypedItems(page.container);
    await submit(page.container);
    assert.equal(posts().length, 1);
    return page;
  }

  const notMine: [string, Json, Json[]][] = [
    ["outra pessoa, só o reboque", record(CHECK_2, "confirmed", null, "Pessoa Dois", "posted"), [REMOVAL_LINE]],
    ["outra pessoa, tudo igual menos o nome", record(CHECK_2, "confirmed", null, "Pessoa Dois", "posted", NOTE), [REMOVAL_LINE, KM_LINE]],
    ["mesmo nome, falta uma cobrança", record(CHECK_2, "confirmed", null, ME, "posted", NOTE), [REMOVAL_LINE]],
    ["mesmo nome, valor diferente", record(CHECK_2, "confirmed", null, ME, "posted", NOTE), [REMOVAL_LINE, { ...KM_LINE, amount: "24.00" }]],
    ["mesmo nome, motivo diferente", record(CHECK_2, "confirmed", null, ME, "posted", "Outro recibo"), [REMOVAL_LINE, KM_LINE]],
  ];
  for (const [what, current, charges] of notMine) {
    const page = await lose(current, charges);
    const shown = text(dialog(page.container));
    assert.doesNotMatch(shown, /Conferência registrada/, `${what}: não afirma que gravou`);
    assert.match(shown, /Não dá para confirmar se o seu envio entrou/, what);
    assert.match(shown, /Registro atual: Conferido.*Cobranças no ERP: Reboque R\$\s164,00/s, `${what}: mostra o que está gravado`);
    const typed = all(dialog(page.container), (el) => el.getAttribute("data-cobranca-nova") !== null).map((line) => all(line, (el) => el.localName === "input").map((el) => propsOf(el).value));
    assert.deepEqual(typed, [["Reboque", "164,00"], ["Km excedente", "240,00"]], `${what}: o que foi digitado continua`);
    assert.equal(propsOf(input(page.container, "motivo")).value, NOTE);
    await page.unmount();
  }

  const mine = await lose(record(CHECK_1, "confirmed", null, ME, "posted", NOTE), [REMOVAL_LINE, KM_LINE], { blocked: "no_current_tariff", unitAmount: null, total: null });
  assert.match(text(dialog(mine.container)), /Conferência registrada.*As diárias ainda não foram lançadas/s, "com prova, conclui e avisa a falta de tarifa");
  await mine.unmount();
});

test("trocar de veiculo fecha a janela e nunca grava no veiculo errado", async () => {
  // Voltar/Avançar do navegador ou ?dossie=B: o mesmo painel passa do veículo A para o B com a janela aberta.
  resetNetwork();
  let swap!: (id: string) => void;
  const Host = ({ kind }: { kind: "aviso" | "janela" }) => {
    const [id, setId] = React.useState(PID);
    swap = setId;
    const common = { processId: id, vehicleLabel: id === PID ? "TST1A11" : "TST2B22", enteredAt: null };
    return kind === "aviso"
      ? h(ConferenciaPeriodoAviso, { ...common, onDone: () => undefined })
      : h(ConferenciaPeriodoModal, { ...common, context: { tenantId: "org-teste" }, onSaved: () => undefined, onClose: () => undefined });
  };
  const notice = await mount(h(Host, { kind: "aviso" }), BOTH);
  await press(button(notice.container, "Conferir período"), "Conferir período");
  await fillConfirmed(notice.container);
  await act(async () => swap(PID_DIVERGENT));
  await settle();
  assert.equal(dialog(notice.container), undefined, "a janela do veículo A fechou");
  await press(button(notice.container, "Conferir período"), "Conferir período do veículo B");
  assert.equal(propsOf(input(notice.container, "situacao", "through")).checked, false, "o veículo B começa em branco");
  assert.equal(posts().length, 0);
  await notice.unmount();

  // A janela sozinha, sem a chave de quem a monta: enquanto a revisão do veículo B não chega, não há o que enviar.
  resetNetwork();
  onReview = (call) => (call.url.includes(PID_DIVERGENT) ? new Promise<Response>(() => undefined) : json(200, review(throughOf(call))));
  const alone = await mount(h(Host, { kind: "janela" }), BOTH);
  await fillConfirmed(alone.container);
  const send = submitForm(alone.container);
  await act(async () => swap(PID_DIVERGENT));
  await settle();
  const form = all(alone.container, (el) => el.localName === "form")[0];
  await act(async () => (form ? submitForm(alone.container) : send)({ preventDefault() {} }));
  await settle();
  assert.deepEqual(posts().filter((call) => call.url.includes(PID_DIVERGENT)), [], "nada do veículo A foi enviado para o B");
  await alone.unmount();

  // E com a revisão do veículo B na tela, nada do que foi preenchido para o A continua marcado.
  resetNetwork();
  const swapped = await mount(h(Host, { kind: "janela" }), BOTH);
  await fillConfirmed(swapped.container);
  await act(async () => swap(PID_DIVERGENT));
  await settle();
  assert.equal(propsOf(input(swapped.container, "situacao", "through")).checked, false);
  assert.equal(isDisabled(primary(swapped.container)), true);
  await swapped.unmount();
});

test("administrador de plataforma nao ve a acao que o servidor sempre recusa", async () => {
  resetNetwork();
  const page = await mount(h(LiberacoesPage), BOTH, undefined, ["Super Admin"]);
  assert.doesNotMatch(text(page.container), /sistema antigo/i);
  assert.equal(legacyCalls().length, 0);
  await page.unmount();
  const notice = await mount(h(ConferenciaPeriodoAviso, { processId: PID, vehicleLabel: "TST1A11", enteredAt: null, onDone: () => undefined }), BOTH, undefined, ["Super Admin"]);
  assert.equal(button(notice.container, "Conferir período"), undefined);
  assert.match(text(notice.container), /Peça a conferência a quem cuida da liberação, ao supervisor do pátio ou ao gestor/);
  await notice.unmount();
});

test("resposta atrasada ou falha nao apaga a lista", async () => {
  resetNetwork();
  const { container, unmount } = await mountPage();
  assert.match(text(container), /TST1A11/);

  onQueue = offline;
  const tick = dom.intervals.filter((entry) => entry.fn);
  await act(async () => tick.forEach((entry) => entry.fn?.()));
  await settle();
  assert.match(text(container), /Dados desatualizados/);
  assert.match(text(container), /TST1A11/, "a lista fica");

  // O recorte antigo responde DEPOIS do novo: vale o novo.
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  onQueue = async (call) => {
    if (call.url.includes("status=divergent")) {
      await slow;
      return json(200, { ...QUEUE, data: [row(PID_DIVERGENT, "ATRASADA", "divergent")] });
    }
    return json(200, { ...QUEUE, data: [row(PID, "NOVA1A11", "confirmed")] });
  };
  await press(button(container, "Divergentes"), "Divergentes");
  await press(button(container, "Conferidos"), "Conferidos");
  release();
  await settle();
  assert.match(text(container), /NOVA1A11/);
  assert.doesNotMatch(text(container), /ATRASADA|Failed to fetch/);
  await unmount();
});

test("outras cobrancas: resposta obrigatoria, nova linha, ja lancada e perfil sem lancamento", async () => {
  resetNetwork();
  const posted = { otherCharges: [{ id: REMOVAL, kind: "REMOVAL", kindLabel: "Reboque", description: "Reboque", amount: "180.00", settled: false }] };
  onReview = (call) => json(200, review(throughOf(call), null, posted));
  let page = await mountPage();
  await openModal(page.container);
  await fillConfirmed(page.container);
  await change(input(page.container, "outras", "posted"), "posted", "Sim, há cobranças em aberto");
  assert.equal(isDisabled(primary(page.container)), true);
  assert.match(text(dialog(page.container)), /Falta lançar ou marcar ao menos uma cobrança/);
  const checkbox = all(dialog(page.container), (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
  await change(checkbox, "on", "reboque já lançado");
  await press(button(page.container, "Lançar outra cobrança"), "Lançar outra cobrança");
  const line = all(dialog(page.container), (el) => el.getAttribute("data-cobranca-nova") !== null)[0];
  const fields = all(line, (el) => el.localName === "input");
  await change(fields[0], "Taxa de vistoria", "descrição");
  await change(all(line, (el) => el.localName === "input")[1], "1.234,50", "valor");
  await submit(page.container);
  assert.deepEqual(posts()[0].body?.other_charges, {
    answer: "posted",
    new_items: [{ kind: "ADDITIONAL", description: "Taxa de vistoria", amount: "1234.50" }],
    existing_charge_ids: [REMOVAL],
  });
  assert.match(text(dialog(page.container)), /Só abre depois de quitar as cobranças em aberto/);
  await page.unmount();

  resetNetwork();
  onReview = (call) => json(200, review(throughOf(call), null, { canPostNewItems: false }));
  page = await mountPage(BOTH.filter((key) => key !== "charging:create"));
  await openModal(page.container);
  await change(input(page.container, "outras", "posted"), "posted", "Sim, há cobranças em aberto");
  assert.equal(button(page.container, "Lançar outra cobrança"), undefined);
  assert.match(text(dialog(page.container)), /chame o gestor/);
  await page.unmount();
});

test("divergente, adiantado, nada cobrado, dia pago duas vezes e sem tarifa", async () => {
  resetNetwork();
  let page = await mountPage();
  await openModal(page.container);
  await change(input(page.container, "situacao", "divergent"), "divergent", "Divergente");
  assert.match(text(dialog(page.container)), /A saída do veículo continua bloqueada/);
  assert.equal(isDisabled(primary(page.container)), true);
  await change(input(page.container, "motivo"), "Recibo ilegível", "motivo");
  await submit(page.container);
  assert.deepEqual(posts()[0].body, { status: "divergent", legacy_billed_through: null, nothing_billed: false, prepaid: false, note: "Recibo ilegível", expected_check_id: null });
  await page.unmount();

  resetNetwork();
  onReview = (call) => json(200, review(throughOf(call), null, {}, throughOf(call) ? { firstErpDay: "2026-06-26", dailyCount: 0, total: "0.00" } : {}));
  page = await mountPage();
  await openModal(page.container);
  await fillConfirmed(page.container, "2026-06-25");
  assert.match(text(dialog(page.container)), /Pagamento adiantado: o ERP volta a cobrar em 26\/06\/2026/);
  assert.equal(isDisabled(primary(page.container)), true, "adiantado exige motivo");
  await change(input(page.container, "motivo"), "Pago até 25/06", "motivo");
  await submit(page.container);
  assert.equal(posts()[0].body?.prepaid, true);
  await page.unmount();

  resetNetwork();
  page = await mountPage();
  await openModal(page.container);
  await change(input(page.container, "situacao", "nothing"), "nothing", "O antigo não cobrou nada");
  await change(input(page.container, "outras", "none"), "none", "Nenhuma em aberto");
  assert.match(text(dialog(page.container)), /a partir de 10\/06\/2026: 10 diárias, R\$\s450,00/);
  await submit(page.container);
  assert.equal(posts()[0].body?.nothing_billed, true);
  assert.equal(posts()[0].body?.legacy_billed_through, null);
  await page.unmount();

  resetNetwork();
  onReview = (call) => json(200, review(throughOf(call), null, {}, { settledDays: ["2026-06-13", "2026-06-14"] }));
  page = await mountPage();
  await openModal(page.container);
  await fillConfirmed(page.container);
  assert.match(text(dialog(page.container)), /Estes dias já foram pagos no ERP: 13\/06\/2026, 14\/06\/2026.*A conferência atual continua valendo/s);
  assert.equal(isDisabled(primary(page.container)), true);
  await page.unmount();

  resetNetwork();
  onReview = (call) => json(200, review(throughOf(call), null, {}, { blocked: "no_current_tariff", unitAmount: null, total: null }));
  page = await mountPage();
  await openModal(page.container);
  await fillConfirmed(page.container);
  assert.match(text(dialog(page.container)), /Falta tarifa vigente na data de entrada/);
  assert.equal(isDisabled(primary(page.container)), false, "a conferência pode ser gravada");
  await page.unmount();
});

// F2 de B-PAGOU-PARA-DIARIA: quem pagou tudo no sistema antigo. O servidor decide; a tela mostra o que ele devolveu.
const answerOf = (call: Call) => new URL(call.url, "http://x").searchParams.get("other_charges");
const effectText = (root: MiniDomNode) => text(root).replace(/\s+/g, " ");
const NOTICES = /limite de|falta tarifa|o ERP cobra a partir|volta a cobrar|nenhuma diária do ERP/i;

test("T-09 a conferência mostra quitado no antigo e nenhum aviso de limite", async () => {
  // [último dia da parada, texto]: pagamento em 15/06, antes ou depois do último dia cobrado.
  const quitted = [
    ["2026-06-15", "Quitado no sistema antigo em 15/06/2026. A diária parou nesse dia: não há nada a cobrar."],
    ["2026-06-18", "Quitado no sistema antigo em 15/06/2026, com diárias pagas até 18/06/2026. Não há nada a cobrar."],
  ] as const;
  const stopEffect = { firstErpDay: null, dailyCount: 0, total: "0.00", remainingCapDays: 0, blocked: null, paidStopBlockedBy: null, openAmount: "0.00" };
  const saved = record(CHECK_1, "confirmed", "2026-06-14", ME);
  const confirmedQueue = () => json(200, { ...QUEUE, data: [{ ...row(PID, "TST1A11", "confirmed"), legacyBilledThrough: "2026-06-14", checkedAt: "2026-06-20T13:00:00.000Z" }] });

  for (const [paidStopDay, sentence] of quitted) {
    // Janela: antes da resposta a prévia é a de sempre; com "nenhuma em aberto", o texto é o de quitado.
    resetNetwork();
    onReview = (call) => json(200, review(throughOf(call), null, {}, answerOf(call) === "none" ? { ...stopEffect, paidStopDay } : {}));
    let page = await mountPage();
    await openModal(page.container);
    await change(input(page.container, "situacao", "through"), "through", "Conferido até um dia");
    await change(input(page.container, "ultimo-dia"), "2026-06-14", "último dia");
    assert.doesNotMatch(effectText(dialog(page.container)), /Quitado no sistema antigo/, "sem resposta não promete nada");
    await change(input(page.container, "outras", "none"), "none", "Nenhuma em aberto");
    const shown = effectText(dialog(page.container));
    assert.ok(shown.includes(sentence), shown);
    assert.doesNotMatch(shown, NOTICES);
    await change(input(page.container, "outras", "posted"), "posted", "Há cobrança");
    assert.doesNotMatch(effectText(dialog(page.container)), /Quitado no sistema antigo/, "trocou a resposta, trocou o efeito");
    await page.unmount();

    // Aba: vale a parada do registro atual.
    resetNetwork();
    onQueue = confirmedQueue;
    onReview = (call) => json(200, review(throughOf(call), saved, { currentPaidStop: { paidStopDay, paidStopBlockedBy: null, openAmount: "0.00" } }, { remainingCapDays: 0 }));
    page = await mountPage();
    await openRow(page.container, "TST1A11");
    const tab = effectText(page.container);
    assert.ok(tab.includes(sentence), tab);
    assert.doesNotMatch(tab, NOTICES);
    await page.unmount();
  }

  // Cobrança em aberto no ERP: a diária continua, e nenhuma das duas telas diz que não há nada a cobrar.
  const owing = { paidStopDay: null, paidStopBlockedBy: "erp_charges_open", openAmount: "150.00" };
  resetNetwork();
  onQueue = confirmedQueue;
  onReview = (call) => json(200, review(throughOf(call), saved, { currentPaidStop: owing }, owing));
  let page = await mountPage();
  await openRow(page.container, "TST1A11");
  const checkOwing = (shown: string) => {
    assert.match(shown, /Há R\$\s?150,00 em aberto neste processo\. A diária continua até a quitação\./);
    assert.doesNotMatch(shown, /não há nada a cobrar|Quitado no sistema antigo|Nenhuma diária do ERP/i);
  };
  checkOwing(effectText(page.container));
  await press(button(page.container, "Corrigir conferência"), "Corrigir conferência");
  await fillConfirmed(page.container);
  checkOwing(effectText(dialog(page.container)));
  await page.unmount();

  // Taxa nova depois da parada: quitado no antigo, mas há o que pagar.
  resetNetwork();
  onQueue = confirmedQueue;
  onReview = (call) => json(200, review(throughOf(call), saved, { currentPaidStop: { paidStopDay: "2026-06-15", paidStopBlockedBy: null, openAmount: "80.00" } }));
  page = await mountPage();
  await openRow(page.container, "TST1A11");
  assert.match(effectText(page.container), /A diária parou\. Há R\$\s?80,00 em aberto neste processo\./);
  assert.doesNotMatch(effectText(page.container), /não há nada a cobrar/i);
  await page.unmount();

  // Data que não serve: as duas telas dizem por quê, no lugar de "não consta".
  for (const [paidOnIssue, sentence] of [
    ["invalid", "A data de pagamento do sistema antigo é inválida"],
    ["future", "A data de pagamento do sistema antigo está no futuro"],
  ] as const) {
    resetNetwork();
    onReview = (call) => json(200, review(throughOf(call), null, { legacy: { paidOn: null, paidOnIssue, items: null } }));
    page = await mountPage();
    await openRow(page.container, "TST1A11");
    assert.ok(effectText(page.container).includes(sentence), `aba: ${paidOnIssue}`);
    await press(button(page.container, "Registrar conferência"), "Registrar conferência");
    const shown = effectText(dialog(page.container));
    assert.ok(shown.includes(sentence), `janela: ${paidOnIssue}`);
    assert.doesNotMatch(shown, /não consta/i);
    await page.unmount();
  }
});

test("contrato: motivo desconhecido nao vaza, valor do leilao nao aparece e corpo sem registro atual e erro", () => {
  assert.doesNotMatch(legacyBillingErrorMessage("some_new_reason", 409), /some_new_reason/);
  const adapted = adaptReview(review(null, null, { legacy: { paidOn: "2026-06-15", items: null, paidAmount: "999.99", ve_valor_pago: "999.99" } }));
  assert.doesNotMatch(JSON.stringify(adapted), /999\.99/);
  const broken = review(null) as { data: Json };
  delete broken.data.current;
  assert.throws(() => adaptReview(broken), /Não foi possível falar com o sistema/);
});

// Dois espaços de propósito: o nome volta ao servidor exatamente como veio.
const SERVICES = [{ id: "svc-1", name: "Vistoria  de entrada" }, { id: "svc-2", name: "Guincho" }];
const ask = (services: readonly { id: string; name: string }[]) => () =>
  json(422, { error: { code: "RELEASE_LEGACY_CHECK_INVALID", reason: "legacy_mixed_charge_needs_confirmation", message: "x", description: "Reboque", catalog_services: services, typed_items: [] } });
type SentItem = { distinct_from_catalog?: boolean; confirmed_catalog_services?: unknown };
const sentItems = (index: number) => (posts()[index]!.body as { other_charges: { new_items: SentItem[] } }).other_charges.new_items;

async function confirmTypedItems(container: Parameters<typeof dialog>[0]) {
  await submit(container);
  const group = all(dialog(container), (el) => el.getAttribute("data-confirmar-digitados") !== null)[0];
  assert.ok(group);
  const checkbox = all(group, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
  await change(checkbox, "on", "Confirmei que são serviços diferentes");
}

/** Janela aberta com duas cobranças digitadas, já recusada com a pergunta. */
async function asked() {
  resetNetwork();
  onPost = ask(SERVICES);
  const page = await mountPage();
  await openModal(page.container);
  await fillConfirmed(page.container);
  await change(input(page.container, "outras", "posted"), "posted", "Sim, há cobranças em aberto");
  const lines = () => all(dialog(page.container), (el) => el.getAttribute("data-cobranca-nova") !== null);
  const fields = (index: number) => all(lines()[index]!, (el) => el.localName === "input");
  await press(button(page.container, "Lançar outra cobrança"), "Lançar outra cobrança");
  await change(fields(0)[1], "100,00", "valor 1");
  await change(fields(1)[0], "Taxa de vistoria", "descrição 2");
  await change(fields(1)[1], "50,00", "valor 2");
  await confirmTypedItems(page.container);
  await submit(page.container);
  const boxes = () => all(dialog(page.container), (el) => el.localName === "input" && propsOf(el).type === "checkbox");
  const mark = (index: number) => change(boxes()[index], "on", `outro serviço ${index}`);
  return { page, lines, fields, boxes, mark };
}

test("P-CONFERENCIA-DOIS-ITENS: pede comparação de duas cobranças mesmo sem catálogo", async () => {
  resetNetwork();
  const page = await mountPage();
  try {
    await openModal(page.container);
    await fillConfirmed(page.container);
    await change(input(page.container, "outras", "posted"), "posted", "Sim, há cobranças em aberto");
    await press(button(page.container, "Lançar outra cobrança"), "Lançar outra cobrança");
    const lines = all(dialog(page.container), (el) => el.getAttribute("data-cobranca-nova") !== null);
    const inputs = (index: number) => all(lines[index]!, (el) => el.localName === "input");
    await change(inputs(0)[0], "Guincho", "descrição 1");
    await change(inputs(0)[1], "100,00", "valor 1");
    await change(inputs(1)[0], "Reboque", "descrição 2");
    await change(inputs(1)[1], "50,00", "valor 2");

    await submit(page.container);
    const comparison = all(dialog(page.container), (el) => el.getAttribute("data-confirmar-digitados") !== null)[0];
    assert.ok(comparison, "a comparação aparece antes do primeiro envio");
    assert.match(text(comparison), /Guincho/);
    assert.match(text(comparison), /Reboque/);
    assert.equal(isDisabled(primary(page.container)), true);
    assert.equal(posts().length, 0);

    await press(button(page.container, "É o mesmo serviço: tirar Reboque"), "É o mesmo: tirar");
    onPost = () => json(201, CREATED);
    await submit(page.container);
    assert.equal(sentItems(0).length, 1);
    assert.equal("distinct_from_catalog" in sentItems(0)[0]!, false);
  } finally {
    await page.unmount();
  }
});

test("serviço parecido: uma pergunta com todas as cobranças, e o reenvio leva a lista mostrada", async () => {
  const { page, boxes, mark } = await asked();
  const questions = all(dialog(page.container), (el) => el.getAttribute("data-confirmar-servico") !== null);
  assert.equal(questions.length, 1);
  assert.equal(all(questions[0]!, (el) => el.getAttribute("data-item-a-confirmar") !== null).length, 2);
  assert.match(text(questions[0]!), /Vistoria {2}de entrada, Guincho/);
  assert.match(text(questions[0]!), /Compare as cobranças digitadas com o catálogo e entre si/);
  await mark(0);
  assert.equal(isDisabled(primary(page.container)), true, "falta responder a segunda");
  await mark(1);
  assert.equal(boxes().length, 2);
  onPost = () => json(201, CREATED);
  await submit(page.container);
  assert.equal("distinct_from_catalog" in sentItems(0)[0]!, false, "o primeiro envio não leva confirmação");
  assert.deepEqual(
    sentItems(1).map((item) => [item.distinct_from_catalog, item.confirmed_catalog_services]),
    [[true, SERVICES], [true, SERVICES]],
  );
  await page.unmount();
});

test("serviço parecido: a lista mudou, a pergunta reabre com a nova e nenhuma resposta fica marcada", async () => {
  const { page, boxes, mark } = await asked();
  await mark(0);
  await mark(1);
  const changed = [SERVICES[0]!, { id: "svc-2", name: "Guincho pesado" }];
  onPost = ask(changed);
  await submit(page.container);
  assert.match(text(dialog(page.container)), /Guincho pesado/);
  assert.deepEqual(boxes().map((box) => propsOf(box).checked), [false, false]);
  assert.equal(isDisabled(primary(page.container)), true);
  await mark(0);
  await mark(1);
  onPost = () => json(201, CREATED);
  await submit(page.container);
  assert.deepEqual(sentItems(2).map((item) => item.confirmed_catalog_services), [changed, changed]);
  await page.unmount();
});

test("serviço parecido: mudar a descrição desfaz a resposta daquele item, e 'é o mesmo' tira a cobrança", async () => {
  const { page, lines, fields, boxes, mark } = await asked();
  await mark(0);
  await mark(1);
  const review = button(page.container, "Revisar dados da conferência");
  assert.equal(propsOf(review!)["aria-expanded"], false);
  await press(review, "Revisar dados da conferência");
  assert.ok(button(page.container, "Ocultar dados da conferência"));
  await change(fields(1)[0], "Vistoria de saída", "descrição");
  assert.deepEqual(boxes().map((box) => propsOf(box).checked), [true, false]);
  await press(button(page.container, "É o mesmo serviço: tirar Vistoria de saída"), "É o mesmo: tirar");
  assert.equal(lines().length, 1);
  onPost = () => json(201, CREATED);
  await submit(page.container);
  assert.equal(sentItems(1).length, 1);
  await page.unmount();
});

test("J1-01: aba filtra, abre o lote e relê a fila e o total após a confirmação", async () => {
  resetNetwork();
  const hash = "a".repeat(64);
  let saved = false;
  let readsAfterSave = 0;
  onQueue = (call) => {
    const params = new URL(call.url, "http://x").searchParams;
    assert.equal(params.get("batch_preview"), "1");
    const exact = params.get("batch_only") === "1";
    if (saved) readsAfterSave += 1;
    return json(200, {
      data: exact ? (saved ? [] : [QUEUE.data[0]]) : QUEUE.data,
      meta: {
        ...QUEUE.meta, total: exact ? (saved ? 0 : 27) : QUEUE.meta.total,
        batchCount: saved ? 0 : 27,
        ...(exact ? { batchCandidates: saved ? [] : [{ processId: PID, evidenceHash: hash, verdict: "nothing_billed", billedThrough: null }] } : {}),
      },
    });
  };
  onBatch = (call) => {
    assert.equal(call.method, "POST");
    assert.deepEqual(call.body, { items: [{ process_id: PID, evidence_hash: hash }], acknowledged_count: 1 });
    saved = true;
    return json(200, { data: {
      acceptedCount: 1, refusedCount: 0,
      results: [{ processId: PID, accepted: true, verdict: "nothing_billed", status: "confirmed" }],
    } });
  };
  const page = await mountPage();
  try {
    const card = button(page.container, "Batem exatamente");
    assert.ok(card, "falta o cartão Batem exatamente na aba de conferência");
    assert.match(text(card), /27/);
    await press(card, "Batem exatamente");
    assert.equal(button(page.container, "Batem exatamente").getAttribute("aria-pressed"), "true");
    assert.match(text(page.container), /TST1A11/);
    assert.doesNotMatch(text(page.container), /TST2B22/);
    await press(button(page.container, "Conferir em lote"), "Conferir em lote");
    assert.ok(dialog(page.container), "a aba abriu a janela do lote");
    assert.match(text(dialog(page.container)), /TST1A11/);
    assert.ok(isDisabled(primary(page.container)));
    await change(input(page.container, "conferi-a-lista"), "", "Conferi a lista");
    assert.equal(text(primary(page.container)), "Confirmar 1 veículo");
    await submit(page.container);
    assert.match(text(dialog(page.container)), /1 veículo conferido/);
    assert.ok(readsAfterSave > 0);
    await press(button(page.container, "Concluir"), "Concluir");
    assert.match(text(button(page.container, "Batem exatamente")), /^0/);
    assert.match(text(page.container), /Nenhum veículo bate exatamente neste filtro/);
    assert.equal(button(page.container, "Conferir em lote"), undefined);
  } finally {
    await page.unmount();
  }
});

test("J1-01: erro na lista do lote permite tentar novamente e vazio tem mensagem própria", async () => {
  resetNetwork();
  let failed = true;
  onQueue = (call) => {
    const exact = new URL(call.url, "http://x").searchParams.get("batch_only") === "1";
    if (exact && failed) return refuse(502, "temporary");
    return json(200, exact
      ? { data: [], meta: { ...QUEUE.meta, total: 0, batchCount: 0, batchCandidates: [] } }
      : { ...QUEUE, meta: { ...QUEUE.meta, batchCount: 1 } });
  };
  const page = await mountPage();
  try {
    await press(button(page.container, "Batem exatamente"), "Batem exatamente");
    assert.match(text(page.container), /Não foi possível carregar os veículos para o lote/);
    assert.equal(button(page.container, "Conferir em lote"), undefined);
    failed = false;
    await press(button(page.container, "Tentar novamente"), "Tentar novamente");
    assert.match(text(page.container), /Nenhum veículo bate exatamente neste filtro/);
  } finally {
    await page.unmount();
  }
});
