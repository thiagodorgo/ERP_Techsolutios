import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import type { ExternalLookupServiceResolver, ExternalVehicleLookupServiceResolver } from "../../src/modules/parties/external-lookup/external-lookup.controller.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { createPartyRouter } from "../../src/modules/parties/party.routes.js";
import type { PartyServiceResolver } from "../../src/modules/parties/party.controller.js";
import type { PartyMergeServiceResolver } from "../../src/modules/parties/merge/party-merge.routes.js";
import type { PartyBankAccountService } from "../../src/modules/parties/party-bank-account.service.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 §8.2 — contrato REST das 2 rotas da consulta de VEÍCULO, nascido de teste HTTP
// EXECUTADO (roteador real + controller real + error handler real; o serviço é um dublê para isolar
// a superfície HTTP). Molde: tests/parties/external-lookup-contract.test.ts (irmã). Prende:
//   [C1] POST sem a permissão → 403 e o serviço não é chamado (A1.1, M5);
//   [C2] GET sem a permissão → 403 (A1.12, M20);
//   [C3] POST 201 e GET 200 devolvem SÓ a allowlist de §3.7 (A1.16, A1.10, M18);
//   [C4] erros saem no formato do domínio { error: { code, reason, message } } (A1.1).
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

function unused<T>(label: string): T {
  return (() => {
    throw new Error(`${label}-not-used-in-this-suite`);
  }) as unknown as T;
}

async function httpWith(vehicleService: Record<string, unknown>, resolverCalls: { count: number }) {
  const countingResolver: ExternalVehicleLookupServiceResolver = async () => {
    resolverCalls.count += 1;
    return vehicleService as never;
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createPartyRouter(
    unused<PartyServiceResolver>("party-service"),
    unused<ExternalLookupServiceResolver>("owner-lookup-service"),
    unused<PartyMergeServiceResolver>("party-merge-service"),
    unused<() => Promise<PartyBankAccountService>>("party-bank-service"),
    countingResolver,
  ));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const headers = (role: string) => ({
    "content-type": "application/json",
    "x-tenant-id": randomUUID(),
    "x-user-id": randomUUID(),
    "x-role": role,
  });
  return {
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
    headers,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("[C1] POST external-vehicle-lookup sem a permissão → 403; o serviço não é chamado (A1.1)", async () => {
  const resolverCalls = { count: 0 };
  const http = await httpWith({ async lookupVehicle() { throw new Error("serviço não pode ser alcançado sem permissão"); } }, resolverCalls);
  try {
    const response = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-vehicle-lookup`), {
      method: "POST",
      headers: http.headers("viewer"),
      body: JSON.stringify({ client_action_id: randomUUID() }),
    });
    assert.equal(response.status, 403, "viewer não tem parties:external_lookup — o backend é a autoridade");
    assert.equal(resolverCalls.count, 0, "o resolvedor do serviço nunca é chamado");
  } finally {
    await http.close();
  }
});

test("[C2] GET external-vehicle-lookups sem a permissão → 403 (A1.12)", async () => {
  const resolverCalls = { count: 0 };
  const http = await httpWith({ async listProcessVehicleCalls() { throw new Error("serviço não pode ser alcançado sem permissão"); } }, resolverCalls);
  try {
    const response = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-vehicle-lookups`), {
      headers: http.headers("viewer"),
    });
    assert.equal(response.status, 403);
    assert.equal(resolverCalls.count, 0);
  } finally {
    await http.close();
  }
});

