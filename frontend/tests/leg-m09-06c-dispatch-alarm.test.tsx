import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import {
  adaptAuthorityRemovalQueue,
  listAuthorityRemovalCalls,
  receiveAuthorityRemoval,
  type AuthorityRemovalCall,
} from "../src/modules/dispatch/dispatch-console.service";
import { findNewOpenCallIds, shouldPlayRemovalAlarm } from "../src/modules/dispatch/dispatch-console.logic";
import { RemovalCallsPanel } from "../src/modules/dispatch/dispatch-console.appearance";
import { removalCallPermissions } from "../src/modules/dispatch/pages/DispatchConsolePage";
import { scheduleRemovalCallsPolling } from "../src/modules/dispatch/useDispatchConsole";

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
