import assert from "node:assert/strict";
import test from "node:test";

import { waitForRoleSessionBlockedBy, type PgQueryClient } from "./helpers/pg-barrier.js";

const waiter = { pid: 1587, query: "SELECT ... FOR UPDATE", locktypes: ["tuple"], blocked_by: [1578] };

function clientWithChain(
  chain: ReadonlyMap<number, readonly number[]>,
  rows: readonly (typeof waiter)[] = [waiter],
  expanded: number[] = [],
): PgQueryClient {
  return {
    async $queryRaw(query, ...values) {
      if (query.join("").includes("FROM pg_stat_activity")) {
        assert.deepEqual(values, ["sale_test_role"]);
        return rows;
      }
      assert.match(query.join(""), /SELECT pg_blocking_pids\(/);
      assert.equal(values.length, 1);
      const pid = values[0] as number;
      expanded.push(pid);
      return [{ blocked_by: chain.get(pid) ?? [] }];
    },
  };
}

const waitOptions = {
  roleName: "sale_test_role",
  blockedByPid: 1528,
  locktypes: ["transactionid", "tuple"],
  label: "venda atrás do pagamento",
  timeoutMs: -1, // Exercita um único retrato, antes de qualquer pausa de polling.
} as const;

test("barreira por papel aceita o bloqueador direto", async () => {
  const direct = { ...waiter, blocked_by: [1528] };
  const match = await waitForRoleSessionBlockedBy(clientWithChain(new Map(), [direct]), waitOptions);
  assert.equal(match.pid, direct.pid);
  assert.deepEqual(match.blockedBy, [1528]);
});

test("barreira por papel segue a fila até o bloqueador transitivo exigido", async () => {
  const client = clientWithChain(new Map([[1578, [1599, 1528]]]));
  const match = await waitForRoleSessionBlockedBy(client, waitOptions);
  assert.equal(match.pid, waiter.pid);
  assert.deepEqual(match.blockedBy, [1578]);
});

test("barreira por papel rejeita bloqueio alheio, inclusive com ciclo", async () => {
  const expanded: number[] = [];
  const client = clientWithChain(new Map([[1578, [1600]], [1600, [1578, 1587]]]), [waiter], expanded);
  await assert.rejects(waitForRoleSessionBlockedBy(client, waitOptions), /coreografia: fase não atingida/);
  assert.deepEqual(expanded, [1578, 1600]);
  await assert.rejects(waitForRoleSessionBlockedBy(client, { ...waitOptions, blockedByPid: waiter.pid }), /coreografia: fase não atingida/);
});

test("barreira por papel exige tipo de trava compatível na sessão observada", async () => {
  const wrongLock = { ...waiter, locktypes: ["relation"], blocked_by: [1528] };
  const client = clientWithChain(new Map(), [wrongLock]);
  await assert.rejects(waitForRoleSessionBlockedBy(client, waitOptions), /coreografia: fase não atingida/);
});

test("barreira por papel limita a profundidade da cadeia", async () => {
  const chain = new Map<number, readonly number[]>(Array.from({ length: 20 }, (_, index) => [1700 + index, [1701 + index]]));
  chain.set(1578, [1700]);
  chain.set(1720, [1528]);
  const expanded: number[] = [];
  const client = clientWithChain(chain, [waiter], expanded);
  await assert.rejects(waitForRoleSessionBlockedBy(client, waitOptions), /coreografia: fase não atingida/);
  assert.equal(expanded.length, 15);
});