test("[C3] POST 201 e GET 200 devolvem só a allowlist de §3.7 (A1.16, A1.10)", async () => {
  const resolverCalls = { count: 0 };
  const processId = randomUUID();
  const clientActionId = randomUUID();
  const callId = randomUUID();
  const occurredAt = new Date("2026-12-04T15:00:05.000Z");
  const seen: unknown[][] = [];
  const http = await httpWith({
    async lookupVehicle(actor: unknown, seenProcessId: string, seenClientActionId: unknown) {
      seen.push([actor, seenProcessId, seenClientActionId]);
      return {
        id: callId,
        status: "FOUND",
        source: "fake-registry",
        occurredAt,
        vehicleApplication: "FILLED",
        filledFields: ["vehicleBrand"],
        vehicle: { brand: "Marca Externa", model: null, color: null, year: null, chassis: null, renavam: null },
        restrictions: [{ code: "RJ-1" }],
        observedAt: "2026-12-01T10:00:00Z",
        remainingToday: 2,
        // extras PRIVADOS que o controller tem de descartar (nunca saem no contrato):
        unitCost: "2.750000",
        currency: "BRL",
        tenantId: "00000000-0000-4000-8000-000000000000",
        reservationId: "11111111-1111-4111-8111-111111111111",
        clientActionId: seenClientActionId,
      };
    },
    async listProcessVehicleCalls() {
      return {
        items: [{
          id: callId,
          occurredAt,
          status: "FOUND",
          source: "fake-registry",
          failureReason: null,
          vehicleApplication: "FILLED",
          filledFields: ["vehicleBrand"],
          vehicle: { brand: "Marca Externa", model: null, color: null, year: null, chassis: null, renavam: null },
          restrictions: [{ code: "RJ-1" }],
          observedAt: "2026-12-01T10:00:00Z",
          performedBy: { userId: "22222222-2222-4222-8222-222222222222", name: "Operador Sintético" },
          unitCost: "2.750000",
          currency: "BRL",
        }],
        nextCursor: null,
      };
    },
  }, resolverCalls);
  try {
    const posted = await fetch(http.url(`/api/v1/impound-processes/${processId}/external-vehicle-lookup`), {
      method: "POST",
      headers: http.headers("operator"),
      body: JSON.stringify({ client_action_id: clientActionId }),
    });
    assert.equal(posted.status, 201);
    const postBody = (await posted.json()) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(postBody.data).sort(), [
      "filledFields", "id", "lookupKind", "observedAt", "occurredAt", "remainingToday", "restrictions", "source", "status", "vehicle", "vehicleApplication",
    ], "allowlist exata do POST 201 (§3.7)");
    assert.equal(postBody.data.lookupKind, "VEHICLE");
    assert.equal(postBody.data.occurredAt, "2026-12-04T15:00:05.000Z");
    assert.deepEqual(postBody.data.vehicle, { brand: "Marca Externa", model: null, color: null, year: null, chassis: null, renavam: null });
    assert.deepEqual(postBody.data.restrictions, [{ code: "RJ-1" }]);
    assert.equal(seen[0]?.[1], processId, "o processId da rota chega ao serviço");
    assert.equal(seen[0]?.[2], clientActionId, "o client_action_id do corpo chega ao serviço");
    const serializado = JSON.stringify(postBody);
    for (const proibido of ["unitCost", "2.750000", "currency", "tenantId", "reservationId", "clientActionId", "client_action_id"]) {
      assert.equal(serializado.includes(proibido), false, `nunca sai no contrato: ${proibido}`);
    }

    const listed = await fetch(http.url(`/api/v1/impound-processes/${processId}/external-vehicle-lookups?limit=20`), {
      headers: http.headers("operator"),
    });
    assert.equal(listed.status, 200);
    const getBody = (await listed.json()) as { data: { items: Array<Record<string, unknown>>; nextCursor: string | null } };
    assert.deepEqual(Object.keys(getBody.data).sort(), ["items", "nextCursor"]);
    assert.equal(getBody.data.nextCursor, null);
    assert.deepEqual(Object.keys(getBody.data.items[0]!).sort(), [
      "failureReason", "filledFields", "id", "observedAt", "occurredAt", "performedBy", "restrictions", "source", "status", "vehicle", "vehicleApplication",
    ], "allowlist exata do item do histórico (§3.7)");
    assert.deepEqual(getBody.data.items[0]!.performedBy, { userId: "22222222-2222-4222-8222-222222222222", name: "Operador Sintético" });
    const serializadoGet = JSON.stringify(getBody);
    for (const proibido of ["unitCost", "2.750000", "currency", "tenantId", "reservationId"]) {
      assert.equal(serializadoGet.includes(proibido), false, `nunca sai no histórico: ${proibido}`);
    }
  } finally {
    await http.close();
  }
});

test("[C4] erros saem no formato do domínio { error: { code, reason, message } } (A1.1)", async () => {
  const resolverCalls = { count: 0 };
  const http = await httpWith({
    async lookupVehicle() {
      throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_client_action_id", "client_action_id must be a UUID.");
    },
    async listProcessVehicleCalls() {
      throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    },
  }, resolverCalls);
  try {
    const posted = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-vehicle-lookup`), {
      method: "POST",
      headers: http.headers("operator"),
      body: JSON.stringify({}),
    });
    assert.equal(posted.status, 422);
    const postBody = (await posted.json()) as { error: Record<string, unknown> };
    assert.deepEqual(Object.keys(postBody.error).sort(), ["code", "message", "reason"]);
    assert.equal(postBody.error.code, "VALIDATION_ERROR");
    assert.equal(postBody.error.reason, "invalid_client_action_id");

    const listed = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-vehicle-lookups`), {
      headers: http.headers("operator"),
    });
    assert.equal(listed.status, 404);
    const getBody = (await listed.json()) as { error: Record<string, unknown> };
    assert.deepEqual(Object.keys(getBody.error).sort(), ["code", "message", "reason"]);
    assert.equal(getBody.error.code, "IMPOUND_PROCESS_NOT_FOUND");
    assert.equal(getBody.error.reason, "not_found");
    assert.equal(resolverCalls.count, 2, "com a permissão o serviço é alcançado");
  } finally {
    await http.close();
  }
});
