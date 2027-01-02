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

type LockState = { waiting: string[]; held: string[] };

async function rbacLocksOf(client: pg.Client, pid: number): Promise<LockState> {
  const { rows } = await client.query<{ rel: string; granted: boolean }>(
    "SELECT relation::regclass::text AS rel, granted FROM pg_locks WHERE pid = $1 AND relation IN ('permissions'::regclass, 'roles'::regclass, 'role_permissions'::regclass)", [pid],
  );
  return { waiting: rows.filter((row) => !row.granted).map((row) => row.rel), held: rows.filter((row) => row.granted).map((row) => row.rel) };
}

/** Quem esperava o quê, e por quem, no relato que o PostgreSQL anexa ao 40P01 (`DETAIL`). */
function deadlockEdges(error: unknown): { pid: number; mode: string; relation: number; blockedBy: number }[] {
  const seen = new Set<unknown>();
  const texts: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") texts.push(value);
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    for (const key of Object.getOwnPropertyNames(value)) visit((value as Record<string, unknown>)[key]);
  };
  visit(error);
  const pattern = /Process (\d+) waits for (\w+) on relation (\d+) of database \d+; blocked by process (\d+)\./g;
  const detail = texts.find((text) => text.match(pattern));
  return [...(detail ?? "").matchAll(pattern)].map((m) => ({ pid: Number(m[1]), mode: m[2]!, relation: Number(m[3]), blockedBy: Number(m[4]) }));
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
    // O PostgreSQL procura o ciclo UMA vez por espera, `deadlock_timeout` depois de ela começar. Se a última aresta do ciclo
    // fosse a da outra conexão, a procura do ajudante podia passar antes dela e ninguém mais acharia o ciclo: a outra
    // conexão morria no `statement_timeout`. O portão segura `permissions` até as duas estarem na fila, ajudante na frente;
    // ao soltar, é o ajudante que fecha o ciclo, e a procura dele sempre o encontra, com a máquina rápida ou lenta.
    const cycle = kind === "antiga" || kind === "interferência";
    const gate = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await gate.connect();
    const otherPid = (await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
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
          await gate.query("BEGIN");
          // Este modo também espera sair quem já escrevia no catálogo e não deixa vizinho novo entrar.
          if (cycle) await gate.query("LOCK TABLE permissions IN SHARE ROW EXCLUSIVE MODE");
          if (kind === "interferência") {
            // Aqui a outra conexão também toma `permissions` por um instante: o portão passa ao modo que convive com o dela.
            await gate.query("COMMIT");
            await gate.query("BEGIN");
            await gate.query("LOCK TABLE permissions IN ROW EXCLUSIVE MODE");
          }
          await other.query("BEGIN");
          await other.query("SET LOCAL deadlock_timeout = '10s'");
          await other.query("SET LOCAL statement_timeout = '5s'");
          let result: Promise<{ report?: Awaited<ReturnType<typeof reapplyOwnRows>>; error?: unknown }> | undefined;
          let waiting: string[] = [];
          let held: string[] = [];
          let helperPid = 0;
          try {
            await other.query(steps[0]!);
            // Regressão da sonda: uma trava transitória não é a aresta controlada.
            // O savepoint só solta a interferência; não trata 40P01 nem repete o helper.
            if (kind === "interferência") {
              await other.query("SAVEPOINT unrelated_catalog_lock");
              await other.query("LOCK TABLE permissions IN ROW EXCLUSIVE MODE");
            }
            result = reapplyOwnRows(subject, input).then(
              (report) => ({ report }), (error: unknown) => ({ error }),
            );
            const pid = await Promise.race([ready, result.then(() => { throw new Error("ajudante terminou antes da barreira"); })]);
            helperPid = pid;
            // A primeira espera do ajudante é sempre `permissions`: nos casos com ciclo, no portão; nos outros, na outra conexão.
            const queued = async (who: number) => {
              const deadline = performance.now() + 2_000;
              let state: LockState;
              do state = await rbacLocksOf(gate, who); while (!state.waiting.includes("permissions") && performance.now() < deadline);
              return state;
            };
            ({ waiting, held } = await queued(pid));
            assert.deepEqual(waiting, ["permissions"], "a barreira exige o ajudante na fila de permissions");
            assert.deepEqual(held, [], "não toma roles nem role_permissions antes de permissions");
            if (kind === "interferência") await other.query("ROLLBACK TO SAVEPOINT unrelated_catalog_lock");
            if (cycle) {
              const closing = other.query(steps[1]!).then(() => undefined, (error: unknown) => error ?? new Error("falha sem motivo"));
              const blocked = await queued(otherPid);
              assert.deepEqual(blocked, { waiting: ["permissions"], held: ["roles"] }, "a outra conexão espera permissions com roles na mão");
              await gate.query("COMMIT");
              assert.ifError(await closing);
            }
            for (const step of steps.slice(cycle ? 2 : 1)) await other.query(step);
            // Escritas reais do arranjo roles → permissions → role_permissions.
            // O portão anterior mantém a ordem exigida pelas FKs.
            await other.query("INSERT INTO roles (key, name, scope) VALUES ('own_rows_order_probe', 'Prova de ordem', 'system')");
            await other.query("INSERT INTO permissions (key, description) VALUES ('test:own_rows_order_probe', 'Prova de ordem')");
            await other.query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.key = 'own_rows_order_probe' AND p.key = 'test:own_rows_order_probe'");
          } finally {
            await gate.query("ROLLBACK");
            await other.query("ROLLBACK");
            if (result) await result;
          }
          const outcome = await result!;
          assert.equal(attempts, 1, "nenhuma aquisição ou transação é repetida");
          if (cycle) {
            assert.ok(databaseErrorCodes(outcome.error).includes("40P01"));
            const { rows: [table] } = await other.query<{ roles: number; permissions: number }>("SELECT 'roles'::regclass::oid::int AS roles, 'permissions'::regclass::oid::int AS permissions");
            assert.deepEqual(deadlockEdges(outcome.error), [
              { pid: helperPid, mode: "ShareRowExclusiveLock", relation: table!.roles, blockedBy: otherPid },
              { pid: otherPid, mode: "RowExclusiveLock", relation: table!.permissions, blockedBy: helperPid },
            ], "o ciclo é exatamente o controlado, sem terceiro");
            assert.equal(snapshots, 0);
          } else {
            assert.ifError(outcome.error);
            assert.deepEqual(outcome.report, { before: [], after: [], lost: [], unexpected: [] });
            assert.equal(snapshots, 3);
          }
          t.diagnostic(kind + " " + round + ": " + (cycle ? "40P01 confirmado" : "sem ciclo") + "; tentativas=" + attempts + "; fotografias=" + snapshots);
        });
      }
    } finally {
      await gate.end();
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
