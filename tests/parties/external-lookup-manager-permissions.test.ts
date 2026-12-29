import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { deriveBusinessDate } from "../../src/config/business-time.js";
import { effectiveReachFromRows } from "../../src/modules/core-saas/access-scope/effective-reach.js";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import type { VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalVehicleLookupService } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";
import { createPartyRouter } from "../../src/modules/parties/party.routes.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

type Scope = { scope_type: "ORGANIZATION" | "YARD"; yard_id?: string };

async function harness() {
  const repository = new InMemoryExternalLookupRepository();
  const calls = { owner: 0, vehicle: 0 };
  const scopesByUser = new Map<string, Scope[]>();
  const administrators = new Set<string>();
  const scopes = {
    listByUserForTenant: async (userId: string, _tenantId: string) =>
      scopesByUser.get(userId) ?? [{ scope_type: "ORGANIZATION" as const }],
    readEffectiveReachForTenant: async (userId: string, tenantId: string) => {
      const rows = await scopes.listByUserForTenant(userId, tenantId);
      return effectiveReachFromRows(rows.map((row) => ({ ...row, id: randomUUID() })), administrators.has(userId));
    },
  };
  const provider: VehicleRegistryProvider = {
    ready: true,
    source: "synthetic",
    unitCost: "1.000000",
    vehicleUnitCost: "2.000000",
    currency: "BRL",
    async lookupOwnerByPlate() {
      calls.owner += 1;
      return { status: "NOT_FOUND", opaqueResult: {} };
    },
    async lookupVehicleByPlate() {
      calls.vehicle += 1;
      return { status: "NOT_FOUND" };
    },
  };
  const owner = new ExternalLookupService(repository, provider, scopes);
  const vehicle = new ExternalVehicleLookupService(repository, provider, scopes);
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1",
    createPartyRouter(
      async () => {
        throw new Error("party-service-not-used");
      },
      async () => owner,
      undefined,
      undefined,
      async () => vehicle,
    ),
  );
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const headers = (role: string, tenantId: string, userId: string) => ({
    "content-type": "application/json",
    "x-role": role,
    "x-tenant-id": tenantId,
    "x-user-id": userId,
  });
  const request = (path: string, role: string, tenantId: string, userId: string, method = "GET") =>
    fetch(`${base}${path}`, {
      method,
      headers: headers(role, tenantId, userId),
      ...(method === "POST" && path.endsWith("external-vehicle-lookup")
        ? { body: JSON.stringify({ client_action_id: randomUUID() }) }
        : {}),
    });
  return {
    repository,
    calls,
    scopesByUser,
    administrators,
    request,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("T-13G-01 manager com teto e escopo consulta proprietário e veículo e lê a própria cota", async () => {
  const http = await harness();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  http.repository.seedProcess({ tenantId, processId, plate: "ABC1D23" });
  await http.repository.setDailyLimit(tenantId, userId, 2, userId);
  try {
    assert.equal((await http.request("/parties/external-lookups/me", "manager", tenantId, userId)).status, 200);
    assert.equal((await http.request(`/impound-processes/${processId}/external-owner-lookup`, "manager", tenantId, userId, "POST")).status, 201);
    assert.equal((await http.request(`/impound-processes/${processId}/external-vehicle-lookup`, "manager", tenantId, userId, "POST")).status, 201);
    assert.equal((await http.request(`/impound-processes/${processId}/external-owner-lookups`, "manager", tenantId, userId)).status, 200);
    assert.equal((await http.request(`/impound-processes/${processId}/external-vehicle-lookups`, "manager", tenantId, userId)).status, 200);
    assert.deepEqual(http.calls, { owner: 1, vehicle: 1 });
  } finally {
    await http.close();
  }
});

test("T-06B-01 GET herda o alcance efetivo do dossiê e POST mantém o recorte da porta de consulta", async () => {
  const http = await harness();
  const tenantId = randomUUID();
  const processId = randomUUID();
  const managerId = randomUUID();
  const adminId = randomUUID();
  const processPath = `/impound-processes/${processId}`;

  try {
    http.repository.seedProcess({ tenantId, processId, yardId: randomUUID(), plate: "ABC1D23" });
    http.administrators.add(adminId);
    http.scopesByUser.set(adminId, []);
    await http.repository.setDailyLimit(tenantId, managerId, 1, managerId);

    const created = await http.request(`${processPath}/external-vehicle-lookup`, "manager", tenantId, managerId, "POST");
    assert.equal(created.status, 201);
    const { data: { id } } = await created.json() as { data: { id: string } };

    const history = await http.request(`${processPath}/external-vehicle-lookups`, "tenant_admin", tenantId, adminId);
    assert.equal(history.status, 200);
    const { data: { items } } = await history.json() as { data: { items: { id: string; unitCost: string }[] } };
    assert.deepEqual(items.map(({ id, unitCost }) => ({ id, unitCost })), [{ id, unitCost: "2.000000" }]);

    const lookup = await http.request(`${processPath}/external-vehicle-lookup`, "tenant_admin", tenantId, adminId, "POST");
    assert.equal(lookup.status, 403);
    assert.equal((await lookup.json() as { error: { reason: string } }).error.reason, "scope_forbidden");
    assert.deepEqual(http.calls, { owner: 0, vehicle: 1 });
  } finally {
    await http.close();
  }
});

test("T-06B-01 histórico HTTP projeta custo por permissão e respeita organização e pátio", async () => {
  const http = await harness();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const processId = randomUUID();
  const managerId = randomUUID();
  const readerId = randomUUID();
  const otherYardReaderId = randomUUID();
  const otherTenantId = randomUUID();
  const otherTenantReaderId = randomUUID();
  const historyPath = `/impound-processes/${processId}/external-vehicle-lookups`;

  try {
    http.repository.seedProcess({ tenantId, processId, yardId, plate: "ABC1D23" });
    http.scopesByUser.set(readerId, [{ scope_type: "YARD", yard_id: yardId }]);
    http.scopesByUser.set(otherYardReaderId, [{ scope_type: "YARD", yard_id: randomUUID() }]);
    await http.repository.setDailyLimit(tenantId, managerId, 1, managerId);

    const post = await http.request(`/impound-processes/${processId}/external-vehicle-lookup`, "manager", tenantId, managerId, "POST");
    assert.equal(post.status, 201);
    const { data: { id, occurredAt } } = await post.json() as { data: { id: string; occurredAt: string } };

    const manager = await http.request(historyPath, "manager", tenantId, managerId);
    assert.equal(manager.status, 200);
    const { data: managerHistory } = await manager.json() as { data: { items: Record<string, unknown>[] } };
    assert.equal(managerHistory.items.length, 1);
    assert.equal(managerHistory.items[0]!.id, id);
    assert.equal(managerHistory.items[0]!.unitCost, "2.000000");
    assert.equal(managerHistory.items[0]!.currency, "BRL");

    const reader = await http.request(historyPath, "auditor", tenantId, readerId);
    assert.equal(reader.status, 200);
    assert.equal(reader.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await reader.json(), {
      data: { items: [{ id, occurredAt, observedAt: null, source: "synthetic" }], nextCursor: null },
    });

    const otherYard = await http.request(historyPath, "auditor", tenantId, otherYardReaderId);
    assert.equal(otherYard.status, 403);
    assert.equal((await otherYard.json() as { error: { reason: string } }).error.reason, "scope_forbidden");

    const otherTenant = await http.request(historyPath, "auditor", otherTenantId, otherTenantReaderId);
    assert.equal(otherTenant.status, 404);
    assert.equal((await otherTenant.json() as { error: { reason: string } }).error.reason, "not_found");
    assert.deepEqual(http.calls, { owner: 0, vehicle: 1 });
  } finally {
    await http.close();
  }
});

test("T-13G-02 cada papel que já tinha a chave segue autorizado nas duas consultas", async () => {
  const http = await harness();
  try {
    for (const role of ["super_admin", "platform_admin", "tenant_admin", "operator", "legacy_yard_operator", "legacy_yard_supervisor"]) {
      const tenantId = randomUUID();
      const userId = randomUUID();
      const processId = randomUUID();
      http.repository.seedProcess({ tenantId, processId, plate: "ABC1D23" });
      await http.repository.setDailyLimit(tenantId, userId, 2, userId);
      assert.notEqual((await http.request(`/impound-processes/${processId}/external-owner-lookup`, role, tenantId, userId, "POST")).status, 403, role);
      assert.notEqual((await http.request(`/impound-processes/${processId}/external-vehicle-lookup`, role, tenantId, userId, "POST")).status, 403, role);
    }
  } finally {
    await http.close();
  }
});

test("T-13G-03 papéis sem a chave recebem 403 nas quatro rotas de consulta e o provedor fica em zero", async () => {
  const http = await harness();
  try {
    for (const role of ["finance", "inventory", "field_technician", "auditor", "support"]) {
      const tenantId = randomUUID();
      const userId = randomUUID();
      const processId = randomUUID();
      http.repository.seedProcess({ tenantId, processId, plate: "ABC1D23" });
      const routes = [
        ["/parties/external-lookups/me", "GET"],
        [`/impound-processes/${processId}/external-owner-lookup`, "POST"],
        [`/impound-processes/${processId}/external-owner-lookups`, "GET"],
        [`/impound-processes/${processId}/external-vehicle-lookup`, "POST"],
      ] as const;
      for (const [path, method] of routes) {
        assert.equal((await http.request(path, role, tenantId, userId, method)).status, 403, `${role} ${method} ${path}`);
      }
    }
    assert.deepEqual(http.calls, { owner: 0, vehicle: 0 });
    assert.equal(http.repository.reservations.size, 0);
  } finally {
    await http.close();
  }
});

test("T-13G-04 manager sem teto 403, teto 2 esgota com uma consulta de cada tipo, fora do escopo 403, outra organização 404, recusas não consomem", async () => {
  const http = await harness();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  http.repository.seedProcess({ tenantId, processId, plate: "ABC1D23" });
  try {
    const withoutLimit = await http.request(`/impound-processes/${processId}/external-owner-lookup`, "manager", tenantId, userId, "POST");
    assert.equal(withoutLimit.status, 403);
    assert.equal((await withoutLimit.json() as { error: { reason: string } }).error.reason, "daily_limit_not_configured");
    assert.equal(http.repository.reservations.size, 0);

    await http.repository.setDailyLimit(tenantId, userId, 2, userId);
    assert.equal((await http.request(`/impound-processes/${processId}/external-owner-lookup`, "manager", tenantId, userId, "POST")).status, 201);
    assert.equal((await http.request(`/impound-processes/${processId}/external-vehicle-lookup`, "manager", tenantId, userId, "POST")).status, 201);
    const exhausted = await http.request(`/impound-processes/${processId}/external-vehicle-lookup`, "manager", tenantId, userId, "POST");
    assert.equal(exhausted.status, 429);
    assert.equal((await exhausted.json() as { error: { reason: string } }).error.reason, "daily_limit_reached");
    assert.equal(http.repository.usageCount(tenantId, userId, deriveBusinessDate(new Date())), 2);
    const acceptedReservations = http.repository.reservations.size;

    const scopedUser = randomUUID();
    const scopedProcess = randomUUID();
    http.scopesByUser.set(scopedUser, [{ scope_type: "YARD", yard_id: randomUUID() }]);
    http.repository.seedProcess({ tenantId, processId: scopedProcess, plate: "ABC1D23", yardId: randomUUID() });
    await http.repository.setDailyLimit(tenantId, scopedUser, 1, scopedUser);
    const outsideScope = await http.request(`/impound-processes/${scopedProcess}/external-owner-lookup`, "manager", tenantId, scopedUser, "POST");
    assert.equal(outsideScope.status, 403);
    assert.equal((await outsideScope.json() as { error: { reason: string } }).error.reason, "scope_forbidden");
    assert.equal(http.repository.reservations.size, acceptedReservations);

    const foreignProcess = randomUUID();
    http.repository.seedProcess({ tenantId: randomUUID(), processId: foreignProcess, plate: "ABC1D23" });
    const otherOrganization = await http.request(`/impound-processes/${foreignProcess}/external-owner-lookup`, "manager", tenantId, scopedUser, "POST");
    assert.equal(otherOrganization.status, 404);
    assert.equal((await otherOrganization.json() as { error: { reason: string } }).error.reason, "not_found");
    assert.equal(http.repository.reservations.size, acceptedReservations);
  } finally {
    await http.close();
  }
});
