import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import {
  adaptAuthorityRemovalQueue,
  listAuthorityRemovalCalls,
  readAuthorityRemovalCalls,
  receiveAuthorityRemoval,
  type AuthorityRemovalCall,
  type ConsoleSourceResult,
} from "../src/modules/dispatch/dispatch-console.service";
import { findNewOpenCallIds, initialBlockState, shouldPlayRemovalAlarm, type ConsoleBlockState } from "../src/modules/dispatch/dispatch-console.logic";
import { ApiError } from "../src/services/api/client";
import { RemovalCallsPanel } from "../src/modules/dispatch/dispatch-console.appearance";
import { removalCallPermissions } from "../src/modules/dispatch/pages/DispatchConsolePage";
import { createRemovalCallsSession, scheduleRemovalCallsPolling, type RemovalCallsSessionDeps } from "../src/modules/dispatch/useDispatchConsole";

const CALL: AuthorityRemovalCall = {
  id: "call-1",
  status: "OPEN",
  identifier: "CH-101",
  requestedAt: "2026-12-19T20:00:00.000Z",
  origin: "Autoridade de trânsito",
  yardName: "Pátio Central",
  vehiclePlate: "ABC1D23",
};

const context = { token: "test", tenantId: "org-a" };

function installFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const response = responses.shift();
    if (!response) throw new Error("resposta não prevista");
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}

test("B-J5 CA-01: fila e Receber usam as duas chaves exatas", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const calls = installFetch([{ status: 200, body: { data: [CALL] } }]);
  const listed = await listAuthorityRemovalCalls(context, new AbortController().signal);
  assert.equal(listed.length, 1);
  assert.equal(calls[0]?.url, "/api/v1/authority-removals");

  const withoutRead = renderToString(
    <RemovalCallsPanel appearance="A" canRead={false} canReceive={true} block={{ status: "ready", data: [CALL], error: null, stale: false, lastUpdatedAt: null }} expandedCallId={null} receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.equal(withoutRead, "", "sem authority_removals:read o bloco inteiro some");

  const readOnly = renderToString(
    <RemovalCallsPanel appearance="A" canRead canReceive={false} block={{ status: "ready", data: [CALL], error: null, stale: false, lastUpdatedAt: null }} expandedCallId="call-1" receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.doesNotMatch(readOnly, />Receber</);
  const both = renderToString(
    <RemovalCallsPanel appearance="A" canRead canReceive block={{ status: "ready", data: [CALL], error: null, stale: false, lastUpdatedAt: null }} expandedCallId="call-1" receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.match(both, />Receber</);
  const exact = removalCallPermissions((permission) => permission === "authority_removals:receive");
  assert.deepEqual(exact, { canRead: false, canReceive: true }, "uma chave não substitui a outra");
});

test("B-J5 CA-02: linha única abre detalhe com Receber", () => {
  const html = renderToString(
    <RemovalCallsPanel appearance="A" canRead canReceive block={{ status: "ready", data: [CALL], error: null, stale: false, lastUpdatedAt: null }} expandedCallId="call-1" receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.match(html, /data-row="removal-call"/);
  assert.match(html, /max-height:44px/);
  const row = html.match(/data-row="removal-call"[^]*?<\/button>/)?.[0] ?? "";
  assert.doesNotMatch(row, />Receber</, "a ação fica no detalhe, nunca na linha");
  assert.match(html, /data-detail="removal-call"[^]*>Receber</);
  assert.equal((html.match(/data-detail="removal-call"/g) ?? []).length, 1);
});

test("B-J5 CA-03: erro de receive preserva chamado e sucesso relê", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const calls = installFetch([
    { status: 409, body: { error: { code: "call_already_received" } } },
    { status: 200, body: { data: { id: "call-1", status: "RECEIVED" } } },
  ]);
  await assert.rejects(() => receiveAuthorityRemoval(context, "call-1"), (error: unknown) => {
    assert.equal((error as { status?: number }).status, 409);
    assert.equal((error as { code?: string }).code, "call_already_received");
    return true;
  });
  await receiveAuthorityRemoval(context, "call-1");
  assert.deepEqual(calls.map((call) => [call.url, call.init?.method]), [
    ["/api/v1/authority-removals/call-1/receive", "POST"],
    ["/api/v1/authority-removals/call-1/receive", "POST"],
  ]);
  assert.deepEqual(adaptAuthorityRemovalQueue({ data: [CALL] }), [CALL], "erro não remove o cartão do modelo local");
  const hookSource = readFileSync(new URL("../src/modules/dispatch/useDispatchConsole.ts", import.meta.url), "utf8");
  assert.match(hookSource, /await receiveAuthorityRemoval\(context, callId\);/);
  assert.doesNotMatch(hookSource, /removeCallFromLocalState/);
});

test("B-J5 CA-04: alarme toca uma vez só após opt-in e ID novo", () => {
  assert.deepEqual(findNewOpenCallIds(new Set(), [CALL]), ["call-1"]);
  assert.deepEqual(findNewOpenCallIds(new Set(["call-1"]), [CALL]), []);
  assert.equal(shouldPlayRemovalAlarm(false, ["call-2"]), false);
  assert.equal(shouldPlayRemovalAlarm(true, []), false);
  assert.equal(shouldPlayRemovalAlarm(true, ["call-2"]), true);
});

test("B-J5 CA-05: polling não sobrepõe e aborta no unmount", async () => {
  let resolveFirst: (() => void) | undefined;
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const controller = new AbortController();
  const stop = scheduleRemovalCallsPolling(controller.signal, 10, async () => {
    calls += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (calls === 1) await new Promise<void>((resolve) => (resolveFirst = resolve));
    active -= 1;
  });
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(calls, 1, "não inicia outro pedido enquanto o primeiro está pendente");
  resolveFirst?.();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(calls >= 2);
  assert.equal(maxActive, 1);
  controller.abort();
  stop();
  const afterAbort = calls;
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(calls, afterAbort);
  assert.equal(controller.signal.aborted, true);
  const hookSource = readFileSync(new URL("../src/modules/dispatch/useDispatchConsole.ts", import.meta.url), "utf8");
  assert.equal((hookSource.match(/return \(\) => controller\.abort\(\);/g) ?? []).length, 1);
});

// ———— fix981-claude-1025: conserto dos graves 2 e 3 e dos testes que não mordiam (conf981-cx7-2320) ————

type Block = ConsoleBlockState<readonly AuthorityRemovalCall[]>;

function harness(overrides: Partial<RemovalCallsSessionDeps> = {}) {
  let block: Block = initialBlockState();
  const log = { applied: [] as Block[], messages: [] as Array<string | null>, receiving: [] as Array<string | null>, alarms: 0, lists: 0 };
  const controller = new AbortController();
  const deps: RemovalCallsSessionDeps = {
    signal: controller.signal,
    list: async () => {
      log.lists += 1;
      return { kind: "ok", data: [CALL] };
    },
    receive: async () => undefined,
    apply: (update) => {
      block = update(block);
      log.applied.push(block);
    },
    setMessage: (message) => log.messages.push(message?.text ?? null),
    setReceiving: (callId) => log.receiving.push(callId),
    alarmEnabled: () => false,
    playAlarm: () => {
      log.alarms += 1;
    },
    ...overrides,
  };
  const session = createRemovalCallsSession(deps);
  return { session, controller, log, block: () => block };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, ko) => {
    resolve = ok;
    reject = ko;
  });
  return { promise, resolve, reject };
}

