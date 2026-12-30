import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom } from "./helpers/mini-dom";
import { fixtureMenuResponse } from "./helpers/fixture-menu";
import {
  AUCTION_EVENTS,
  AUCTION_FUNNEL,
  AUCTION_FUNNEL_PROCESSES,
  AUCTION_SUMMARY,
} from "./helpers/leiloes-aparencias.fixture";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ManualNotesPanel } = await import("../src/modules/finance/fiscal-documents/components/ManualNotesPanel");
const { DEFAULT_AUTO_REFRESH_MS, useAutoRefresh } = await import("../src/hooks/useAutoRefresh");
const { useAuctionEvents } = await import("../src/modules/patios/auction/useAuctionEvents");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const activeIntervals = () => dom.intervals.filter(({ fn }) => fn !== null);

async function tick() {
  const timers = activeIntervals();
  assert.equal(timers.length, 1);
  await act(async () => timers[0].fn?.());
}

type ProbeProps = {
  refresh: Parameters<typeof useAutoRefresh>[0];
  options?: Parameters<typeof useAutoRefresh>[1];
};

function Probe({ refresh, options }: ProbeProps) {
  useAutoRefresh(refresh, options);
  return null;
}

test("T-RF-1 · aguarda resolução e rejeição mesmo após reinstalar o intervalo", async () => {
  const root = createRoot(document.createElement("div"));
  const first = deferred<void>();
  const second = deferred<void>();
  const third = deferred<void>();
  const calls: Array<[string, boolean | undefined]> = [];
  const refresh = (background?: boolean) => {
    calls.push(["inicial", background]);
    return first.promise;
  };
  const latest = (background?: boolean) => {
    calls.push(["atual", background]);
    return calls.length === 2 ? second.promise : third.promise;
  };

  try {
    await act(async () => root.render(h(Probe, { refresh, options: { intervalMs: 250 } })));
    const [original] = activeIntervals();
    assert.equal(original.ms, 250);

    await tick();
    await tick();
    assert.deepEqual(calls, [["inicial", true]], "dois ticks com a primeira Promise aberta");

    await act(async () => root.render(h(Probe, { refresh: latest, options: { intervalMs: 250, enabled: false } })));
    assert.equal(original.fn, null);
    assert.equal(activeIntervals().length, 0);

    await act(async () => root.render(h(Probe, { refresh: latest, options: { intervalMs: 500 } })));
    const [reinstalled] = activeIntervals();
    assert.equal(reinstalled.ms, 500);
    await tick();
    assert.deepEqual(calls, [["inicial", true]], "reabilitar preserva a primeira Promise");

    await act(async () => first.resolve(undefined));
    await tick();
    await tick();
    assert.deepEqual(calls, [["inicial", true], ["atual", true]], "a segunda Promise também bloqueia");

    await act(async () => second.reject(new Error("falha sintética")));
    await tick();
    assert.deepEqual(calls, [["inicial", true], ["atual", true], ["atual", true]]);
  } finally {
    await act(async () => root.unmount());
    assert.equal(activeIntervals().length, 0);
    third.resolve(undefined);
  }
});

test("T-RF-1 · mantém cadência síncrona, visibilidade e callback mais recente", async () => {
  const root = createRoot(document.createElement("div"));
  const calls: Array<boolean | undefined | string> = [];
  const initial = () => {
    calls.push("callback substituído");
  };
  // Um callback declarado void também pode devolver um valor síncrono em execução.
  const latest: (background?: boolean) => void = (background) => calls.push(background);

  try {
    await act(async () => root.render(h(Probe, { refresh: initial })));
    const [original] = activeIntervals();
    assert.equal(original.ms, DEFAULT_AUTO_REFRESH_MS);
    await act(async () => root.render(h(Probe, { refresh: latest })));
    assert.deepEqual(activeIntervals(), [original]);

    dom.doc.hidden = true;
    await tick();
    assert.deepEqual(calls, []);
    await act(async () => root.render(h(Probe, { refresh: latest, options: { pauseWhenHidden: false } })));
    await tick();

    dom.doc.hidden = false;
    const [timer] = activeIntervals();
    await act(async () => {
      timer.fn?.();
      timer.fn?.();
    });
    assert.deepEqual(calls, [true, true, true]);
  } finally {
    dom.doc.hidden = false;
    await act(async () => root.unmount());
    assert.equal(activeIntervals().length, 0);
  }
});

