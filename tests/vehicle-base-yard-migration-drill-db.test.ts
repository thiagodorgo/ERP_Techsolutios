import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F5, T-38) — drill ida/volta da migração aditiva
// 20261225230000_add_vehicle_base_yard: a viatura (vehicles) ganha pátio de base
// (coluna `base_yard_id` VAZIA, FK composta tenant-first para yards e índice de leitura por pátio).
// A viatura antiga mantém NULL; o cadastro novo passa a exigir o pátio. Só acrescenta.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261225230000_add_vehicle_base_yard";
const MIGRATION = `prisma/migrations/${MIGRATION_NAME}/migration.sql`;
// Migração posterior cujos gatilhos em `vehicles` leem a coluna: na volta sai antes dela; na nova ida entra depois.
const HISTORY = "prisma/migrations/20270118100000_vehicle_base_yard_history/migration.sql";
const COLUMN = "base_yard_id";
const FK = "vehicles_tenant_id_base_yard_id_fkey";
const INDEX = "vehicles_tenant_id_base_yard_id_idx";

function migrationSql(): string {
  return readFileSync(path.join(ROOT, MIGRATION), "utf8").replace(/\r\n/g, "\n");
}

/** Sentenças executáveis (sem comentário) entre BEGIN e COMMIT, na ordem exata do arquivo. */
function upStatements(): string[] {
  const raw = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter(Boolean);
  assert.equal(raw[0], "BEGIN", "a migração abre com BEGIN");
  assert.equal(raw.at(-1), "COMMIT", "a migração fecha com COMMIT");
  const body = raw.slice(1, -1);
  assert.equal(body.length, 4, "o corpo tem 4 sentenças (lock_timeout + ADD COLUMN + FK + índice)");
  return body.slice(1); // descarta o SET LOCAL lock_timeout — os 3 DDL são o que interessa no ida/volta.
}

/** A volta (comentada no arquivo): índice, chave e coluna, nesta ordem. */
function downStatements(): string[] {
  return [
    `DROP INDEX "${INDEX}"`,
    `ALTER TABLE "vehicles" DROP CONSTRAINT "${FK}"`,
    `ALTER TABLE "vehicles" DROP COLUMN "${COLUMN}"`,
  ];
}

function historySql(): string {
  return readFileSync(path.join(ROOT, HISTORY), "utf8").replace(/\r\n/g, "\n");
}

/** A volta do histórico, lida do rodapé da própria migração: 2 gatilhos, função e tabela. */
function historyDownStatements(): string[] {
  const statements = [...historySql().matchAll(/^--   (DROP .+);$/gm)].map((match) => match[1]!);
  assert.equal(statements.length, 4, "a volta do histórico tem 4 sentenças");
  return statements;
}

test("B-CADASTROS-COMPLETOS T-38 G1: migração aditiva, transacional e sem DROP/RENAME/TRUNCATE", () => {
  const sql = migrationSql();
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.equal((sql.match(/ADD COLUMN "base_yard_id" UUID/g) ?? []).length, 1);
  assert.equal((sql.match(/FOREIGN KEY \("tenant_id", "base_yard_id"\)/g) ?? []).length, 1);
  assert.equal((sql.match(/ON DELETE RESTRICT/g) ?? []).length, 1);
  assert.match(sql, new RegExp(`CREATE INDEX "${INDEX}"`));
});

