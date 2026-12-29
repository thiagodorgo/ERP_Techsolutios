import assert from "node:assert/strict";
import test, { after } from "node:test";

import { toChequeListDto } from "../../src/modules/cheques/cheque.dto";
import type { Cheque as ServerCheque } from "../../src/modules/cheques/cheque.types";
import type { ChequeListFilter } from "../src/modules/finance/cheques/useCheques";
import { elements, installMiniDom, text, type MiniDomNode } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO (F2) — T-10 · CA-09: em cheques, resposta atrasada de um filtro NÃO substitui a do
// filtro atual. Os três carregamentos do módulo (`useCheques`, `useChequeCounts` e `useChequeAccountCounts`, o terceiro
// hook) são exercitados com os hooks REAIS, o serviço real (`listCheques` → `fetch`) e os provedores reais; a rede é o
// único dublê, com promessas controladas: o lado B resolve ANTES do lado A, e a resposta obsoleta de A não pode alterar
// lista, contagens, erro, data, aviso de desatualização nem carregamento. A segunda subprova cobre a FALHA antiga que
// chega depois de B (sem a guarda, o erro de A apagaria o estado bom de B). Vermelho-controle do plano: "lista do filtro
// anterior na tela". Quem prende a guarda da lista é a mutação M-12 (`if (!listGate.isLatest(ticket)) return;`).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { useChequeAccountCounts, useChequeCounts, useCheques } = await import("../src/modules/finance/cheques/useCheques");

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
const PERMISSIONS = ["cheques:read", "financial_accounts:read"];

// Os dois filtros da corrida: A (recebidos da conta acc-a) e B (emitidos da conta acc-b). Cada lado alimenta os três
// hooks: a lista (direção + conta), as contagens por situação (mesmo recorte) e o terceiro hook (pendentes da conta).
const FILTER_A: ChequeListFilter = { status: null, direction: "received", accountId: "acc-a", link: null };
const FILTER_B: ChequeListFilter = { status: null, direction: "issued", accountId: "acc-b", link: null };
const IDS_A = ["acc-a"];
const IDS_B = ["acc-b"];

const at = new Date("2026-11-01T12:00:00.000Z");
function serverCheque(over: Partial<ServerCheque>): ServerCheque {
  return { id: "chq-x", tenantId: TENANT_ID, accountId: "acc-a", direction: "received", chequeNumber: "000100", bank: "Banco do Brasil", amount: 100, currency: "BRL", status: "registered", createdAt: at, updatedAt: at, ...over };
}
const ROWS_A = [serverCheque({ id: "chq-a1", chequeNumber: "000111" }), serverCheque({ id: "chq-a2", chequeNumber: "000222" })];
const ROWS_B = [serverCheque({ id: "chq-b1", chequeNumber: "000333", direction: "issued", accountId: "acc-b" })];

type Call = { readonly method: string; readonly url: string };
type Held = { readonly url: string; readonly resolve: (response: Response) => void };
const calls: Call[] = [];
let held: { A: Held[]; B: Held[] } = { A: [], B: [] };
/** G1 (voto j1 c1): a recarga capturada sob o filtro A — a forma do `afterWrite` que `ChequesPage.tsx:101` captura no clique. */
let reloadCapturadoEmA: (() => Promise<void>) | null = null;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function sideOf(url: string): "A" | "B" | null {
  if (url.includes("direction=received") || url.includes("account_id=acc-a")) return "A";
  if (url.includes("direction=issued") || url.includes("account_id=acc-b")) return "B";
  return null;
}

/** A resposta boa de cada pedido do lado: lista (limit=20), contagens (limit=1 com direção) e terceiro hook (limit=1 por conta). */
function okResponse(url: URL, side: "A" | "B"): Response {
  const status = url.searchParams.get("status");
  const direction = url.searchParams.get("direction");
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  if (limit >= 20) {
    const rows = status === "deposited" ? [] : side === "A" ? ROWS_A : ROWS_B;
    return json(200, toChequeListDto({ items: rows, total: rows.length, limit, offset }));
  }
  if (direction) return json(200, toChequeListDto({ items: [], total: side === "A" ? 9 : 7, limit, offset }));
  const total = side === "A" ? (status === "registered" ? 8 : 6) : status === "registered" ? 3 : 4;
  return json(200, toChequeListDto({ items: [], total, limit, offset }));
}

function installFetch() {
  calls.length = 0;
  held = { A: [], B: [] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push({ method: "GET", url });
    const side = sideOf(url);
    if (!side) return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
    return new Promise<Response>((resolve) => held[side].push({ url, resolve }));
  }) as typeof fetch;
}

async function resolveSide(side: "A" | "B", fail = false) {
  const queue = held[side];
  held[side] = [];
  assert.ok(queue.length > 0, `o lado ${side} tem pedidos em voo`);
  await act(async () => {
    for (const item of queue) item.resolve(fail ? json(500, { error: { code: "X", reason: "x", message: "x" } }) : okResponse(new URL(`http://x${item.url}`), side));
  });
  await settle();
}