test("B-J5 FIX-G2: resposta da organização anterior não entra depois da troca de contexto", async () => {
  // Leitura: a organização A pede a fila, o operador troca para B (aborta a sessão de A), a resposta de A chega depois.
  const pending = deferred<ConsoleSourceResult<readonly AuthorityRemovalCall[]>>();
  const a = harness({ list: async () => pending.promise });
  const reading = a.session.refresh(false);
  a.controller.abort();
  pending.resolve({ kind: "ok", data: [{ ...CALL, id: "call-da-org-a", yardName: "Pátio da organização A" }] });
  await reading;
  assert.equal(a.log.applied.length, 0, "a fila da organização A não pode ser aplicada depois da troca");

  // Receber: o POST de A responde depois da troca; nem mensagem, nem releitura, nem estado de A atravessam.
  const post = deferred<void>();
  const b = harness({ receive: async () => post.promise });
  const receiving = b.session.receive("call-1");
  b.controller.abort();
  post.resolve();
  await receiving;
  assert.equal(b.log.lists, 0, "sem releitura da organização anterior");
  assert.deepEqual(b.log.applied, []);
  assert.ok(!b.log.messages.some((text) => text?.startsWith("Chamado recebido")), "mensagem de A não aparece em B");

  // Erro 409 de A depois da troca também não relê nem avisa.
  const conflict = deferred<void>();
  const c = harness({ receive: async () => conflict.promise });
  const conflicting = c.session.receive("call-1");
  c.controller.abort();
  conflict.reject(new ApiError(409, "conflito", "call_already_received"));
  await conflicting;
  assert.equal(c.log.lists, 0);
  assert.ok(!c.log.messages.some((text) => text === "Chamado já recebido por outro operador"));

  // Duas leituras na MESMA organização fora de ordem: a mais antiga não sobrescreve a mais nova.
  const slow = deferred<ConsoleSourceResult<readonly AuthorityRemovalCall[]>>();
  let n = 0;
  const d = harness({
    list: async () => {
      n += 1;
      return n === 1 ? slow.promise : { kind: "ok", data: [] };
    },
  });
  const first = d.session.refresh(true);
  await d.session.refresh(true);
  slow.resolve({ kind: "ok", data: [CALL] });
  await first;
  assert.deepEqual(d.block().data, [], "resposta velha não substitui a nova");
});

