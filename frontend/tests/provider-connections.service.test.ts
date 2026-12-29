import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmProviderChange,
  listProviderAssignments,
  listProviderChangeRequests,
  listProviderConnections,
  proposeProviderChange,
} from "../src/modules/settings/provider-connections.service";

const context = { tenantId: "test-tenant", token: "test-session" };

test("F5 filtra por ambiente e mantém pendentes sem confirmador visíveis", async (t) => {
  const requests: URL[] = [];
  const pending = { status: "pending", confirmationAvailability: "no_confirmer" };
  const { signal } = new AbortController();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(new URL(url, "https://test.invalid"));
    assert.equal(init.signal, signal);
    return Response.json(requests.length === 1 ? [] : [pending]);
  });

  await listProviderAssignments({ ...context, signal }, { kind: "payment", environment: "production" });
  assert.deepEqual(await listProviderChangeRequests({ ...context, signal }, "pending"), [pending]);
  assert.match(requests[0]!.pathname, /\/provider-assignments$/);
  assert.deepEqual(Object.fromEntries(requests[0]!.searchParams), { kind: "payment", environment: "production" });
  assert.match(requests[1]!.pathname, /\/provider-change-requests$/);
  assert.equal(requests[1]!.searchParams.get("status"), "pending");
});

test("F5 propõe com idempotência e confirma com motivo e hash do pedido lido", async (t) => {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({ path: new URL(url, "https://test.invalid").pathname, method: init.method, body: JSON.parse(String(init.body)) });
    return Response.json({ id: "change", status: requests.length === 1 ? "pending" : "applied" }, {
      status: requests.length === 1 ? 201 : 200,
    });
  });

  const request = {
    operation: "assign_yards" as const, connectionId: "connection", yardIds: ["yard"],
    clientActionId: "action", reason: "Troca programada",
  };
  assert.equal((await proposeProviderChange(context, request)).status, "pending");
  assert.equal((await confirmProviderChange(context, { id: "change", stateHash: "read-from-server" }, "Conferido na organização")).status, "applied");

  assert.match(requests[0]!.path, /\/provider-change-requests$/);
  assert.equal(requests[0]!.method, "POST");
  assert.deepEqual(requests[0]!.body, request);
  assert.match(requests[1]!.path, /\/provider-change-requests\/change\/confirm$/);
  assert.equal(requests[1]!.method, "POST");
  assert.deepEqual(requests[1]!.body, { reason: "Conferido na organização", stateHash: "read-from-server" });
});

test("F5 falha ao buscar conexões permanece erro", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "provider_storage_error" }, { status: 500 }));
  await assert.rejects(listProviderConnections(context), { status: 500 });
});