function seed() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...PERMISSIONS] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions: PERMISSIONS, enabledModules: ["dashboard", "finance"], scope: "tenant" }),
  );
}

/** Os três hooks reais do módulo, lado a lado, com o estado serializado para a asserção. */
function Probe({ calendar = false }: { calendar?: boolean }) {
  const [scope, setScope] = React.useState<"A" | "B">("A");
  const filter = scope === "A" ? FILTER_A : FILTER_B;
  const cheques = useCheques(
    calendar ? { ...filter, direction: null, status: "pending" } : filter,
    { offset: 0, limit: calendar ? 100 : 20 },
    { enabled: !calendar || scope === "B" },
  );
  const counts = useChequeCounts(filter.direction, filter.accountId, { enabled: true });
  const third = useChequeAccountCounts(scope === "A" ? IDS_A : IDS_B, { enabled: true });
  return h(
    "div",
    null,
    // "Iniciar a gravação de A": captura os `refresh` deste render (filtro A) — o que o clique em "Confirmar" faz com o
    // `afterWrite` na tela real (`ChequesPage.tsx:101–107` → `refreshAll(true)` → `refreshList(true)`, `refreshCounts()`,
    // `refreshAccountCounts()`, linhas 64–74). A conclusão da gravação chama o trio capturado.
    h("button", {
      onClick: () => {
        reloadCapturadoEmA = async () => {
          await Promise.all([cheques.refresh(true), counts.refresh(), third.refresh()]);
        };
      },
    }, "GravarA"),
    h("button", { onClick: () => setScope("B") }, "IrB"),
    h("output", { "data-probe": "estado" }, JSON.stringify({ items: cheques.list.items.map((cheque) => cheque.id), total: cheques.list.total, loading: cheques.list.loading, failed: cheques.list.failed, stale: cheques.list.stale, lastUpdatedAt: cheques.list.lastUpdatedAt, counts: counts.counts, countsLoading: counts.loading, countsStale: counts.stale, third: third.counts })),
  );
}

async function mountProbe(calendar = false) {
  seed();
  installFetch();
  reloadCapturadoEmA = null;
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(AuthProvider, null, h(TenantProvider, null, h(Probe, { calendar }))));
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

function probeState(container: MiniDomNode) {
  const el = elements(container, (item) => item.hasAttribute("data-probe"))[0];
  assert.ok(el, "a sonda desenhou o estado");
  return JSON.parse(text(el)) as {
    items: string[];
    total: number | null;
    loading: boolean;
    failed: boolean;
    stale: boolean;
    lastUpdatedAt: string | null;
    counts: Record<string, number | null>;
    countsLoading: boolean;
    countsStale: boolean;
    third: Record<string, { registered: number | null; deposited: number | null }>;
  };
}

async function pressIrB(container: MiniDomNode) {
  const button = elements(container, (item) => item.localName === "button" && text(item).trim() === "IrB")[0];
  assert.ok(button, "o botão de trocar o filtro existe");
  await act(async () => {
    button.click();
  });
  await settle();
}

/** O estado de B inteiro, para conferir que nada mudou depois da resposta obsoleta de A. */
function assertSideB(state: ReturnType<typeof probeState>, lastUpdatedAtB: string | null, why: string) {
  assert.deepEqual(state.items, ["chq-b1"], `a lista é a do filtro atual (${why})`);
  assert.equal(state.total, 1, `o total é o do filtro atual (${why})`);
  assert.equal(state.loading, false, `carregamento desligado (${why})`);
  assert.equal(state.failed, false, `sem erro do filtro anterior (${why})`);
  assert.equal(state.stale, false, `sem aviso de desatualização do filtro anterior (${why})`);
  assert.equal(state.lastUpdatedAt, lastUpdatedAtB, `a data da leitura continua a de B (${why})`);
  assert.deepEqual(state.counts, { registered: 7, deposited: 7, cleared: 7, bounced: 7, cancelled: 7 }, `as contagens são as do filtro atual (${why})`);
  assert.equal(state.countsLoading, false, `contagens não voltam a carregar (${why})`);
  assert.equal(state.countsStale, false, `contagens sem aviso de desatualização (${why})`);
  assert.deepEqual(state.third, { "acc-b": { registered: 3, deposited: 4 } }, `o terceiro hook mostra a conta do filtro atual (${why})`);
}

