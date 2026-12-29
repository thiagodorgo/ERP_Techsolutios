import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createPartyRouter } from "../../src/modules/parties/party.routes.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import type { ExternalVehicleLookupServiceResolver } from "../../src/modules/parties/external-lookup/external-lookup.controller.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
async function httpWith(vehicle?: Record<string, unknown>) {
  const app = express(); app.use(express.json());
  const resolver = vehicle === undefined ? undefined : (async () => vehicle) as unknown as ExternalVehicleLookupServiceResolver;
  app.use("/api/v1", createPartyRouter(async () => { throw new Error("unused"); }, async () => { throw new Error("unused"); }, undefined, undefined, resolver));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: (suffix: string) => `http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}/${suffix}`,
    headers: (role = "operator") => ({ "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": role }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("[C1] POST sem permissão retorna 403 antes do serviço", async () => {
  let calls = 0; const http = await httpWith({ lookupVehicle: async () => { calls++; return {}; } });
  try {
    const response = await fetch(http.url("external-vehicle-lookup"), { method: "POST", headers: http.headers("auditor"), body: JSON.stringify({ client_action_id: randomUUID() }) });
    assert.equal(response.status, 403); assert.equal(calls, 0);
  } finally { await http.close(); }
});
test("[C2] leitura do dossiê recebe fonte e data sem custo e sem permissão de consulta", async () => {
  let calls = 0; const http = await httpWith({ listVehicleCalls: async () => { calls++; return { items: [{ id: randomUUID(), occurredAt: new Date("2026-12-07T00:00:00Z"), observedAt: new Date("2026-12-07T00:00:00Z"), source: "synthetic", unitCost: "2.500000", currency: "BRL", restrictions: [{ code: "ALERTA" }], vehicle: { brand: "Marca" }, performedBy: { userId: randomUUID(), name: "Operador" } }], nextCursor: null }; } });
  try {
    const response = await fetch(http.url("external-vehicle-lookups"), { headers: http.headers("auditor") });
    assert.equal(response.status, 200); assert.equal(calls, 1);
    const { data } = await response.json() as { data: { items: Record<string, unknown>[] } };
    assert.equal(data.items[0]?.source, "synthetic");
    assert.equal(data.items[0]?.observedAt, "2026-12-07T00:00:00.000Z");
    assert.equal(Object.hasOwn(data.items[0]!, "unitCost"), false);
    assert.equal(Object.hasOwn(data.items[0]!, "currency"), false);
    assert.deepEqual(Object.keys(data.items[0]!).sort(), ["id", "observedAt", "occurredAt", "source"]);
    const denied = await fetch(http.url("external-vehicle-lookups"), { headers: http.headers("support") });
    assert.equal(denied.status, 403);
    assert.equal(calls, 1);
  } finally { await http.close(); }
});
test("[C3] POST e GET expõem exatamente a allowlist", async () => {
  const id = randomUUID(); const observedAt = new Date("2026-12-07T00:00:00Z");
  const vehicle = { brand: "Marca", model: null, color: null, year: null, chassis: null, renavam: null };
  const http = await httpWith({
    lookupVehicle: async () => ({ id, lookupKind: "VEHICLE", status: "FOUND", source: "synthetic", occurredAt: observedAt, vehicleApplication: "FILLED", filledFields: ["vehicleBrand"], vehicle, restrictions: [{ code: "ALERTA" }], observedAt, remainingToday: 1, unitCost: "2.500000", currency: "BRL", resultOpaque: "SECRET" }),
    listVehicleCalls: async () => ({ items: [{ id, occurredAt: observedAt, status: "FOUND", source: "synthetic", failureReason: null, vehicleApplication: "FILLED", filledFields: ["vehicleBrand"], vehicle, restrictions: [{ code: "ALERTA" }], observedAt, performedBy: { userId: randomUUID(), name: "Operador" }, unitCost: "2.500000", currency: "BRL", resultOpaque: "SECRET" }], nextCursor: null }),
  });
  try {
    const post = await fetch(http.url("external-vehicle-lookup"), { method: "POST", headers: http.headers(), body: JSON.stringify({ client_action_id: randomUUID() }) });
    assert.equal(post.status, 201);
    const postBody = (await post.json()) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(postBody.data).sort(), ["filledFields", "id", "lookupKind", "observedAt", "occurredAt", "remainingToday", "restrictions", "source", "status", "vehicle", "vehicleApplication", "unitCost", "currency"].sort());
    const get = await fetch(http.url("external-vehicle-lookups"), { headers: http.headers() });
    assert.equal(get.status, 200);
    const getBody = (await get.json()) as { data: { items: Record<string, unknown>[]; nextCursor: null } };
    assert.deepEqual(Object.keys(getBody.data.items[0]!).sort(), ["id", "occurredAt", "status", "source", "failureReason", "vehicleApplication", "filledFields", "vehicle", "restrictions", "observedAt", "performedBy", "unitCost", "currency"].sort());
    for (const item of [postBody.data, getBody.data.items[0]!]) {
      assert.equal(item.unitCost, "2.500000");
      assert.equal(item.currency, "BRL");
    }
    assert.equal(JSON.stringify({ postBody, getBody }).includes("SECRET"), false);
  } finally { await http.close(); }
});
test("[C4] erros de domínio mantêm code, reason e message; resolver ausente dá 503", async () => {
  const http = await httpWith({ lookupVehicle: async () => { throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_client_action_id", "client_action_id must be a UUID."); } });
  try {
    const response = await fetch(http.url("external-vehicle-lookup"), { method: "POST", headers: http.headers(), body: "{}" });
    assert.equal(response.status, 422);
    assert.deepEqual(Object.keys((await response.json() as { error: object }).error).sort(), ["code", "message", "reason"]);
  } finally { await http.close(); }
  const missing = await httpWith();
  try {
    const response = await fetch(missing.url("external-vehicle-lookup"), { method: "POST", headers: missing.headers(), body: "{}" });
    assert.equal(response.status, 503);
    assert.equal((await response.json() as { error: { reason: string } }).error.reason, "provider_unavailable");
  } finally { await missing.close(); }
});
