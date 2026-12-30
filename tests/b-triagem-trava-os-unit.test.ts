import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { parseRemovalRequest } from "../src/modules/authority/authority-removal.validators.js";
import { AuthorityRemovalTriageService } from "../src/modules/authority/authority-removal-triage.service.js";

test("aceite serializa numeração de OS por organização antes de ler pedido", async () => {
  const events: Array<{ sql: string; values: unknown[] }> = [];
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => { events.push({ sql: sql.join("?"), values }); return 1; },
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => { events.push({ sql: sql.join("?"), values }); return []; },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const service = new AuthorityRemovalTriageService(client);
  const run = async (tenantId: string) => {
    const before = events.length;
    await assert.rejects(service.receive({ tenantId, userId: "operador", canReceive: true, canReadPersonal: false }, "ausente"));
    return events.slice(before);
  };
  const a = await run("org-a");
  const a2 = await run("org-a");
  const b = await run("org-b");
  for (const calls of [a, a2, b]) {
    assert.match(calls[0]!.sql, /set_config/);
    assert.match(calls[1]!.sql, /pg_advisory_xact_lock/);
    assert.match(calls[2]!.sql, /SELECT id, plate/);
  }
  assert.equal(a[1]!.values[0], a2[1]!.values[0]);
  assert.notEqual(a[1]!.values[0], b[1]!.values[0]);
});

test("aceite exige a revisão mesmo quando os dados ainda estão incompletos", async () => {
  const row = {
    id: "pedido",
    plate: null,
    status: "OPEN",
    mergedIntoId: null,
    workOrderId: null,
    yardId: null,
    serviceCatalogId: null,
    ownerName: null,
    vehicleModel: null,
    vehicleColor: null,
    updatedAt: new Date("2026-12-30T12:00:00.000Z"),
  };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => {
      const query = sql.join("?");
      if (query.includes("FROM authority_removal_requests")) return [row];
      if (query.includes("FROM users")) return [{ id: "operador" }];
      return [];
    },
    userAccessScope: { findMany: async () => [{ id: "alcance", scope_type: "ORGANIZATION" }] },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const service = new AuthorityRemovalTriageService(client);
  await assert.rejects(
    service.receive({ tenantId: "org", userId: "operador", canReceive: true, canReadPersonal: false }, row.id),
    { reason: "expected_updated_at_required" },
  );
});

test("triagem: o aceite recusa campos invisíveis, inclusive quando só falta o local", async (t) => {
  const count = t.mock.fn(async () => 0);
  const invisible = "\u200B\u007F\u3164";
  const row = {
    id: "pedido",
    plate: invisible,
    status: "OPEN",
    mergedIntoId: null,
    workOrderId: null,
    yardId: "patio",
    serviceCatalogId: "remocao",
    address: invisible,
    locationNote: invisible,
    latitude: null,
    longitude: null,
    ownerName: invisible,
    vehicleModel: invisible,
    vehicleColor: invisible,
    updatedAt: new Date("2026-12-30T12:00:00.000Z"),
  };
  const tx = {
    workOrder: { count },
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => {
      const query = sql.join("?");
      if (query.includes("FROM authority_removal_requests") && !query.includes("AND r.plate")) return [row];
      if (query.includes("FROM users")) return [{ id: "operador" }];
      if (query.includes("FROM yards")) return [{ id: row.yardId }];
      if (query.includes("FROM service_catalog")) return [{ id: row.serviceCatalogId }];
      return [];
    },
    userAccessScope: { findMany: async () => [{ id: "alcance", scope_type: "ORGANIZATION" }] },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const service = new AuthorityRemovalTriageService(client);

  await assert.rejects(
    service.receive({ tenantId: "org", userId: "operador", canReceive: true, canReadPersonal: false }, row.id, row.updatedAt),
    {
      statusCode: 422,
      reason: "triage_incomplete",
      details: { pendingFields: ["owner_name", "plate", "vehicle_model", "vehicle_color", "location"] },
    },
  );
  Object.assign(row, { plate: "ABC1D23", ownerName: "João", vehicleModel: "Coupé", vehicleColor: "🩶" });
  await assert.rejects(
    service.receive({ tenantId: "org", userId: "operador", canReceive: true, canReadPersonal: false }, row.id, row.updatedAt),
    { statusCode: 422, reason: "triage_incomplete", details: { pendingFields: ["location"] } },
  );
  assert.equal(count.mock.callCount(), 0);
});

test("pedido da autoridade conserva o relato e trata os campos invisíveis como ausentes", () => {
  const invisible = "\u200B\u007F\u3164";
  const parsed = parseRemovalRequest({
    ownerName: invisible,
    plate: invisible,
    vehicle: { model: invisible, color: invisible },
    location: invisible,
  });
  assert.deepEqual(
    [parsed.ownerName, parsed.plate, parsed.vehicleModel, parsed.vehicleColor, parsed.address, parsed.locationNote],
    Array(6).fill(undefined),
  );
  assert.equal(parsed.rawInput?.fields.ownerName, invisible);

  const visible = parseRemovalRequest({
    ownerName: "João",
    plate: "ABC1D23",
    vehicle: { model: "Coupé", color: "🩶" },
    location: "Praça São João",
  });
  assert.deepEqual(
    [visible.ownerName, visible.plate, visible.vehicleModel, visible.vehicleColor, visible.address],
    ["João", "ABC1D23", "Coupé", "🩶", "Praça São João"],
  );
});
