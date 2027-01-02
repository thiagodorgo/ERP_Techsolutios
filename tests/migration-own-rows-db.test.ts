import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import pg from "pg";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { reapplyOwnRows } from "./helpers/migration-own-rows.js";
import { RBAC_MIGRATION_LOCK_SQL, RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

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

// LOCK composto adquire relações da esquerda para a direita. A barreira expõe
// essa fronteira sem mudar modo, ordem ou transação do participante real.
function acquisitions(sql: string): string[] {
  const match = /^LOCK TABLE (.+) IN (.+) MODE$/.exec(sql);
  assert.ok(match, sql);
  return match[1]!.split(", ").map((table) => "LOCK TABLE " + table + " IN " + match[2] + " MODE");
}

for (const [kind, sql] of [
  ["antiga", "LOCK TABLE roles, permissions, role_permissions IN ROW EXCLUSIVE MODE"],
  ["escritor", RBAC_WRITE_LOCK_SQL],
  ["migração", RBAC_MIGRATION_LOCK_SQL],
  ["interferência", "LOCK TABLE roles, permissions, role_permissions IN ROW EXCLUSIVE MODE"],
] as const) {
  test("own rows: ordem " + kind + ", duas conexões e uma tentativa, 20 rodadas", { timeout: 120_000 }, async (t) => {
    assert.ok(process.env.DATABASE_URL, "exige banco descartável migrado");
    const db = createPrismaClient(process.env.DATABASE_URL, { max: 1 });
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      for (let round = 1; round <= 20; round++) {
        await t.test("rodada " + round, async () => {
          let attempts = 0;
          let snapshots = 0;
          let signalReady!: (pid: number) => void;
          const ready = new Promise<number>((resolve) => { signalReady = resolve; });
          const subject = intercept(db, (tx) => {
            attempts++;
            return new Proxy(tx, {
              get(target, key, receiver) {
                if (key === "$queryRawUnsafe") return (...args: Parameters<Tx["$queryRawUnsafe"]>) => {
                  snapshots++;
                  return target.$queryRawUnsafe(...args);
                };
                if (key !== "$executeRawUnsafe") return Reflect.get(target, key, receiver);
                return async (...args: Parameters<Tx["$executeRawUnsafe"]>) => {
                  if (args[0] === RBAC_MIGRATION_LOCK_SQL) {
                    await target.$executeRawUnsafe("SET LOCAL deadlock_timeout = '20ms'");
                    const [{ pid }] = await target.$queryRawUnsafe<Array<{ pid: number }>>("SELECT pg_backend_pid() AS pid");
                    signalReady(pid!);
                  }
                  return target.$executeRawUnsafe(...args);
                };
              },
            });
          });
          const steps = acquisitions(sql);
          const firstTable = /^LOCK TABLE (\w+) IN /.exec(steps[0]!)?.[1];
          assert.ok(firstTable);
          await other.query("BEGIN");
          await other.query("SET LOCAL deadlock_timeout = '10s'");
          await other.query("SET LOCAL statement_timeout = '5s'");
          let result: Promise<{ report?: Awaited<ReturnType<typeof reapplyOwnRows>>; error?: unknown }> | undefined;
          let waiting: string[] = [];
          let held: string[] = [];
          let unrelatedLock = kind === "interferência";
          try {
            await other.query(steps[0]!);
            // Regressão da sonda: uma trava transitória não é a aresta controlada.
            // O savepoint só solta a interferência; não trata 40P01 nem repete o helper.
            if (unrelatedLock) {
              await other.query("SAVEPOINT unrelated_catalog_lock");
              await other.query("LOCK TABLE permissions IN ROW EXCLUSIVE MODE");
            }
            result = reapplyOwnRows(subject, input).then(
              (report) => ({ report }), (error: unknown) => ({ error }),
            );
            const pid = await Promise.race([ready, result.then(() => { throw new Error("ajudante terminou antes da barreira"); })]);
            const deadline = performance.now() + 2_000;
            do {
              const state = await other.query<{ rel: string; granted: boolean }>(
                "SELECT relation::regclass::text AS rel, granted FROM pg_locks WHERE pid = $1 AND relation IN ('permissions'::regclass, 'roles'::regclass, 'role_permissions'::regclass)", [pid],
              );
              waiting = state.rows.filter((row) => !row.granted).map((row) => row.rel);
              held = state.rows.filter((row) => row.granted).map((row) => row.rel);
              if (unrelatedLock && waiting.includes("permissions")) {
                await other.query("ROLLBACK TO SAVEPOINT unrelated_catalog_lock");
                unrelatedLock = false;
              }
            } while (!waiting.includes(firstTable) && performance.now() < deadline);
            assert.deepEqual(waiting, [firstTable], "a barreira exige a aresta controlada, não a primeira espera de outra relação");
            for (const step of steps.slice(1)) await other.query(step);
            // Escritas reais do arranjo roles → permissions → role_permissions.
            // O portão anterior mantém a ordem exigida pelas FKs.
            await other.query("INSERT INTO roles (key, name, scope) VALUES ('own_rows_order_probe', 'Prova de ordem', 'system')");
            await other.query("INSERT INTO permissions (key, description) VALUES ('test:own_rows_order_probe', 'Prova de ordem')");
            await other.query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.key = 'own_rows_order_probe' AND p.key = 'test:own_rows_order_probe'");
          } finally {
            await other.query("ROLLBACK");
            if (result) await result;
          }
          const outcome = await result!;
          assert.equal(attempts, 1, "nenhuma aquisição ou transação é repetida");
          if ((kind === "antiga" || kind === "interferência")) {
            assert.deepEqual(waiting, ["roles"]);
            assert.ok(held.includes("permissions"));
            assert.ok(databaseErrorCodes(outcome.error).includes("40P01"));
            assert.equal(snapshots, 0);
          } else {
            assert.ifError(outcome.error);
            assert.deepEqual(waiting, ["permissions"]);
            assert.deepEqual(held, [], "não toma roles nem role_permissions antes de permissions");
            assert.deepEqual(outcome.report, { before: [], after: [], lost: [], unexpected: [] });
            assert.equal(snapshots, 3);
          }
          t.diagnostic(kind + " " + round + ": " + ((kind === "antiga" || kind === "interferência") ? "40P01 confirmado" : "sem ciclo") + "; tentativas=" + attempts + "; fotografias=" + snapshots);
        });
      }
    } finally {
      await other.end();
      await db.$disconnect();
    }
  });
}

test("own rows: propaga erro de aquisição, arranjo, fotografia ou migração sem repetir", async () => {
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
          if (key === "$executeRawUnsafe") return async () => { attempts++; throw error; };
          return Reflect.get(target, key, receiver);
        },
      }));
      await assert.rejects(reapplyOwnRows(subject, input), (caught) => caught === error);
      assert.equal(attempts, 1, "40P01 devolve o erro original na primeira aquisição");
    }
    for (const phase of ["lock-other", "arrange", "snapshot", "body"] as const) {
      let attempts = 0;
      const error = { code: phase === "lock-other" ? "55P03" : "40P01" };
      const subject = intercept(db, (tx) => new Proxy(tx, {
        get(target, key, receiver) {
          if (key === "$executeRawUnsafe") return async (...args: Parameters<Tx["$executeRawUnsafe"]>) => {
            if (args[0] === RBAC_MIGRATION_LOCK_SQL) {
              attempts++;
              if (phase === "lock-other") throw error;
              return target.$executeRawUnsafe(...args);
            }
            throw error;
          };
          if (key === "$queryRawUnsafe" && phase === "snapshot") return async () => { throw error; };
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
