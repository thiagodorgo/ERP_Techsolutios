import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F3, T-37) — drill ida/volta da migração aditiva
// 20261225210000_create_yard_groups: tabela NOVA `yard_groups` (RLS FORÇADA, nome único entre os
// ATIVOS por índice parcial) e `yards.yard_group_id` nasce NULL (pátio antigo segue sem grupo; o
// cadastro novo exige) com chave composta tenant-first e índice de leitura por grupo. Só acrescenta.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261225210000_create_yard_groups";
const MIGRATION = `prisma/migrations/${MIGRATION_NAME}/migration.sql`;
const COLUMN = "yard_group_id";
const FK = "yards_tenant_id_yard_group_id_fkey";
const INDEX = "yards_tenant_id_yard_group_id_idx";
const TABLE = "yard_groups";
const UNIQUE_ACTIVE_INDEX = "yard_groups_tenant_id_name_active_key";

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
  assert.equal(
    body.length,
    11,
    "o corpo tem 11 sentenças (lock_timeout + CREATE TABLE + 3 índices + ENABLE/FORCE RLS + POLICY + ADD COLUMN + FK + índice)",
  );
  return body.slice(1); // descarta o SET LOCAL lock_timeout — os 10 DDL são o que interessa no ida/volta.
}

/** A volta (comentada no arquivo): índice da coluna, chave, coluna e a tabela nova, nesta ordem. */
function downStatements(): string[] {
  return [
    `DROP INDEX "${INDEX}"`,
    `ALTER TABLE "yards" DROP CONSTRAINT "${FK}"`,
    `ALTER TABLE "yards" DROP COLUMN "${COLUMN}"`,
    `DROP TABLE "${TABLE}"`,
  ];
}

test("B-CADASTROS-COMPLETOS T-37 G1: migração aditiva, transacional e sem DROP/RENAME/TRUNCATE", () => {
  const sql = migrationSql();
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.equal((sql.match(/CREATE TABLE "yard_groups"/g) ?? []).length, 1);
  assert.equal((sql.match(/ADD COLUMN "yard_group_id" UUID/g) ?? []).length, 1);
  assert.equal((sql.match(/FOREIGN KEY \("tenant_id", "yard_group_id"\)/g) ?? []).length, 1);
  assert.equal((sql.match(/ON DELETE RESTRICT/g) ?? []).length, 2);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 1);
  assert.match(sql, new RegExp(`CREATE UNIQUE INDEX "${UNIQUE_ACTIVE_INDEX}"`));
  assert.match(sql, /WHERE "active"/);
  assert.match(sql, new RegExp(`CREATE INDEX "${INDEX}"`));
});

