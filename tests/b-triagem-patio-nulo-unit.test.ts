import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { AuthorityRemovalTriageService } from "../src/modules/authority/authority-removal-triage.service.js";

test("triagem recusa retirar pátio de quem não tem empresa inteira sem escrever", async () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const row = { id: "pedido", plate: "ABC1D23", updatedAt: now, status: "OPEN", mergedIntoId: null, workOrderId: null, yardId: "patio" };
  const writes: string[] = [];
  const tx = {
    auditLog: { create: async () => ({}) },
    userAccessScope: { findMany: async () => [{ id: "scope", scope_type: "YARD", yard_id: "patio", branch_id: null, team_id: null, jurisdiction_profile_id: null }] },
    $executeRaw: async (sql: TemplateStringsArray) => { const text = sql.join("?"); if (!text.includes("set_config") && !text.includes("pg_advisory")) writes.push(text); return 1; },
    $queryRaw: async (sql: TemplateStringsArray) => {
      const text = sql.join("?");
      if (text.includes('SELECT id, plate, updated_at')) return [row];
      if (text.includes('AND (id = ANY')) return [{ id: row.id }];
      if (text.includes('r.credential_id AS')) return [row];
      if (text.includes('FROM yards')) return [{ id: "patio" }];
      if (text.includes('FROM users')) return [{ id: "operador" }];
      return [];
    },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const service = new AuthorityRemovalTriageService(client);
  await assert.rejects(service.triage({ tenantId: "org", userId: "operador", canReceive: true, canReadPersonal: false }, "pedido", { expectedUpdatedAt: now, yardId: null }, async () => undefined), (e: any) => e.statusCode === 403 && Boolean(e.reason));
  assert.deepEqual(writes, []);
});
