import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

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

// Relógio de som: cada oscilador iniciado é um bipe contado.
let beeps = 0;
let audioCloses = 0;
class FakeAudioContext {
  currentTime = 0;
  destination = {};
  async resume() {}
  async close() { audioCloses += 1; }
  createOscillator() {
    return { frequency: { value: 0 }, connect: () => undefined, start: () => { beeps += 1; }, stop: () => undefined };
  }
  createGain() {
    return { gain: { value: 0 }, connect: () => undefined };
  }
}
(dom.win as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { IncomingRemovals } = await import("../src/modules/dispatch/components/IncomingRemovals");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { DispatchConsolePage } = await import("../src/modules/dispatch/pages/DispatchConsolePage");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const CALL = id(1);
const YARD = id(8);
const SERVICE = id(9);

function item(callId: string, extra: Record<string, unknown> = {}) {
  return {
    id: callId,
    plate: "ABC1D23",
    ownerName: "Pessoa Sintética",
    vehicleModel: "Sedan",
    vehicleColor: "Prata",
    status: "OPEN",
    pendingFields: [],
    hasNewInfo: false,
    joinedCount: 0,
    requestedAt: "2026-12-20T12:00:00.000Z",
    updatedAt: "2026-12-20T12:00:00.000Z",
    authorityName: "Órgão Sintético",
    yardId: YARD,
    yardName: "Pátio Norte",
    ...extra,
  };
}
const detail = { ...item(CALL), address: "Rua Sintética, 1", requester: {}, original: null, joined: [], joinedHiddenCount: 0, serviceCatalogId: SERVICE, latitude: null, longitude: null };

let queue = [item(CALL)];
let receiveStatus = 200;
let listStatus = 200;
let alarmPreference = false;
let holdList = false;
const calls: Array<{ method: string; url: string; body: unknown; signal?: AbortSignal | null }> = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "x" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method, url, body, signal: init?.signal });
  if (url.includes("/authority-removals/preferences")) {
    if (method === "PUT") alarmPreference = (body as { alarmSound: boolean }).alarmSound;
    return json(200, { data: { alarmSound: alarmPreference } });
  }
  if (url.includes("/options")) return json(200, { data: { yards: [{ id: YARD, name: "Pátio Norte" }], services: [{ id: SERVICE, name: "Remoção leve" }] } });
  if (url.includes("/receive")) {
    if (receiveStatus === 409) {
      queue = queue.filter((row) => row.id !== CALL);
      return fail(409, "call_already_received");
    }
    if (receiveStatus !== 200) return fail(receiveStatus, "x");
    queue = queue.filter((row) => row.id !== CALL);
    return json(200, { data: { ...detail, status: "RECEIVED", workOrderId: "os-1" } });
  }
  if (url.includes("/authority-removals?")) {
    if (holdList) return new Promise<Response>(() => undefined);
    if (listStatus !== 200) return fail(listStatus, "x");
    return json(200, { data: queue, pagination: { total: queue.length, limit: 200, offset: 0 } });
  }
  if (url.includes(`/authority-removals/${CALL}`)) return json(200, { data: detail });
  return fail(404, "sem_rota");
}) as typeof fetch;

