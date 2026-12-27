import assert from "node:assert/strict";
import test from "node:test";
import * as users from "../src/modules/users/users.service";

test("liberação grava allow antes de remover deny e confirma consulta", async () => {
  const calls: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (_url, options) => {
    const method = options?.method ?? "GET";
    calls.push(method);
    if (method === "GET") return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const change = (users as unknown as { setWorkOrderCreateGrant: (context: object, id: string, effect: string, reason: string, expiresAt: null, oppositeId: string) => Promise<unknown> }).setWorkOrderCreateGrant;
    assert.equal(typeof change, "function");
    await change({ token: "test", tenantId: "org" }, "user", "allow", "motivo", null, "deny-id");
    assert.deepEqual(calls, ["POST", "DELETE", "GET"]);
  } finally { globalThis.fetch = previous; }
});

test("falha ao remover deny não confirma liberação", async () => {
  const calls: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (_url, options) => {
    const method = options?.method ?? "GET";
    calls.push(method);
    return new Response(JSON.stringify({ data: {} }), { status: method === "DELETE" ? 500 : 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const change = (users as unknown as { setWorkOrderCreateGrant: (context: object, id: string, effect: string, reason: string, expiresAt: null, oppositeId: string) => Promise<unknown> }).setWorkOrderCreateGrant;
    assert.equal(typeof change, "function");
    await assert.rejects(() => change({ token: "test", tenantId: "org" }, "user", "allow", "motivo", null, "deny-id"));
    assert.deepEqual(calls, ["POST", "DELETE"]);
  } finally { globalThis.fetch = previous; }
});

test("desligar grava deny antes de revogar allow e troca de organização interrompe a sequência", async () => {
  const calls: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (_url, options) => {
    const method = options?.method ?? "GET";
    calls.push(method === "POST" ? `${method}:${JSON.parse(String(options?.body)).effect}` : method);
    return new Response(JSON.stringify({ data: method === "GET" ? [] : {} }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await users.setWorkOrderCreateGrant({ token: "test", tenantId: "org" }, "user", "deny", "motivo", null, "allow-id");
    assert.deepEqual(calls, ["POST:deny", "DELETE", "GET"]);
    calls.length = 0;
    await assert.rejects(() => users.setWorkOrderCreateGrant({ token: "test", tenantId: "org" }, "user", "allow", "motivo", null, "deny-id", () => false));
    assert.deepEqual(calls, ["POST:allow"]);
  } finally { globalThis.fetch = previous; }
});