test("B-J5 FIX-G3: 403 em segundo plano tira os chamados da tela", async () => {
  process.env.VITE_USE_MOCKS = "false";
  installFetch([{ status: 403, body: { error: { code: "forbidden" } } }]);
  const classified = await readAuthorityRemovalCalls(context, new AbortController().signal);
  assert.equal(classified.kind, "forbidden", "403 do servidor é acesso negado, não erro genérico");

  let answer: ConsoleSourceResult<readonly AuthorityRemovalCall[]> = { kind: "ok", data: [CALL] };
  const h = harness({ list: async () => answer });
  await h.session.refresh(false);
  assert.equal(h.block().status, "ready");
  answer = { kind: "forbidden", requested: true };
  await h.session.refresh(true);
  assert.equal(h.block().status, "forbidden");
  assert.equal(h.block().data, null, "permissão revogada não mantém dado antigo na tela");
  assert.equal(h.block().stale, false);

  // Erro de sistema em segundo plano continua mantendo o dado e marcando desatualizado.
  const e = harness({ list: async () => answer });
  answer = { kind: "ok", data: [CALL] };
  await e.session.refresh(false);
  answer = { kind: "error", message: "falhou" };
  await e.session.refresh(true);
  assert.equal(e.block().status, "ready");
  assert.equal(e.block().stale, true);
  assert.deepEqual(e.block().data, [CALL]);
});

test("B-J5 FIX-T03: erro no Receber preserva o chamado; sucesso e 409 releem", async () => {
  for (const status of [403, 404, 500]) {
    const h = harness({
      receive: async () => {
        throw new ApiError(status, "falhou");
      },
    });
    await h.session.refresh(false);
    const before = h.log.lists;
    await h.session.receive("call-1");
    assert.deepEqual(h.block().data, [CALL], `HTTP ${status} não tira o chamado da lista`);
    assert.ok(h.log.applied.every((state) => state.data?.some((call) => call.id === "call-1")), `HTTP ${status}: nenhum estado intermediário sem o chamado`);
    assert.equal(h.log.lists, before, `HTTP ${status} não finge sucesso com releitura`);
    assert.equal(h.log.messages.at(-1), "Não foi possível receber o chamado. Ele continua na fila.");
    assert.equal(h.log.receiving.at(-1), null);
  }
  let calls: readonly AuthorityRemovalCall[] = [CALL];
  const ok = harness({ list: async () => ({ kind: "ok", data: calls }) });
  await ok.session.refresh(false);
  const order: string[] = [];
  const okReceive = harness({
    list: async () => {
      order.push("list");
      return { kind: "ok", data: calls };
    },
    receive: async () => {
      order.push("post");
      assert.deepEqual(okReceive.block().data, [CALL], "antes do 2xx o chamado continua na tela");
      calls = [];
    },
  });
  await okReceive.session.refresh(false);
  await okReceive.session.receive("call-1");
  assert.deepEqual(order, ["list", "post", "list"], "sucesso relê a fila");
  assert.equal(okReceive.block().status, "empty");
  assert.equal(okReceive.log.messages.at(-1), "Chamado recebido. Atualizando a fila…");

  const taken = harness({
    receive: async () => {
      throw new ApiError(409, "conflito", "call_already_received");
    },
  });
  await taken.session.refresh(false);
  await taken.session.receive("call-1");
  assert.equal(taken.log.lists, 2, "409 relê a fila");
  assert.equal(taken.log.messages.at(-1), "Chamado já recebido por outro operador");
});

test("B-J5 FIX-T04: a primeira carga nunca toca; depois, só ID novo com o alarme ligado", async () => {
  let enabled = true;
  let data: readonly AuthorityRemovalCall[] = [CALL];
  const h = harness({ list: async () => ({ kind: "ok", data }), alarmEnabled: () => enabled });
  await h.session.refresh(false);
  assert.equal(h.log.alarms, 0, "primeira carga é linha de base");
  await h.session.refresh(true);
  assert.equal(h.log.alarms, 0, "mesmo ID não toca de novo");
  data = [{ ...CALL, id: "call-2" }, CALL];
  await h.session.refresh(true);
  assert.equal(h.log.alarms, 1, "ID novo toca uma vez");
  data = [CALL, { ...CALL, id: "call-2" }];
  await h.session.refresh(true);
  assert.equal(h.log.alarms, 1, "reordenar não toca");
  enabled = false;
  data = [{ ...CALL, id: "call-3" }];
  await h.session.refresh(true);
  assert.equal(h.log.alarms, 1, "alarme desligado não toca");
});