test("T-10 resposta atrasada de um filtro não substitui a do filtro atual (CA-09)", async (t) => {
  await t.test("B resolve antes de A: a resposta obsoleta de A não altera lista, contagens, erro, data, aviso nem carregamento", async () => {
    const { container, unmount } = await mountProbe();
    try {
      assert.equal(held.A.length, 8, "1 lista + 5 contagens + 2 contas do lado A em voo");
      await pressIrB(container);
      assert.equal(held.B.length, 8, "1 lista + 5 contagens + 2 contas do lado B em voo");
      await resolveSide("B");
      const stateB = probeState(container);
      assertSideB(stateB, stateB.lastUpdatedAt, "logo depois de B");
      assert.ok(stateB.lastUpdatedAt, "B gravou a data da leitura");
      await resolveSide("A");
      assertSideB(probeState(container), stateB.lastUpdatedAt, "depois da resposta atrasada de A");
      assert.ok(calls.every((call) => call.method === "GET" && call.url.startsWith("/cheques?")), "só leituras de /cheques");
    } finally {
      await unmount();
    }
  });

  await t.test("falha antiga depois de B: o erro de A não apaga o estado bom de B", async () => {
    const { container, unmount } = await mountProbe();
    try {
      await pressIrB(container);
      await resolveSide("B");
      const stateB = probeState(container);
      assertSideB(stateB, stateB.lastUpdatedAt, "logo depois de B");
      await resolveSide("A", true);
      assertSideB(probeState(container), stateB.lastUpdatedAt, "depois da falha atrasada de A");
    } finally {
      await unmount();
    }
  });
});

/** "Abrir A e iniciar a gravação": o clique que captura a recarga sob o filtro A (o `afterWrite` de `ChequesPage.tsx:101`). */
async function pressGravarA(container: MiniDomNode) {
  const button = elements(container, (item) => item.localName === "button" && text(item).trim() === "GravarA")[0];
  assert.ok(button, "o botão de iniciar a gravação existe");
  await act(async () => {
    button.click();
  });
  await settle();
}

// G1 (voto j1nchequesatrasados-2712-c1 · J3-2/CA-09) — a recarga pós-gravação tem de usar o filtro ATUAL: a conclusão da
// gravação pode acontecer DEPOIS de o usuário já ter trocado o filtro, e o `refresh` capturado no clique (fechamento
// antigo, a forma do `afterWrite` de `ChequesPage.tsx:101`) não pode reler o filtro anterior e sobrescrever a lista, as
// contagens e os pendentes do filtro atual; resposta antiga nunca sobrescreve a nova. Ordem literal da sonda do voto:
// abrir A, trocar para B, concluir A — a tela continua em B (lista chq-b1/total 1/contagens 7, nunca chq-a1+chq-a2/2/9).
test("G1 conclusão tardia da gravação de A: a recarga usa o filtro atual e a tela continua em B (CA-09)", async () => {
  const { container, unmount } = await mountProbe();
  try {
    // "Abrir A": o lado A resolve e a gravação é iniciada sob o filtro A (a recarga fica capturada neste render).
    await resolveSide("A");
    await pressGravarA(container);
    assert.ok(reloadCapturadoEmA, "a recarga foi capturada sob o filtro A");
    // "Trocar para B": o filtro muda, as leituras de B resolvem e a tela fica em B.
    await pressIrB(container);
    await resolveSide("B");
    const stateB = probeState(container);
    assertSideB(stateB, stateB.lastUpdatedAt, "antes de a gravação de A terminar");
    // "Concluir A": a gravação resolve tarde e dispara a recarga capturada — a forma exata do `afterWrite` da tela.
    let done: Promise<void> | undefined;
    await act(() => {
      done = reloadCapturadoEmA?.();
    });
    assert.ok(done, "a recarga capturada foi acionada");
    const fim: Promise<void> = done;
    const tardiosA = held.A.length;
    const tardiosB = held.B.length;
    assert.equal(tardiosA + tardiosB, 8, "a recarga pós-gravação dispara 1 lista + 5 contagens + 2 contas");
    if (tardiosA > 0) await resolveSide("A");
    if (tardiosB > 0) await resolveSide("B");
    await act(async () => {
      await fim;
    });
    // A tela continua em B: a recarga da gravação de A não substitui lista, contagens nem terceiro hook.
    const final = probeState(container);
    assertSideB(final, final.lastUpdatedAt, "depois da recarga disparada pela gravação concluída sob o filtro A");
    assert.equal(tardiosA, 0, "a recarga pós-gravação não pede o filtro anterior (A)");
    assert.equal(tardiosB, 8, "a recarga pós-gravação pede o filtro atual (B)");
  } finally {
    await unmount();
  }
});

test("P-CHEQUES-CALENDARIO-TROCA-APARENCIA: o fim da gravação preserva a leitura do calendário aberto", async () => {
  const { container, unmount } = await mountProbe(true);
  try {
    await resolveSide("A");
    await pressGravarA(container);
    await pressIrB(container);
    assert.equal(held.B.filter(({ url }) => url.includes("limit=100")).length, 2, "a aparência C inicia a leitura dos pendentes");

    const reload = reloadCapturadoEmA;
    assert.ok(reload, "a gravação começou com o calendário desativado");
    let completion: Promise<void> | undefined;
    await act(() => {
      completion = reload();
    });
    await resolveSide("B");
    await act(async () => {
      await completion;
    });

    const state = probeState(container);
    assert.deepEqual(state.items, ["chq-b1"], "o calendário mostra o cheque do recorte atual");
    assert.equal(state.loading, false);
    assert.equal(state.failed, false);
  } finally {
    await unmount();
  }
});
