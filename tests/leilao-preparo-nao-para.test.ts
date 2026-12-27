import assert from "node:assert/strict";
import test from "node:test";
import { PrismaAuctionRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { runPauses } from "../scripts/leilao-pausas-antigas.js";

test("T-E03 · preparo Prisma muda o estado sem criar pausa", async () => {
  const writes: unknown[] = [];
  const pauses: unknown[] = [];
  const client = {
    impoundProcess: { update: async (row: unknown) => writes.push(row) },
    impoundDailySuspension: { create: async (row: unknown) => pauses.push(row) },
    $queryRaw: async () => [],
  };
  const repo = new PrismaAuctionRepository(client as never);
  Object.assign(repo, {
    lockProcess: async () => ({ status: "AUCTION_ELIGIBLE" }),
    listAttempts: async () => [],
    readEdictForRound: async () => ({ classification: "CONSERVED", appraisalAmount: "10000.00" }),
    appendEventTx: async () => {},
    listEdicts: async () => [],
  });
  const state = await repo.prepareAuctionAtomic({
    tenantId: "tenant", processId: "process", roundNumber: 1,
    expectedFrom: "AUCTION_ELIGIBLE", occurredAt: new Date(),
  });
  assert.equal(state.status, "AUCTION_PREP");
  assert.deepEqual(writes, [{ where: { id: "process" }, data: { status: "AUCTION_PREP" } }]);
  assert.deepEqual(pauses, []);
});

test("T-E05 · roteiro lista por padrão e aplica apenas com ordem explícita", async () => {
  const tenant = "00000000-0000-4000-8000-000000000001";
  const calls: string[] = [];
  const pauses = [{ id: "pause", started_at: new Date(0) }];
  const tx = {
    $executeRaw: async (query: TemplateStringsArray | { sql: string; values: unknown[] }) => {
      if ("sql" in query) {
        assert.deepEqual(query.values, [tenant]);
        assert.match(query.sql, /SET ended_at = started_at WHERE tenant_id = \?::uuid AND ended_at IS NULL AND reason = 'AUCTION'/);
        calls.push("apply");
        return 2;
      }
      calls.push("context");
      return 1;
    },
    $queryRaw: async (query: { sql: string; values: unknown[] }) => {
      assert.deepEqual(query.values, [tenant]);
      assert.match(query.sql, /WHERE tenant_id = \?::uuid AND ended_at IS NULL AND reason = 'AUCTION'/);
      calls.push("list");
      return pauses;
    },
  };
  const client = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx) };
  await assert.rejects(runPauses(client as never, ["--aplicar"]));
  await assert.rejects(runPauses(client as never, ["--tenant", tenant, "--aplica"]));
  assert.deepEqual(await runPauses(client as never, ["--tenant", tenant]), { mode: "listar", count: 1, pauses });
  assert.deepEqual(calls, ["context", "list"]);
  assert.deepEqual(await runPauses(client as never, ["--tenant", tenant, "--aplicar"]), { mode: "aplicar", count: 2 });
  assert.deepEqual(calls, ["context", "list", "context", "apply"]);
});
