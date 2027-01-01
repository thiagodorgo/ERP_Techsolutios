import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { PrismaCostCenterRepository } from "../src/modules/registry/financial-classifications/financial-classifications-prisma.repository.js";

test("P-707 C1-01: provisionamento registra a criação com autor e sem nome do cadastro", async () => {
  for (const createdBy of [randomUUID(), undefined]) {
    const tenantId = randomUUID();
    const id = randomUUID();
    const writes: Record<string, any>[] = [];
    const now = new Date("2026-12-01T12:00:00Z");
    const client = {
      costCenter: { create: async ({ data }: { data: Record<string, unknown> }) => ({
        ...data, id, description: null, created_at: now, updated_at: now,
      }) },
      auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => {
        writes.push(data);
        return { ...data, id: randomUUID(), created_at: now };
      } },
    } as unknown as PrismaClient;
    const result = await new PrismaCostCenterRepository(client).provision({
      tenantId, name: "Administrativo", systemKey: "administrativo", createdBy,
    });
    assert.equal(result.id, id);
    assert.equal(writes.length, 1);
    const audit = writes[0]!;
    assert.deepEqual([audit.tenant_id, audit.actor_user_id, audit.action, audit.entity, audit.entity_id],
      [tenantId, createdBy ?? null, "cost_center.created", "cost_center", id]);
    assert.equal(audit.metadata.actorType, createdBy ? "user" : "system");
    assert.equal(audit.metadata.provisioned, true);
    assert.equal(JSON.stringify(audit.metadata).includes("Administrativo"), false);
  }
});

test("P-707 C1-01: erro de auditoria sobe para desfazer a transação do provisionamento", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const client = {
    costCenter: { create: async ({ data }: { data: Record<string, unknown> }) => ({
      ...data, id: randomUUID(), description: null, created_at: now, updated_at: now,
    }) },
    auditLog: { create: async () => { throw new Error("provision-audit-failed"); } },
  } as unknown as PrismaClient;
  await assert.rejects(() => new PrismaCostCenterRepository(client).provision({
    tenantId: randomUUID(), name: "Administrativo", systemKey: "administrativo",
  }), /provision-audit-failed/);
});
