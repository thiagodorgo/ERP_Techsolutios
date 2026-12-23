import assert from "node:assert/strict";
import test from "node:test";

import { HARNESS_DDL_LOCK_TIMEOUT_MS, runHarnessDdlTx, type HarnessDdlClient } from "./helpers/pg-barrier.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-09H — contrato do arnês TRANSACIONAL `runHarnessDdlTx`, provado SEM banco.
//
// O drill da migração da apresentação precisa de um corpo ATÔMICO (DROP TABLE + replay + falha injetada numa
// transação só): o `runHarnessDdl` original roda uma sentença por transação e commitaria o DROP no meio. A variante
// transacional aplica o mesmo `SET LOCAL lock_timeout` (55P03 rápido em vez de fila de trava) e a mesma repetição em
// 55P03/40P01, retentando o corpo INTEIRO. Estes casos fake fixam o contrato sem depender de Postgres — o efeito real
// do arnês (nunca ficar na fila de trava) já é provado por tests/b-o6r-09-harness-ddl-db.test.ts contra um banco.
// -----------------------------------------------------------------------------------------------

type HarnessTx = { $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number> };

function p2010(originalCode: string): { code: string; meta: { driverAdapterError: { cause: { originalCode: string } } } } {
  return { code: "P2010", meta: { driverAdapterError: { cause: { originalCode } } } };
}

test("runHarnessDdlTx: SET LOCAL lock_timeout vem antes do corpo e o resultado atravessa", async () => {
  const calls: string[] = [];
  const client: HarnessDdlClient = {
    async $transaction<T>(fn: (tx: HarnessTx) => Promise<T>): Promise<T> {
      return fn({
        $executeRawUnsafe: async (sql: string) => {
          calls.push(sql);
          return 1;
        },
      });
    },
  };

  const result = await runHarnessDdlTx(client, async (tx) => {
    await tx.$executeRawUnsafe("DROP TABLE x");
    return "ok";
  });

  assert.equal(result, "ok");
  assert.equal(calls[0], `SET LOCAL lock_timeout = '${HARNESS_DDL_LOCK_TIMEOUT_MS}ms'`);
  assert.deepEqual(calls.slice(1), ["DROP TABLE x"]);
});

test("runHarnessDdlTx: repete em 55P03 e 40P01 e para quando o corpo completa", async () => {
  let attempts = 0;
  const client: HarnessDdlClient = {
    async $transaction<T>(fn: (tx: HarnessTx) => Promise<T>): Promise<T> {
      attempts += 1;
      if (attempts === 1) throw p2010("55P03");
      if (attempts === 2) throw p2010("40P01");
      return fn({ $executeRawUnsafe: async () => 1 });
    },
  };

  const result = await runHarnessDdlTx(client, async () => "ok");

  assert.equal(result, "ok");
  assert.equal(attempts, 3);
});

test("runHarnessDdlTx: erro não retryável (42P01) atravessa sem repetir", async () => {
  let attempts = 0;
  const client: HarnessDdlClient = {
    async $transaction<T>(_fn: (tx: HarnessTx) => Promise<T>): Promise<T> {
      attempts += 1;
      throw p2010("42P01");
    },
  };

  await assert.rejects(
    () => runHarnessDdlTx(client, async () => undefined),
    (error: unknown) => {
      const code = (error as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } }).meta?.driverAdapterError?.cause?.originalCode;
      return code === "42P01";
    },
  );
  assert.equal(attempts, 1);
});

test("runHarnessDdlTx: esgotamento lança 'DDL do arnês não obteve a trava' sem virar skip", async () => {
  let attempts = 0;
  const client: HarnessDdlClient = {
    async $transaction<T>(_fn: (tx: HarnessTx) => Promise<T>): Promise<T> {
      attempts += 1;
      throw p2010("55P03");
    },
  };

  await assert.rejects(
    () => runHarnessDdlTx(client, async () => undefined, { maxTotalMs: 50 }),
    (error: unknown) => {
      assert.match(String((error as Error)?.message ?? error), /^DDL do arnês não obteve a trava/);
      return true;
    },
  );
  assert.ok(attempts >= 1);
});