if (!connectionString) {
  test("B-CADASTROS-COMPLETOS T-37 · drill exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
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
    const name = `${base}_ygd_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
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

  test("B-CADASTROS-COMPLETOS T-37 D1: tabela, coluna, FK composta tenant-first, índices e RLS FORÇADA existem no catálogo", async () => {
    const db = await bootstrapDrill();
    try {
      const [migration] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
        MIGRATION_NAME,
      )) as Array<{ n: number }>;
      assert.equal(migration!.n, 1, "a migração está aplicada e concluída");

      const catalog = (await db.$queryRawUnsafe(`
        SELECT
          (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '${TABLE}') AS table_ok,
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_name = 'yards' AND column_name = '${COLUMN}' AND is_nullable = 'YES' AND data_type = 'uuid') AS column_ok,
          (SELECT count(*)::int FROM pg_constraint
            WHERE conname = '${FK}' AND contype = 'f') AS fk_ok,
          (SELECT count(*)::int FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = '${INDEX}') AS index_ok,
          (SELECT count(*)::int FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = '${UNIQUE_ACTIVE_INDEX}') AS unique_active_index_ok,
          (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = '${TABLE}' AND c.relrowsecurity AND c.relforcerowsecurity) AS rls_ok
      `)) as Array<{ table_ok: number; column_ok: number; fk_ok: number; index_ok: number; unique_active_index_ok: number; rls_ok: number }>;
      assert.deepEqual(catalog, [{ table_ok: 1, column_ok: 1, fk_ok: 1, index_ok: 1, unique_active_index_ok: 1, rls_ok: 1 }]);
    } finally {
      await db.$disconnect();
    }
  });

  test("B-CADASTROS-COMPLETOS T-37 D2: pátio antigo segue NULL; grupo alheio é recusado; unicidade parcial por ATIVOS", async () => {
    const db = await bootstrapDrill();
    try {
      const suffixA = randomUUID().replaceAll("-", "").slice(0, 8);
      const suffixB = randomUUID().replaceAll("-", "").slice(0, 8);
      const [tenantA, tenantB] = (await db.$queryRawUnsafe(
        `INSERT INTO tenants (name, slug) VALUES ($1, $2), ($3, $4) RETURNING id`,
        `Ygd A ${suffixA}`, `ygd-a-${suffixA}`, `Ygd B ${suffixB}`, `ygd-b-${suffixB}`,
      )) as Array<{ id: string }>;
      const a = tenantA!.id;
      const b = tenantB!.id;
      try {
        const [groupA, groupB] = (await db.$queryRawUnsafe(
          `INSERT INTO yard_groups (tenant_id, name) VALUES ($1::uuid, 'Grupo A'), ($2::uuid, 'Grupo B') RETURNING id`,
          a, b,
        )) as Array<{ id: string }>;

        // O drill aplica todas as migrações: todo pátio precisa de uma filial da própria organização.
        const filialA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, a);

        // Pátio SEM grupo (cadastro antigo) continua valendo: NULL.
        const [legado] = (await db.$queryRawUnsafe(
          `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio antigo', 'Endereço') RETURNING yard_group_id`,
          a, filialA,
        )) as Array<{ yard_group_id: string | null }>;
        assert.equal(legado!.yard_group_id, null);

        // Grupo da MESMA organização passa e é gravado.
        await db.$executeRawUnsafe(
          `INSERT INTO yards (tenant_id, name, address, yard_group_id, branch_id) VALUES ($1::uuid, 'Pátio A', 'Endereço A', $2::uuid, $3::uuid)`,
          a, groupA!.id, filialA,
        );
        const [comGrupo] = (await db.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM yards WHERE tenant_id = $1::uuid AND yard_group_id = $2::uuid`,
          a, groupA!.id,
        )) as Array<{ n: number }>;
        assert.equal(comGrupo!.n, 1);

        // Grupo de OUTRA organização é recusado pela FK composta tenant-first.
        await assert.rejects(
          db.$executeRawUnsafe(
            `INSERT INTO yards (tenant_id, name, address, yard_group_id, branch_id) VALUES ($1::uuid, 'Pátio X', 'Endereço X', $2::uuid, $3::uuid)`,
            a, groupB!.id, filialA,
          ),
        );

        // Unicidade PARCIAL: nome repetido entre ATIVOS da mesma organização é recusado; o mesmo nome de outra
        // organização (ou INATIVO) passa.
        await assert.rejects(
          db.$executeRawUnsafe(`INSERT INTO yard_groups (tenant_id, name) VALUES ($1::uuid, 'Grupo A')`, a),
        );
        await db.$executeRawUnsafe(`INSERT INTO yard_groups (tenant_id, name) VALUES ($1::uuid, 'Grupo A')`, b);
        await db.$executeRawUnsafe(
          `UPDATE yard_groups SET active = false WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          a, groupA!.id,
        );
        await db.$executeRawUnsafe(`INSERT INTO yard_groups (tenant_id, name) VALUES ($1::uuid, 'Grupo A')`, a);
      } finally {
        await db.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM yard_groups WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id IN ($1::uuid, $2::uuid)`, a, b);
        await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id IN ($1::uuid, $2::uuid)`, a, b);
      }
    } finally {
      await db.$disconnect();
    }
  });

  test("B-CADASTROS-COMPLETOS T-37 D3: ensaio de volta e nova ida — os 4 DDL da volta revertem e os 10 reaplicam", async () => {
    const db = await bootstrapDrill();
    try {
      const objects = async () => {
        const [row] = (await db.$queryRawUnsafe(`
          SELECT
            (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '${TABLE}') AS t,
            (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'yards' AND column_name = '${COLUMN}') AS c,
            (SELECT count(*)::int FROM pg_constraint WHERE conname = '${FK}') AS f,
            (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND indexname = '${INDEX}') AS i
        `)) as Array<{ t: number; c: number; f: number; i: number }>;
        return row!;
      };
      assert.deepEqual(await objects(), { t: 1, c: 1, f: 1, i: 1 });
      // O alcance por grupo (20270111010000_user_scope_yard_group) nasceu depois e referencia yard_groups: a volta desta
      // migração exige desfazer antes a dependente. Aqui sai só a chave estrangeira dela, na base própria do drill.
      await db.$executeRawUnsafe(`ALTER TABLE "user_access_scopes" DROP CONSTRAINT "user_access_scopes_yard_group_fkey"`);
      for (const statement of downStatements()) await db.$executeRawUnsafe(statement);
      assert.deepEqual(await objects(), { t: 0, c: 0, f: 0, i: 0 });
      for (const statement of upStatements()) await db.$executeRawUnsafe(statement);
      assert.deepEqual(await objects(), { t: 1, c: 1, f: 1, i: 1 });
    } finally {
      await db.$disconnect();
    }
  });
}