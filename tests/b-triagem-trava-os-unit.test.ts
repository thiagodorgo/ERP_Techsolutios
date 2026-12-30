import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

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
