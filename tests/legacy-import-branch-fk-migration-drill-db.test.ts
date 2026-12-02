// B-LEG-M14-05 (conserto do VOLTA do PR #680, achado A1) — drill por prefixo da migração que prende a filial do registro
// histórico à MESMA organização (D-M02-7). Regra D-MIGRACAO-COM-TRANSACAO-EXPLICITA: BEGIN/COMMIT no arquivo; todo
// prefixo que falha reverte inteiro; o corpo íntegro reaplica e a FK composta recusa filial de outra organização.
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

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261201230000_add_historical_records_branch_tenant_fk";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-LEG-M14-05 A1 G1: a migração da FK da filial tem BEGIN/COMMIT, índice tenant-first e FK composta, sem DROP", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  const statements = bodyStatements();
  assert.equal(statements.length, 2);
  assert.match(statements[0]!, /^CREATE INDEX "historical_records_tenant_id_branch_id_idx" ON "historical_records"\("tenant_id", "branch_id"\)$/);
  assert.match(statements[1]!, /FOREIGN KEY \("tenant_id", "branch_id"\) REFERENCES "branches"\("tenant_id", "id"\) ON DELETE RESTRICT/);
  assert.doesNotMatch(sql, /\bDROP\b/i);
});

if (!connectionString) {
  test("B-LEG-M14-05 A1 · drill da FK da filial exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M14-05 A1 G2: todo prefixo falho reverte; corpo íntegro reaplica e a FK recusa filial de outra organização", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_branch_fk_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    db = createPrismaClient(drillUrl);
    assert.deepEqual(await migrationObjects(db), { index: 1, fk: 1 }, "a migração aplicada pelo deploy cria os dois objetos");
    await db.$executeRawUnsafe('ALTER TABLE "historical_records" DROP CONSTRAINT "historical_records_tenant_id_branch_id_fkey"');
    await db.$executeRawUnsafe('DROP INDEX "historical_records_tenant_id_branch_id_idx"');
    assert.deepEqual(await migrationObjects(db), { index: 0, fk: 0 });

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction([
          ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
          db.$executeRawUnsafe(`SELECT * FROM legacy_branch_fk_prefix_failure_${prefix}`),
        ]),
      );
      assert.deepEqual(await migrationObjects(db), { index: 0, fk: 0 }, `prefixo ${prefix}`);
    }

    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await migrationObjects(db), { index: 1, fk: 1 });

    const [tenantA] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug) VALUES ('Drill A', 'drill-a-${randomUUID().slice(0, 8)}') RETURNING id::text`,
    );
    const [tenantB] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug) VALUES ('Drill B', 'drill-b-${randomUUID().slice(0, 8)}') RETURNING id::text`,
    );
    const [branchB] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO branches (tenant_id, name, code) VALUES ('${tenantB!.id}'::uuid, 'Filial B', 'B') RETURNING id::text`,
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO historical_records (tenant_id, source_system, source_table, source_key, record_class, period_state, branch_id, payload, payload_schema_version)
         VALUES ('${tenantA!.id}'::uuid, 'legacy-synthetic', 'bloqueios', 'drill-1', 'historical', 'historical', '${branchB!.id}'::uuid, '{"bl_id":"1"}'::jsonb, 'bloqueios@1')`,
      ),
      /historical_records_tenant_id_branch_id_fkey|foreign key/i,
    );
  });
}

async function migrationObjects(db: ReturnType<typeof createPrismaClient>): Promise<{ index: number; fk: number }> {
  const [row] = await db.$queryRawUnsafe<Array<{ index: number; fk: number }>>(
    `SELECT
       (SELECT count(*)::int FROM pg_class WHERE relkind = 'i' AND relname = 'historical_records_tenant_id_branch_id_idx') AS index,
       (SELECT count(*)::int FROM pg_constraint WHERE contype = 'f' AND conname = 'historical_records_tenant_id_branch_id_fkey') AS fk`,
  );
  return { index: row!.index, fk: row!.fk };
}