async function mount(permissions: string[], component: () => unknown = IncomingRemovals) {
  dom.storage.clear();
  dom.intervals.length = 0;
  calls.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-console", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/dispatch/console"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(component as never)))) as never) as never);
  });
  await settle();
  let mounted = true;
  return {
    container,
    unmount: async () => {
      if (!mounted) return;
      mounted = false;
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const button = (root: MiniDomElement, name: RegExp) => elements(root, (el) => el.localName === "button" && name.test(el.getAttribute("aria-label") ?? text(el).trim()))[0];
const rows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null);
const fire = async (el: MiniDomElement, handler: "onClick" | "onKeyDown", key?: string) => {
  assert.ok(el, `elemento ausente (${handler})`);
  await act(async () => {
    (propsOf(el)[handler] as (event: unknown) => void)({ key, stopPropagation: () => undefined, preventDefault: () => undefined });
  });
  await settle();
};
const listCalls = () => calls.filter((call) => call.url.includes("/authority-removals?"));

const READ = "authority_removals:read";
const RECEIVE = "authority_removals:receive";

test("B-J5 CA-01: fila e Receber usam as duas chaves exatas", async () => {
  // Sem leitura (mesmo com receber e despacho): o console não pede a fila nem mostra o bloco.
  const none = await mount([RECEIVE, "field_dispatch:create", "field_dispatch:read"], DispatchConsolePage);
  assert.equal(calls.filter((call) => call.url.includes("authority-removals")).length, 0);
  assert.doesNotMatch(text(none.container), /Chamados das autoridades/);
  await none.unmount();

  const readOnly = await mount([READ, "field_dispatch:create"], DispatchConsolePage);
  assert.match(text(readOnly.container), /Chamados das autoridades/);
  assert.ok(listCalls().every((call) => /status=OPEN/.test(call.url)));
  await fire(rows(readOnly.container)[0]!, "onClick");
  assert.equal(button(readOnly.container, /Aceitar pedido/), undefined);
  await readOnly.unmount();

  const both = await mount([READ, RECEIVE]);
  await fire(rows(both.container)[0]!, "onClick");
  assert.ok(button(both.container, /Aceitar pedido/));
  await both.unmount();
});

test("B-J5 CA-02: linha única abre detalhe, um por vez, e os blocos filtram", async () => {
  queue = [item(CALL), item(id(2), { plate: "XYZ9K88", hasNewInfo: true, pendingFields: ["plate"] })];
  const { container, unmount } = await mount([READ, RECEIVE]);
  assert.equal(rows(container).length, 2);
  for (const row of rows(container)) {
    assert.match(row.getAttribute("class") ?? String(propsOf(row).className), /pat-ab-row/);
    assert.equal(elements(row, (el) => el.localName === "button").length, 0, "sem botão na linha");
  }
  await fire(rows(container)[0]!, "onKeyDown", "Enter");
  assert.ok(button(container, /Aceitar pedido/));
  await fire(rows(container)[1]!, "onKeyDown", " ");
  assert.equal(rows(container).filter((row) => propsOf(row)["aria-expanded"] === true).length, 1);
  await fire(button(container, /^Incompletos$/), "onClick");
  assert.equal(rows(container).length, 1);
  await fire(button(container, /^Limpar o filtro$/), "onClick");
  assert.equal(rows(container).length, 2);
  await unmount();
  queue = [item(CALL)];
});

test("B-J5 CA-03: erro de receive preserva chamado e sucesso relê", async () => {
  for (const status of [403, 404, 500]) {
    queue = [item(CALL)];
    receiveStatus = status;
    const { container, unmount } = await mount([READ, RECEIVE]);
    await fire(rows(container)[0]!, "onClick");
    const before = listCalls().length;
    await fire(button(container, /Aceitar pedido/), "onClick");
    assert.equal(rows(container).length, 1, `${status}: o chamado fica`);
    assert.ok(button(container, /Aceitar pedido/), `${status}: o detalhe fica`);
    assert.match(text(container), /Não foi possível aceitar/);
    assert.equal(listCalls().length, before, `${status}: sem releitura`);
    await unmount();
  }
  for (const [status, message] of [[200, /Pedido aceito/], [409, /já foi aceito por outra pessoa/]] as const) {
    queue = [item(CALL)];
    receiveStatus = status;
    const { container, unmount } = await mount([READ, RECEIVE]);
    await fire(rows(container)[0]!, "onClick");
    const before = listCalls().length;
    await fire(button(container, /Aceitar pedido/), "onClick");
    assert.ok(listCalls().length > before, `${status}: relê`);
    assert.equal(rows(container).length, 0, `${status}: saiu da fila pela releitura`);
    assert.match(text(container), message);
    await unmount();
  }
  receiveStatus = 200;
  queue = [item(CALL)];
});

// Uma batida do relógio de 10 s.
const tick = async () => {
  await act(async () => {
    for (const interval of [...dom.intervals]) if (interval.ms === 10_000) interval.fn?.();
  });
  await settle();
};

test("B-J5 CA-04: alarme toca uma vez só após opt-in e ID novo", async () => {
  queue = [item(CALL)];
  alarmPreference = false;
  beeps = 0;
  const first = await mount([READ]);
  await tick();
  assert.equal(beeps, 0, "a primeira leitura é silenciosa");
  queue = [item(id(2)), item(CALL)];
  await tick();
  assert.equal(beeps, 0, "desligado não toca");

  await fire(button(first.container, /Ligar o som/), "onClick");
  assert.deepEqual(calls.find((call) => call.method === "PUT")?.body, { alarmSound: true });
  await tick();
  assert.equal(beeps, 0, "o que já era conhecido não toca");
  queue = [item(id(3)), item(id(2)), item(CALL)];
  await tick();
  assert.equal(beeps, 1);
  queue = [item(CALL), item(id(3)), item(id(2))];
  await tick();
  listStatus = 500;
  await tick();
  assert.match(text(first.container), /desatualizad/i);
  assert.equal(rows(first.container).length, 3, "a falha de fundo mantém o que está na tela");
  listStatus = 200;
  await tick();
  assert.equal(beeps, 1, "reordenar, falhar e reler não toca de novo");

  await fire(button(first.container, /Som ligado/), "onClick");
  queue = [item(id(4)), ...queue];
  await tick();
  assert.equal(beeps, 1, "desligado de novo não toca");
  await first.unmount();

  // Preferência ligada no servidor: sem gesto neste navegador, nada toca.
  alarmPreference = true;
  queue = [item(CALL)];
  const second = await mount([READ]);
  queue = [item(id(5)), item(CALL)];
  await tick();
  assert.equal(beeps, 1);
  await fire(button(second.container, /Ativar o som neste navegador/), "onClick");
  queue = [item(id(6)), ...queue];
  await tick();
  assert.equal(beeps, 2);
  await second.unmount();
  queue = [item(CALL)];
  alarmPreference = false;
});

test("B-J5 CA-05: polling não sobrepõe e aborta no unmount", async () => {
  holdList = true;
  const { unmount } = await mount([READ]);
  const open = listCalls().length;
  assert.equal(open, 1);
  await tick();
  await tick();
  assert.equal(listCalls().length, open, "com uma leitura em voo, a batida não pede outra");
  const pending = listCalls()[0]!;
  assert.equal(pending.signal?.aborted, false);
  await unmount();
  assert.equal(pending.signal?.aborted, true, "sair (ou trocar de organização) cancela a leitura");
  holdList = false;
});

test("T-02C-06 pico: no maximo tres bipes no ciclo, replay silencioso e limpeza ao sair", async () => {
  queue = [item(CALL)];
  alarmPreference = false;
  beeps = 0;
  const closesBefore = audioCloses;
  const windowWithMotion = dom.win as typeof dom.win & { matchMedia?: (query: string) => { matches: boolean } };
  windowWithMotion.matchMedia = (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" });
  const tela = await mount([READ]);
  try {
    await fire(button(tela.container, /Ligar o som/), "onClick");
    queue = [item(id(2)), item(id(3)), item(id(4)), item(id(5)), item(CALL)];
    await tick();
    assert.equal(beeps, 3, "quatro chamados no mesmo ciclo");
    await tick();
    assert.equal(beeps, 3, "reler a mesma fila nao toca o quarto chamado");
    queue = [item(id(6)), ...queue];
    await tick();
    assert.equal(beeps, 4, "o proximo ciclo pode tocar um chamado novo");
    assert.equal(elements(tela.container, (el) =>
      /pulse|animate/.test(el.getAttribute("class") ?? "") || Boolean(el.style.animation),
    ).length, 0, "o alarme sonoro nao introduz animacao com movimento reduzido");
  } finally {
    await tela.unmount();
    queue = [item(CALL)];
    alarmPreference = false;
    delete windowWithMotion.matchMedia;
  }
  assert.equal(audioCloses, closesBefore + 1);
  assert.equal(dom.intervals.filter((interval) => interval.ms === 10_000 && interval.fn).length, 0);
});

test("06c: intervalo máximo de 10s, preferência pessoal recarregada entre sessões e erro de leitura não dispara bipe", async () => {
  const { INCOMING_REFRESH_MS } = await import("../src/modules/dispatch/useIncomingRemovals");
  assert.ok(INCOMING_REFRESH_MS > 0 && INCOMING_REFRESH_MS <= 10_000, `intervalo ${INCOMING_REFRESH_MS}ms deve ser <= 10_000ms`);

  queue = [item(CALL)];
  alarmPreference = false;
  beeps = 0;
  dom.intervals.length = 0;
  const first = await mount([READ]);
  const activeIntervals = dom.intervals.filter((interval) => interval.fn && interval.ms > 0);
  assert.ok(activeIntervals.some((interval) => interval.ms <= 10_000), "polling ativo <= 10s registrado");
  await fire(button(first.container, /Ligar o som/), "onClick");
  assert.equal(alarmPreference, true);
  await first.unmount();

  // Nova sessão recarrega preferência pessoal ligada do servidor sem autoplay até gesto no navegador.
  const second = await mount([READ]);
  try {
    queue = [item(id(7)), item(CALL)];
    await tick();
    assert.equal(beeps, 0, "preferência salva não toca sem gesto nesta aba");
    await fire(button(second.container, /Ativar o som neste navegador/), "onClick");
    listStatus = 500;
    queue = [item(id(8)), item(id(7)), item(CALL)];
    await tick();
    assert.equal(beeps, 0, "erro 500 no polling não dispara alarme falso");
    listStatus = 200;
    await tick();
    assert.equal(beeps, 1, "novo chamado após reativar e recuperar leitura dispara 1 bipe");
  } finally {
    await second.unmount();
    queue = [item(CALL)];
    alarmPreference = false;
    listStatus = 200;
  }
});