test("T-RF-POLL · painel de notas manuais aguarda a recarga disparada pelo timer", async (t) => {
  const permissions = ["fiscal_documents:read"];
  setStoredAuthSession({
    ...mockSession,
    tenant: { ...mockSession.tenant, id: "org-teste" },
    user: { ...mockSession.user, roles: ["Financeiro"], permissions },
  });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste",
    tenantName: "Organização de Teste",
    tenantStatus: "active",
    branchId: "matriz",
    branchName: "Matriz",
    role: "Financeiro",
    permissions,
    enabledModules: ["dashboard", "finance", "patios"],
    scope: "tenant",
  }));

  const response = () => Response.json({ data: [] });
  const pending = deferred<void>();
  let reads = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    assert.match(String(input), /\/impound-processes\/proc-1\/manual-fiscal-documents$/);
    reads += 1;
    if (reads > 1) await pending.promise;
    return response();
  });
  const root = createRoot(document.createElement("div"));
  try {
    const panel = h(ManualNotesPanel, { processId: "proc-1" });
    await act(async () => root.render(h(MemoryRouter, null, withProviders(panel))));
    assert.equal(reads, 1, "carga inicial");
    await tick();
    assert.equal(reads, 2, "primeiro tick");
    await tick();
    assert.equal(reads, 2, "o segundo tick deve aguardar a recarga pendente");
    await act(async () => pending.resolve(undefined));
    await tick();
    assert.equal(reads, 3, "o polling retoma após a recarga");
  } finally {
    await act(async () => pending.resolve(undefined));
    await act(async () => root.unmount());
    fetch.mock.restore();
  }
});

function prepareAuctionSession() {
  const permissions = ["impound:read"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  const context = {
    tenantId: "org-teste",
    tenantName: "Organização de Teste",
    tenantStatus: "active",
    branchId: "matriz",
    branchName: "Matriz",
    role: "Gestor Operacional",
    permissions,
    enabledModules: ["patios"],
    scope: "tenant" as const,
  };
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(context));
  return context;
}

function withProviders(probe: ReturnType<typeof h>) {
  return h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, probe)));
}

const routes = {
  "/auction-events/summary": AUCTION_SUMMARY,
  "/auction-events": { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length },
  "/impound-processes/auction-funnel": AUCTION_FUNNEL,
  "/impound-processes": AUCTION_FUNNEL_PROCESSES,
};

function routeOf(input: RequestInfo | URL): keyof typeof routes {
  const route = String(input).replace(/^.*\/api\/v1/, "").split("?")[0];
  assert.ok(Object.hasOwn(routes, route), `consulta inesperada: ${route}`);
  return route as keyof typeof routes;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

test("T-RF-2 · useAuctionEvents aguarda a recarga real antes de repetir as quatro consultas", async (t) => {
  prepareAuctionSession();

  const response = deferred<Response>();
  const requests: string[] = [];
  const eventList = "/auction-events";
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const route = routeOf(input);
    requests.push(route);
    if (route === eventList && requests.filter((path) => path === eventList).length === 2) {
      return response.promise;
    }
    return json(routes[route]);
  });

  let eventsTotal: number | undefined;
  function AuctionProbe() {
    const { context, eventsTotal: total, refresh } = useAuctionEvents({}, {});
    // A montagem de LeiloesPage já agenda esse refresh.
    useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });
    eventsTotal = total;
    return null;
  }

  const root = createRoot(document.createElement("div"));
  const batch = Object.keys(routes);
  try {
    await act(async () => root.render(withProviders(h(AuctionProbe))));
    assert.deepEqual(requests, batch, "carga inicial concluída");
    assert.equal(eventsTotal, AUCTION_EVENTS.length);

    const pageTimer = activeIntervals().at(-1);
    assert.ok(pageTimer?.fn);
    const tickPage = () => act(async () => pageTimer.fn?.());
    await tickPage();
    await tickPage();
    assert.equal(requests.length, 8, "carga inicial e apenas uma recarga pendente");
    assert.deepEqual(requests.slice(4), batch);

    await act(async () => response.resolve(json({ items: AUCTION_EVENTS, total: 21 })));
    assert.equal(eventsTotal, 21);
    await tickPage();
    assert.deepEqual(requests.slice(8), batch, "a consulta volta no tick após a resposta");
    assert.equal(activeIntervals().length, 1, "a tela possui só um timer para esta leitura");
  } finally {
    await act(async () => root.unmount());
    assert.equal(activeIntervals().length, 0);
  }
});

