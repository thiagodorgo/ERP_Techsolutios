import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import type { ExternalLookupServiceResolver } from "../../src/modules/parties/external-lookup/external-lookup.controller.js";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import type { VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { createPartyRouter } from "../../src/modules/parties/party.routes.js";
import type { PartyServiceResolver } from "../../src/modules/parties/party.controller.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M08-10 · conserto A4 — o contrato REST das duas rotas da consulta externa, nascido de teste
// HTTP EXECUTADO (router real + controller real + error handler real; o serviço é um dublê para
// isolar a superfície HTTP). Prende a allowlist da resposta (sem opaqueResult/custo/moeda/tenant) e
// a forma do erro de escopo 403 (RBAC_MATRIX.md:93).
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const unusedPartyResolver: PartyServiceResolver = () => {
  throw new Error("party-service-not-used-in-this-suite");
};

async function httpWith(service: Record<string, unknown>) {
  const resolver = (async () => service) as unknown as ExternalLookupServiceResolver;
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createPartyRouter(unusedPartyResolver, resolver));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const headers = (tenantId: string, userId: string, role = "operator") => ({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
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

test("POST external-owner-lookup 201 devolve SOMENTE a allowlist (sem opaco, custo, moeda ou tenant)", async () => {
  const occurredAt = new Date("2026-12-03T15:00:00.000Z");
  const http = await httpWith({
    async lookupOwner() {
      return {
        id: randomUUID(),
        status: "FOUND",
        source: "fake-registry",
        occurredAt,
        partyId: randomUUID(),
        partyCreated: true,
        contactsAdded: 2,
        application: "OWNER_CREATED",
        remainingToday: 3,
      };
    },
  });
  try {
    const response = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-owner-lookup`), {
      method: "POST",
      headers: http.headers(randomUUID(), randomUUID()),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(body.data).sort(), [
      "application", "contactsAdded", "id", "occurredAt", "ownerSuggestion", "partyCreated", "partyId", "remainingToday", "source", "status",
    ]);
    assert.equal(body.data.occurredAt, "2026-12-03T15:00:00.000Z");
    assert.equal(body.data.ownerSuggestion, null);
    assert.equal(JSON.stringify(body).includes("opaque"), false);
    assert.equal(JSON.stringify(body).includes("unitCost"), false);
  } finally {
    await http.close();
  }
});

test("POST external-owner-lookup 201 expõe a sugestão t1-14 apenas mascarada", async () => {
  const http = await httpWith({
    async lookupOwner() {
      return {
        id: randomUUID(),
        status: "FOUND",
        source: "fake-registry",
        occurredAt: new Date("2026-12-03T15:00:00.000Z"),
        partyId: randomUUID(),
        partyCreated: false,
        contactsAdded: 0,
        application: "SUGGESTION_MISMATCH",
        remainingToday: 1,
        ownerSuggestion: {
          partyId: randomUUID(),
          reason: "IDENTITY_MISMATCH",
          externalDocumentType: "CPF",
          externalDocumentMasked: "********766",
          externalDisplayNameMasked: "O. P. S.",
        },
      };
    },
  });
  try {
    const response = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-owner-lookup`), {
      method: "POST",
      headers: http.headers(randomUUID(), randomUUID()),
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { data: { ownerSuggestion: Record<string, unknown> } };
    assert.deepEqual(Object.keys(body.data.ownerSuggestion).sort(), [
      "externalDisplayNameMasked", "externalDocumentMasked", "externalDocumentType", "partyId", "reason",
    ]);
    assert.equal(body.data.ownerSuggestion.reason, "IDENTITY_MISMATCH");
    assert.equal(body.data.ownerSuggestion.externalDocumentMasked, "********766");
  } finally {
    await http.close();
  }
});

test("POST external-owner-lookup 403 de escopo sai no formato de erro do domínio", async () => {
  const http = await httpWith({
    async lookupOwner() {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    },
  });
  try {
    const response = await fetch(http.url(`/api/v1/impound-processes/${randomUUID()}/external-owner-lookup`), {
      method: "POST",
      headers: http.headers(randomUUID(), randomUUID()),
    });
    assert.equal(response.status, 403);
    const body = (await response.json()) as { error: { code: string; reason: string; message: string } };
    assert.equal(body.error.code, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN");
    assert.equal(body.error.reason, "scope_forbidden");
  } finally {
    await http.close();
  }
});

test("POST external-owner-lookup 503 sanitizado quando o PROVEDOR lança erro estruturado (A01, serviço real)", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId, processId, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const provider: VehicleRegistryProvider = {
    ready: true,
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate() {
      counter.calls += 1;
      if (counter.calls === 1) throw new ExternalLookupError(503, "SYNTHETIC_UPSTREAM_CODE", "synthetic_upstream_reason", "upstream-detail-synthetic");
      return { status: "NOT_FOUND", opaqueResult: {} };
    },
  };
  const actor = { tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
  const service = new ExternalLookupService(repository, provider, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, () => new Date("2026-12-04T15:00:00.000Z"));
  await service.configureDailyLimit(actor, userId, 1);
  const http = await httpWith(service as unknown as Record<string, unknown>);
  try {
    const url = http.url(`/api/v1/impound-processes/${processId}/external-owner-lookup`);
    const headers = http.headers(tenantId, userId);
    const first = await fetch(url, { method: "POST", headers });
    assert.equal(first.status, 503);
    const firstBody = (await first.json()) as { error: { code: string; reason: string; message: string } };
    assert.deepEqual(firstBody.error, {
      code: "EXTERNAL_LOOKUP_UNAVAILABLE",
      reason: "provider_unavailable",
      message: "External lookup is temporarily unavailable.",
    });
    assert.deepEqual(repository.outcomes.map((outcome) => outcome.status), ["FAILED"], "a tentativa fica registrada");
    assert.equal(repository.usageCount(tenantId, userId, "2026-12-04"), 0, "a cota voltou no dia congelado");
    assert.deepEqual([...repository.reservations.values()].map((reservation) => reservation.status), ["RELEASED"]);
    const second = await fetch(url, { method: "POST", headers });
    assert.equal(second.status, 201, "a consulta seguinte não fica bloqueada pela falha anterior");
    const secondBody = (await second.json()) as { data: { status: string } };
    assert.equal(secondBody.data.status, "NOT_FOUND");
    assert.equal(counter.calls, 2, "o provedor foi chamado de novo");
  } finally {
    await http.close();
  }
});

test("PUT external-lookups/limits/:userId devolve {userId, dailyLimit}", async () => {
  const userId = randomUUID();
  const http = await httpWith({
    async configureDailyLimit(_actor: unknown, targetUser: string, value: unknown) {
      assert.equal(targetUser, userId);
      assert.equal(value, 5);
      return { userId: targetUser, dailyLimit: 5 };
    },
  });
  try {
    const response = await fetch(http.url(`/api/v1/parties/external-lookups/limits/${userId}`), {
      method: "PUT",
      // o teto é configurado por administrador (tenant_settings:update), nunca pelo próprio operador
      headers: http.headers(randomUUID(), randomUUID(), "tenant_admin"),
      body: JSON.stringify({ daily_limit: 5 }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { userId: string; dailyLimit: number } };
    assert.deepEqual(body.data, { userId, dailyLimit: 5 });
  } finally {
    await http.close();
  }
});