test("B-J5 FIX-T05: abortar o sinal sozinho para o polling", async () => {
  let calls = 0;
  const controller = new AbortController();
  // O tick já ignora sinal abortado; o que o abort precisa provar é que o TIMER morre (sem vazar intervalo vivo).
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const live = new Set<unknown>();
  globalThis.setInterval = ((handler: () => void, ms?: number) => {
    const id = realSet(handler, ms);
    live.add(id);
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id?: Parameters<typeof clearInterval>[0]) => {
    live.delete(id);
    realClear(id);
  }) as typeof clearInterval;
  let stop: () => void = () => undefined;
  try {
    stop = scheduleRemovalCallsPolling(controller.signal, 5, async () => {
      calls += 1;
    });
    assert.equal(live.size, 1);
    await new Promise((resolve) => setTimeout(resolve, 18));
    assert.ok(calls >= 2);
    controller.abort();
    const afterAbort = calls;
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(calls, afterAbort, "sem chamar stop(), o abort basta para parar o intervalo");
    assert.equal(live.size, 0, "o abort limpa o intervalo; nada fica vivo depois da troca de contexto ou do unmount");
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    stop(); // só depois da asserção: sob mutante, o intervalo não segura o processo de teste vivo.
  }
});

type AnyElement = React.ReactElement<Record<string, unknown>>;
const EXPANDABLE = new Set(["RemovalCallsPanel", "PanelShell", "PanelHeader", "CallsContent", "CallDetail"]);

function expandTree(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandTree);
  if (!React.isValidElement(node)) return node;
  const element = node as AnyElement;
  if (typeof element.type === "function" && EXPANDABLE.has(element.type.name)) return expandTree((element.type as (props: unknown) => unknown)(element.props));
  const children = element.props.children;
  return children === undefined ? element : React.cloneElement(element, undefined, expandTree(children) as React.ReactNode);
}

function findAll(node: unknown, predicate: (element: AnyElement) => boolean, out: AnyElement[] = []): AnyElement[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out);
    return out;
  }
  if (!React.isValidElement(node)) return out;
  const element = node as AnyElement;
  if (predicate(element)) out.push(element);
  findAll(element.props.children, predicate, out);
  return out;
}

test("B-J5 FIX-T01/T02: permissões exatas e clique na linha abre o detalhe", () => {
  assert.deepEqual(removalCallPermissions((p) => p === "authority_removals:read" || p === "authority_removals:receive"), { canRead: true, canReceive: true });
  assert.deepEqual(removalCallPermissions((p) => p === "authority_removals:read"), { canRead: true, canReceive: false });
  assert.deepEqual(removalCallPermissions((p) => ["field_dispatch:read", "field_dispatch:create", "work_orders:read"].includes(p)), { canRead: false, canReceive: false }, "chave irmã não abre nada");

  const expanded: string[] = [];
  const received: string[] = [];
  const tree = expandTree(
    <RemovalCallsPanel appearance="A" canRead canReceive block={{ status: "ready", data: [CALL], error: null, stale: false, lastUpdatedAt: null }} expandedCallId="call-1" receivingCallId={null} message={null} onExpand={(id) => expanded.push(id)} onReceive={(id) => received.push(id)} onRetry={() => undefined} />,
  );
  const rows = findAll(tree, (element) => element.props["data-row"] === "removal-call");
  assert.equal(rows.length, 1);
  (rows[0]?.props.onClick as () => void)();
  assert.deepEqual(expanded, ["call-1"], "clicar na linha abre o detalhe daquele chamado");
  const buttons = findAll(tree, (element) => element.type === "button" && element.props.children === "Receber");
  assert.equal(buttons.length, 1);
  (buttons[0]?.props.onClick as () => void)();
  assert.deepEqual(received, ["call-1"]);
});

test("B-J5 FIX-N4/N6: mensagem aparece em qualquer estado e o carregando não mostra zero", () => {
  const empty = renderToString(
    <RemovalCallsPanel appearance="A" canRead canReceive block={{ status: "empty", data: [], error: null, stale: false, lastUpdatedAt: "2026-12-19T20:00:00Z" }} expandedCallId={null} receivingCallId={null} message={{ tone: "info", text: "MENSAGEM_SENTINELA" }} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.match(empty, /MENSAGEM_SENTINELA/, "a mensagem do último ato não some quando a fila esvazia");
  const loading = renderToString(
    <RemovalCallsPanel appearance="A" canRead canReceive block={{ status: "loading", data: null, error: null, stale: false, lastUpdatedAt: null }} expandedCallId={null} receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
  assert.doesNotMatch(loading, /0 chamados novos|0 novos/, "carregando não afirma zero");
});
