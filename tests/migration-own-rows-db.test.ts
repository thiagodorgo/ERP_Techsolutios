import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import pg from "pg";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { reapplyOwnRows } from "./helpers/migration-own-rows.js";

const input = { grants: {}, scope: "global", statements: [] } as const;
type Tx = Prisma.TransactionClient;

function intercept(db: PrismaClient, wrap: (tx: Tx) => Tx): PrismaClient {
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (run: (tx: Tx) => Promise<unknown>, options: { isolationLevel?: Prisma.TransactionIsolationLevel }) =>
        target.$transaction((tx) => run(wrap(tx)), options);
    },
  });
}

test("own rows: duas conexões forçam o nó roles/permissions antes da fotografia, 20 rodadas", { timeout: 120_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "exige banco descartável migrado");
  const db = createPrismaClient(process.env.DATABASE_URL, { max: 1 });
  const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await other.connect();
  try {
    for (let round = 1; round <= 20; round++) {
      await t.test(`rodada ${round}`, async () => {
        let attempts = 0;
        let snapshots = 0;
        let deadlocks = 0;
        let signalReady!: (pid: number) => void;
        const ready = new Promise<number>((resolve) => { signalReady = resolve; });
        const subject = intercept(db, (tx) => new Proxy(tx, {
          get(target, key, receiver) {
            if (key === "$queryRawUnsafe") return (...args: Parameters<Tx["$queryRawUnsafe"]>) => {
              snapshots++;
              return target.$queryRawUnsafe(...args);
            };
            if (key !== "$executeRaw") return Reflect.get(target, key, receiver);
            return async (...args: Parameters<Tx["$executeRaw"]>) => {
              attempts++;
              if (attempts === 1) {
                // Expõe a primeira aquisição do LOCK composto; a outra conexão já segura roles.
                await target.$executeRawUnsafe("SET LOCAL deadlock_timeout = '20ms'");
                const [{ pid }] = (await target.$queryRawUnsafe<Array<{ pid: number }>>("SELECT pg_backend_pid() AS pid")) as [{ pid: number }];
                await target.$executeRawUnsafe("LOCK TABLE permissions IN SHARE ROW EXCLUSIVE MODE");
                signalReady(pid);
              }
              try {
                return await target.$executeRaw(...args);
              } catch (error) {
                deadlocks++;
                assert.equal(snapshots, 0, "a vítima ainda não leu nenhuma fotografia");
                throw error;
              }
            };
          },
        }));

        await other.query("BEGIN");
        await other.query("SET LOCAL deadlock_timeout = '10s'");
        await other.query("SET LOCAL statement_timeout = '5s'");
        await other.query("LOCK TABLE roles IN SHARE ROW EXCLUSIVE MODE");
        const result = reapplyOwnRows(subject, input).then(
          (report) => ({ report, error: undefined }), (error: unknown) => ({ report: undefined, error }),
        );
        try {
          const pid = await Promise.race([ready, result.then(() => { throw new Error("ajudante terminou antes da barreira"); })]);
          const deadline = performance.now() + 2_000;
          let waiting = false;
          do {
            const state = await other.query<{ waiting: boolean }>(
              "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = $1 AND relation = 'roles'::regclass AND NOT granted) AS waiting", [pid],
            );
            waiting = state.rows[0]!.waiting;
          } while (!waiting && performance.now() < deadline);
          assert.ok(waiting, "barreira: o ajudante segura permissions e espera roles");
          // Completa o ciclo. Só o ajudante detecta o nó primeiro (20ms contra 10s).
          await other.query("LOCK TABLE permissions IN SHARE ROW EXCLUSIVE MODE");
        } finally {
          await other.query("ROLLBACK");
        }
        const outcome = await result;
        assert.ifError(outcome.error);
        assert.deepEqual(outcome.report, { before: [], after: [], lost: [], unexpected: [] });
        assert.equal(deadlocks, 1);
        assert.equal(attempts, 2, "uma transação nova depois do 40P01 da trava");
        assert.equal(snapshots, 3, "somente antes, papéis e depois da tentativa que adquiriu a trava");
        t.diagnostic(`rodada ${round}: nó real, 1 vítima antes da fotografia, 2 tentativas, relatório limpo`);
      });
    }
  } finally {
    await other.end();
    await db.$disconnect();
  }
});

test("own rows: limita a três aquisições e não repete erro de arranjo, fotografia ou migração", async () => {
  assert.ok(process.env.DATABASE_URL, "exige banco descartável migrado");
  const db = createPrismaClient(process.env.DATABASE_URL, { max: 1 });
  try {
    const errors = [
      { code: "40P01" },
      { code: "P2010", meta: { code: "40P01" } },
      { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } },
    ];
    for (const error of errors) {
      let attempts = 0;
      const subject = intercept(db, (tx) => new Proxy(tx, {
        get(target, key, receiver) {
          if (key === "$executeRaw") return async () => { attempts++; throw error; };
          return Reflect.get(target, key, receiver);
        },
      }));
      await assert.rejects(reapplyOwnRows(subject, input), (caught) => caught === error);
      assert.equal(attempts, 3, "40P01 persistente devolve o erro original ao esgotar o limite");
    }
    for (const phase of ["lock-other", "arrange", "snapshot", "body"] as const) {
      let attempts = 0;
      const error = { code: phase === "lock-other" ? "55P03" : "40P01" };
      const subject = intercept(db, (tx) => new Proxy(tx, {
        get(target, key, receiver) {
          if (key === "$executeRaw") return async (...args: Parameters<Tx["$executeRaw"]>) => {
            attempts++;
            if (phase === "lock-other") throw error;
            return target.$executeRaw(...args);
          };
          if (key === "$queryRawUnsafe" && phase === "snapshot") return async () => { throw error; };
          if (key === "$executeRawUnsafe") return async () => { throw error; };
          return Reflect.get(target, key, receiver);
        },
      }));
      await assert.rejects(reapplyOwnRows(subject, {
        ...input,
        ...(phase === "arrange" ? { arrange: ["SELECT 1"] } : { statements: ["SELECT 1"] }),
      }), (caught) => caught === error);
      assert.equal(attempts, 1, phase);
    }
    for (const phase of ["arrange", "body"] as const) {
      let attempts = 0;
      const subject = intercept(db, (tx) => {
        attempts++;
        return tx;
      });
      const fail = "DO $$ BEGIN RAISE EXCEPTION 'erro da migração' USING ERRCODE = '40P01'; END $$";
      await assert.rejects(reapplyOwnRows(subject, {
        ...input,
        ...(phase === "arrange" ? { arrange: [fail] } : { statements: [fail] }),
      }), (caught) => databaseErrorCodes(caught).includes("40P01"));
      assert.equal(attempts, 1, `40P01 real no ${phase} continua vermelho, sem repetição`);
    }
  } finally {
    await db.$disconnect();
  }
});
