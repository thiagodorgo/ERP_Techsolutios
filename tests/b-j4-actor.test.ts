import assert from "node:assert/strict";
import { test } from "node:test";
import { PrismaFinancialSettlementBatchUow } from "../src/modules/financial-entries/financial-settlement-batch-prisma.repository.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const clientActionId = "duplicada";
const collision = { statusCode: 409, reason: "client_action_collision" };

function transaction(events: string[]) {
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray, key: string) => {
      if (sql.join("").includes("pg_advisory_xact_lock")) {
        assert.equal(key, `settlement:${tenantId}:${clientActionId}`);
        events.push("lock");
      }
    },
    financialSettlementBatch: {
      findFirst: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { tenant_id: tenantId, client_action_id: clientActionId });
        events.push("lookup");
        return { actor_user_id: "first" };
      },
      create: async () => assert.fail("escrita após colisão"),
    },
  };
  const prisma = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) };
  return new PrismaFinancialSettlementBatchUow(prisma as unknown as ConstructorParameters<typeof PrismaFinancialSettlementBatchUow>[0]);
}

test("J4 recusa outro ator antes de consultar detalhes", async () => {
  const events: string[] = [];
  await assert.rejects(transaction(events).run(tenantId, (ctx) =>
    ctx.findReplay(tenantId, "second", clientActionId)), collision);
  assert.deepEqual(events, ["lookup"]);
});

test("J4 reconfere a chave depois de adquirir a trava e antes de inserir", async () => {
  const events: string[] = [];
  await assert.rejects(transaction(events).run(tenantId, (ctx) =>
    ctx.createBatch({ tenantId, clientActionId, actorUserId: "second", yardId: "yard",
      requestFingerprint: "fp", status: "settled", direction: "in", currency: "BRL", occurredAt: new Date() })), collision);
  assert.deepEqual(events, ["lock", "lookup"]);
});
