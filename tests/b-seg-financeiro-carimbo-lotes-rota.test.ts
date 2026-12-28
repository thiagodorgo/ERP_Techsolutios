import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import express from "express";

import { createFinancialYardStampRouter } from "../src/modules/financial-yard-stamps/index.js";
import { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";
import { FinancialYardStampService } from "../src/modules/financial-yard-stamps/financial-yard-stamp.service.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

const titles = "financial_titles:update";
const entries = "financial_entries:update";
const tenantId = randomUUID();
const otherTenantId = randomUUID();
const yardId = randomUUID();
const actorId = randomUUID();
const restrictedId = randomUUID();
const appliedAt = new Date("2026-12-21T11:00:00.000Z");

type Batch = {
  tenant_id: string;
  id: string;
  status: string;
  applied_at: Date;
  applied_by: string;
  mode: string;
  manual_reason: string | null;
  client_action_id?: string;
  draft_receipt?: unknown;
};

function batch(tenant: string, id: string, status: string, date = appliedAt): Batch {
  return { tenant_id: tenant, id, status, applied_at: date, applied_by: actorId, mode: "manual", manual_reason: null };
}

test("T-CB-F2-ROTA · listagem HTTP do histórico sem banco", async (t) => {
  const [first, second, undone, draft, foreign] = Array.from({ length: 5 }, () => randomUUID()).sort();
  const batches = [
    batch(tenantId, second, "applied"),
    batch(tenantId, first, "applied"),
    batch(tenantId, undone, "undone", new Date("2026-12-20T11:00:00.000Z")),
    batch(tenantId, draft, "draft"),
    batch(otherTenantId, foreign, "applied"),
  ];
  const auditMetadata: unknown[] = [];
  const steps: string[] = [];
  const selectBatches = (where: { tenant_id: string; status: { in: string[] } }) =>
    batches.filter((row) => row.tenant_id === where.tenant_id && where.status.in.includes(row.status));
  const tx = {
    $executeRaw: async () => 0,
    userAccessScope: {
      findMany: async ({ where }: { where: { tenant_id: string; user_id: string } }) => {
        steps.push("scope");
        assert.equal(where.tenant_id, tenantId);
        return where.user_id === restrictedId
          ? [{ id: restrictedId, scope_type: "YARD", yard_id: yardId }]
          : [{ id: actorId, scope_type: "ORGANIZATION" }];
      },
    },
    auditLog: {
      create: async ({ data }: { data: { metadata: unknown } }) => { auditMetadata.push(data.metadata); },
    },
    financialYardStampBatch: {
      create: async ({ data }: { data: Omit<Batch, "id"> }) => {
        const row = { ...data, id: randomUUID() };
        batches.push(row);
        return row;
      },
      findFirst: async ({ where }: { where: { tenant_id: string; id?: string; client_action_id?: string } }) =>
        batches.find((row) => row.tenant_id === where.tenant_id
          && (where.id !== undefined ? row.id === where.id : row.client_action_id === where.client_action_id)) ?? null,
      findMany: async ({ where, skip, take, orderBy }: {
        where: Parameters<typeof selectBatches>[0];
        skip: number;
        take: number;
        orderBy: unknown;
      }) => {
        steps.push("list");
        assert.deepEqual(orderBy, [{ applied_at: { sort: "desc", nulls: "last" } }, { id: "asc" }]);
        return selectBatches(where)
          .sort((a, b) => b.applied_at.getTime() - a.applied_at.getTime() || a.id.localeCompare(b.id))
          .slice(skip, skip + take);
      },
      count: async ({ where }: { where: Parameters<typeof selectBatches>[0] }) => selectBatches(where).length,
    },
    financialYardStampItem: {
      findMany: async () => [],
      groupBy: async ({ where }: { where: { tenant_id: string; batch_id: { in: string[] }; status: { in: string[] } } }) => {
        assert.equal(where.tenant_id, tenantId);
        assert.deepEqual(where.status.in, ["applied", "undone", "kept"]);
        return where.batch_id.in.includes(first)
          ? [
            { batch_id: first, proposed_yard_id: yardId, _count: { _all: 2 } },
            { batch_id: first, proposed_yard_id: null, _count: { _all: 1 } },
          ]
          : [];
      },
    },
  };
  const prisma = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const service = new FinancialYardStampService(new FinancialYardStampPrismaRepository(prisma));
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createFinancialYardStampRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => closeServer(server));
  const url = (await getBaseUrl(server)) + "/api/v1/financial-yard-stamps/batches";

  async function get(query = "", userId = actorId, permissions = [titles, entries]) {
    const response = await fetch(url + query, {
      headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "tenant_admin", "x-permissions": permissions.join(",") },
    });
    return { status: response.status, body: await response.text() };
  }

  for (const permission of [titles, entries]) {
    await t.test(`403 com apenas ${permission}`, async () => {
      steps.length = 0;
      const { status, body } = await get("", actorId, [permission]);
      assert.equal(status, 403, body);
      assert.equal(JSON.parse(body).error.reason, "permission_required");
      assert.deepEqual(steps, []);
    });
  }

  await t.test("403 com as duas permissões e alcance de um único pátio", async () => {
    steps.length = 0;
    const { status, body } = await get("", restrictedId);
    assert.equal(status, 403, body);
    assert.equal(JSON.parse(body).error.reason, "organization_scope_required");
    assert.deepEqual(steps, ["scope"]);
  });

  await t.test("tenant do ator, contagens, situação e páginas sem repetição", async () => {
    steps.length = 0;
    const initial = await get(`?tenantId=${otherTenantId}&offset=0&limit=1`);
    assert.equal(initial.status, 200, initial.body);
    assert.deepEqual(JSON.parse(initial.body), {
      data: {
        total: 3,
        items: [{
          id: first, mode: "manual", status: "applied", appliedAt: appliedAt.toISOString(), appliedBy: actorId,
          manualReason: null, countsByYard: [{ yardId, count: 2 }, { yardId: null, count: 1 }],
        }],
      },
    });
    const next = await get("?offset=1&limit=2");
    assert.equal(next.status, 200, next.body);
    const { data } = JSON.parse(next.body);
    assert.equal(data.total, 3);
    assert.deepEqual(data.items.map(({ id, status }: Pick<Batch, "id" | "status">) => ({ id, status })), [
      { id: second, status: "applied" },
      { id: undone, status: "undone" },
    ]);
    const empty = await get("?offset=3&limit=2");
    assert.equal(empty.status, 200, empty.body);
    assert.deepEqual(JSON.parse(empty.body), { data: { total: 3, items: [] } });
    assert.deepEqual(steps, ["scope", "list", "scope", "list", "scope", "list"]);
  });

  await t.test("400 em página inválida sem consulta de lotes", async () => {
    steps.length = 0;
    for (const query of ["?limit=0", "?offset=-1", "?limit=1&limit=2", "?offset=1.5"]) {
      const { status, body } = await get(query);
      assert.equal(status, 400, body);
      assert.equal(JSON.parse(body).error.reason, "invalid_batch_pagination");
    }
    assert.ok(!steps.includes("list"));
  });

  await t.test("T-MOTIVO-01 · valida texto antes de gravar e lê o motivo no lote e no histórico", async () => {
    const post = async (body: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId,
          "x-role": "tenant_admin", "x-permissions": [titles, entries].join(","),
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const before = batches.length;
    for (const invalid of [undefined, 123, "   ", "curta", "x".repeat(1001), "texto longo\u0085", "\n texto comprido"]) {
      const reply = await post({ mode: "manual", manual_reason: invalid });
      assert.equal(reply.status, 422, JSON.stringify(reply.body));
      assert.equal(reply.body.error.reason, "manual_reason_required");
    }
    assert.equal(batches.length, before);
    assert.deepEqual(auditMetadata, []);

    const reason = "Conferência de documentos do pátio";
    const request = { mode: "manual", manual_reason: `  ${reason}  `, client_action_id: randomUUID(), records: [] };
    const created = await post(request);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const detail = await get(`/${created.body.data.batchId}`);
    assert.equal(detail.status, 200, detail.body);
    assert.equal(JSON.parse(detail.body).data.manualReason, reason);

    const row = batches.at(-1)!;
    assert.equal(row.mode, "manual");
    row.status = "applied";
    row.applied_at = appliedAt;
    const history = await get();
    assert.equal(JSON.parse(history.body).data.items.find((item: Batch) => item.id === row.id).manualReason, reason);

    assert.deepEqual(await post({ ...request, manual_reason: reason }), created);
    for (const changed of [{ manual_reason: "Motivo diferente para o lote" }, { records: [{ record_id: randomUUID() }] }]) {
      const conflict = await post({ ...request, ...changed });
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
      assert.equal(conflict.body.error.reason, "idempotency_conflict");
    }
    assert.equal(batches.length, before + 1);
    assert.deepEqual(auditMetadata, [{ has_manual_reason: true }]);
  });
});