test("T-RF-ABORT · as quatro leituras compartilham o sinal e são canceladas por recarga, filtro, contexto e desmontagem", async (t) => {
  const context = prepareAuctionSession();
  const requests: (AbortSignal | null | undefined)[] = [];
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    routeOf(input);
    const signal = init?.signal;
    requests.push(signal);
    return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });

  let state!: ReturnType<typeof useAuctionEvents>;
  let changeContext!: ReturnType<typeof useTenantContext>["setActiveContext"];
  function AuctionProbe({ search }: { search: string }) {
    changeContext = useTenantContext().setActiveContext;
    state = useAuctionEvents({ search }, {});
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (search: string) => act(async () => root.render(withProviders(h(AuctionProbe, { search }))));
  function batch(index: number) {
    const signals = requests.slice(index * 4, index * 4 + 4);
    assert.equal(signals.length, 4);
    const signal = signals[0];
    assert.ok(signal instanceof AbortSignal, "o serviço repassa o sinal ao fetch");
    assert.ok(signals.every((candidate) => candidate === signal));
    return signal;
  }

  try {
    await render("inicial");
    await act(async () => { void state.refresh(); });
    assert.equal(batch(0).aborted, true);
    assert.equal(batch(1).aborted, false);
    assert.equal(state.loading, true);
    assert.equal(state.status, "ready");
    assert.equal(state.stale, false);

    await render("novo filtro");
    assert.equal(batch(1).aborted, true);
    assert.equal(batch(2).aborted, false);
    await act(async () => changeContext({ ...context, branchId: "filial" }));
    assert.equal(batch(2).aborted, true);
    assert.equal(batch(3).aborted, false);
  } finally {
    await act(async () => root.unmount());
  }
  assert.equal(batch(3).aborted, true);
  assert.equal(requests.length, 16);
});

test("T-RF-ORDEM · corpo antigo atrasado não publica dados, erro, aviso nem desliga a carga atual", async (t) => {
  prepareAuctionSession();
  const bodies: ReturnType<typeof deferred<unknown>>[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const route = routeOf(input);
    const response = json(routes[route]);
    // O fetch já devolveu os cabeçalhos. A leitura do corpo ignora o aborto para exercitar
    // a guarda de publicação do hook, independentemente das guardas do cliente compartilhado.
    if (route === "/auction-events") response.json = () => {
      const body = deferred<unknown>();
      bodies.push(body);
      return body.promise;
    };
    return response;
  });

  let state!: ReturnType<typeof useAuctionEvents>;
  function AuctionProbe() {
    state = useAuctionEvents({}, {});
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(withProviders(h(AuctionProbe))));
    await act(async () => { void state.refresh(); });
    assert.equal(bodies.length, 2);
    await act(async () => bodies[1].resolve({ items: [], total: 22 }));
    assert.equal(state.eventsTotal, 22);
    const lastUpdatedAt = state.lastUpdatedAt;
    await act(async () => bodies[0].resolve({ items: [], total: 11 }));
    assert.equal(state.eventsTotal, 22, "a resposta superada chegou por último");
    assert.equal(state.lastUpdatedAt, lastUpdatedAt);

    // Uma falha antiga de leitura explícita e outra de polling ocorrem enquanto a nova carrega.
    await act(async () => { void state.refresh(); });
    await act(async () => { void state.refresh(true); });
    await act(async () => { void state.refresh(); });
    assert.equal(bodies.length, 5);
    await act(async () => {
      bodies[2].reject(new Error("falha antiga explícita"));
      bodies[3].reject(new Error("falha antiga periódica"));
    });
    assert.equal(state.loading, true);
    assert.equal(state.status, "ready");
    assert.equal(state.stale, false);
    await act(async () => bodies[4].resolve({ items: [], total: 33 }));
    assert.equal(state.eventsTotal, 33);
    assert.equal(state.loading, false);
  } finally {
    await act(async () => root.unmount());
  }
});