if (!connectionString) {
  test("B-CADASTROS-COMPLETOS T-38 · drill exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  const getAdmin = (): ReturnType<typeof createPrismaClient> => (admin ??= createPrismaClient(connectionString!));
  const drillDatabases: string[] = [];

  after(async () => {
    for (const database of admin ? drillDatabases : []) {
      try {
        await admin!.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      } catch {
        // O banco de ensaio pode já ter caído; o desmontar não pode derrubar a suíte.
      }
    }
    await admin?.$disconnect();
  });

  async function bootstrapDrill(): Promise<ReturnType<typeof createPrismaClient>> {
    const adminClient = getAdmin();
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${base}_vehby_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/);
    await adminClient.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    drillDatabases.push(name);
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
      timeout: 900_000,
    });
    return createPrismaClient(target.toString());
  }

  /** O arquivo inteiro do histórico, com a própria transação; o corpo da função tem `;`, então vai pela conexão direta. */
  async function reapplyHistory(db: ReturnType<typeof createPrismaClient>): Promise<void> {
    const [current] = (await db.$queryRawUnsafe(`SELECT current_database()::text AS name`)) as Array<{ name: string }>;
    const target = new URL(connectionString!);
    target.pathname = `/${current!.name}`;
    const client = new pg.Client({ connectionString: target.toString() });
    await client.connect();
    try {
      await client.query(historySql());
    } finally {
      await client.end();
    }
  }

  test("B-CADASTROS-COMPLETOS T-38 D1: coluna base_yard_id, FK composta tenant-first e índice existem no catálogo", async () => {
    const db = await bootstrapDrill();
    try {
      const [migration] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
        MIGRATION_NAME,
      )) as Array<{ n: number }>;
      assert.equal(migration!.n, 1, "a migração está aplicada e concluída");

      const catalog = (await db.$queryRawUnsafe(`
        SELECT
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_name = 'vehicles' AND column_name = 'base_yard_id' AND is_nullable = 'YES' AND data_type = 'uuid') AS column_ok,
          (SELECT count(*)::int FROM pg_constraint
            WHERE conname = '${FK}' AND contype = 'f') AS fk_ok,
          (SELECT count(*)::int FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = '${INDEX}') AS index_ok
      `)) as Array<{ column_ok: number; fk_ok: number; index_ok: number }>;
      assert.deepEqual(catalog, [{ column_ok: 1, fk_ok: 1, index_ok: 1 }]);
    } finally {
      await db.$disconnect();
    }
  });

  test("B-CADASTROS-COMPLETOS T-38 D2: viatura antiga mantém NULL; pátio alheio é recusado; pátio da organização passa", async () => {
    const db = await bootstrapDrill();
    try {
      const suffixA = randomUUID().replaceAll("-", "").slice(0, 8);
      const suffixB = randomUUID().replaceAll("-", "").slice(0, 8);
      const [tenantA, tenantB] = (await db.$queryRawUnsafe(
        `INSERT INTO tenants (name, slug) VALUES ($1, $2), ($3, $4) RETURNING id`,
        `Tyd A ${suffixA}`, `tyd-a-${suffixA}`, `Tyd B ${suffixB}`, `tyd-b-${suffixB}`,
      )) as Array<{ id: string }>;
      const a = tenantA!.id;
      const b = tenantB!.id;
      try {
        const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, a);
        const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, b);
        const [yardA] = (await db.$queryRawUnsafe(
          `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio A', 'Endereço A') RETURNING id`,
          a, branchA,
        )) as Array<{ id: string }>;
        const [yardB] = (await db.$queryRawUnsafe(
          `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio B', 'Endereço B') RETURNING id`,
          b, branchB,
        )) as Array<{ id: string }>;

        // Viatura SEM base (cadastro anterior à regra) continua valendo: NULL.
        const [legado] = (await db.$queryRawUnsafe(
          `INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, 'ANT0001', 'Antiga') RETURNING base_yard_id`,
          a,
        )) as Array<{ base_yard_id: string | null }>;
        assert.equal(legado!.base_yard_id, null);

        // Pátio da MESMA organização passa e é gravado.
        await db.$executeRawUnsafe(
          `INSERT INTO vehicles (tenant_id, plate, model, base_yard_id) VALUES ($1::uuid, 'BAS0001', 'Com base', $2::uuid)`,
          a, yardA!.id,
        );
        const [comBase] = (await db.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM vehicles WHERE tenant_id = $1::uuid AND base_yard_id = $2::uuid`,
          a, yardA!.id,
        )) as Array<{ n: number }>;
        assert.equal(comBase!.n, 1);

        // Pátio de OUTRA organização é recusado pela FK composta tenant-first.
        await assert.rejects(
          db.$executeRawUnsafe(
            `INSERT INTO vehicles (tenant_id, plate, model, base_yard_id) VALUES ($1::uuid, 'FOR0001', 'De fora', $2::uuid)`,
            a, yardB!.id,
          ),
        );
      } finally {
        await db.$executeRawUnsafe(`DELETE FROM vehicles WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id IN ($1::uuid, $2::uuid)`, a, b);
      }
    } finally {
      await db.$disconnect();
    }
  });

  test("B-CADASTROS-COMPLETOS T-38 D3: ensaio de volta e nova ida — 3 DDL revertem e reaplicam", async () => {
    const db = await bootstrapDrill();
    try {
      const objects = async () => {
        const [row] = (await db.$queryRawUnsafe(`
          SELECT
            (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'vehicles' AND column_name = 'base_yard_id') AS c,
            (SELECT count(*)::int FROM pg_constraint WHERE conname = '${FK}') AS f,
            (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND indexname = '${INDEX}') AS i
        `)) as Array<{ c: number; f: number; i: number }>;
        return row!;
      };
      assert.deepEqual(await objects(), { c: 1, f: 1, i: 1 });
      for (const statement of [...historyDownStatements(), ...downStatements()]) await db.$executeRawUnsafe(statement);
      assert.deepEqual(await objects(), { c: 0, f: 0, i: 0 });
      for (const statement of upStatements()) await db.$executeRawUnsafe(statement);
      assert.deepEqual(await objects(), { c: 1, f: 1, i: 1 });
      await reapplyHistory(db);
      const [triggers] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'public.vehicles'::regclass AND tgname LIKE 'vehicles_record_%base_yard%'`,
      )) as Array<{ n: number }>;
      assert.equal(triggers!.n, 2, "os gatilhos do histórico voltam sobre a coluna nova");
    } finally {
      await db.$disconnect();
    }
  });
}