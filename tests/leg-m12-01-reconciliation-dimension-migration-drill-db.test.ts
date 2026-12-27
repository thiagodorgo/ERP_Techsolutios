import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../src/database/pg-connection.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261228160000_add_m12_geography_reconciliation_dimension";
const dimensions = ["counts", "money", "fiscal", "media", "parity", "geography"];
const sql = readFileSync(path.join(root, "prisma/migrations", migration, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const statements = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
  .split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
  .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));

test("T-R1854-G2-01/02: dimensão, predicado integral e rollback dos prefixos", async () => {
  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "DATABASE_URL obrigatório para o drill");
  const admin = createPrismaClient(sourceUrl);
  const databaseName = `m12g2_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(sourceUrl);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    const definition = async () => {
      const rows = await db!.$queryRawUnsafe<Array<{ definition: string }>>(`SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='legacy_reconciliation_results' AND c.conname='legacy_reconciliation_results_dimension_check'`);
      assert.equal(rows.length, 1);
      return rows[0]!.definition.replace(/\s+/g, " ").trim();
    };
    // O deploy prepara as dependências. Reconstrua o CHECK anterior ao M12
    // somente neste banco descartável, pois migrações posteriores o ampliam.
    await db.$executeRawUnsafe(`ALTER TABLE "legacy_reconciliation_results"
      DROP CONSTRAINT "legacy_reconciliation_results_dimension_check",
      ADD CONSTRAINT "legacy_reconciliation_results_dimension_check"
        CHECK ("dimension" IN ('counts','money','fiscal','media','parity'))`);
    const { before, after } = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE m12_expected (
        dimension text,
        CONSTRAINT m12_before CHECK (dimension IN ('counts','money','fiscal','media','parity')),
        CONSTRAINT m12_after CHECK (dimension IN ('counts','money','fiscal','media','parity','geography'))
      ) ON COMMIT DROP`);
      const rows = await tx.$queryRawUnsafe<Array<{ name: string; definition: string }>>(`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint WHERE conrelid = 'pg_temp.m12_expected'::regclass AND contype = 'c'
        ORDER BY conname`);
      assert.deepEqual(rows.map((row) => row.name), ["m12_after", "m12_before"]);
      return {
        before: rows[1]!.definition.replace(/\s+/g, " ").trim(),
        after: rows[0]!.definition.replace(/\s+/g, " ").trim(),
      };
    });
    assert.equal(await definition(), before);
    assert.equal(statements.length, 2);
    for (let prefix = 1; prefix <= statements.length; prefix++) {
      await assert.rejects(db.$transaction([...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)), db.$executeRawUnsafe(`SELECT * FROM m12_g2_missing_${prefix}`)]));
      assert.equal(await definition(), before);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.equal(await definition(), after);
    const tenants = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ($1,$1) RETURNING id`, databaseName);
    const tenant = tenants[0]!.id;
    const batches = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid,'synthetic','1','1','1','organization') RETURNING id`, tenant);
    const batch = batches[0]!.id;
    const insert = (dimension: string) => db!.$executeRawUnsafe(`INSERT INTO legacy_reconciliation_results (tenant_id, import_batch_id, report_version, dimension, status, result, integrity_sha256) VALUES ($1::uuid,$2::uuid,'test',$3,'ready','{}'::jsonb,$4)`, tenant, batch, dimension, "0".repeat(64));
    for (const dimension of dimensions) await insert(dimension);
    await assert.rejects(insert("invalid"), /23514|check constraint/i);
    const rows = await db.$queryRawUnsafe<Array<{ dimension: string }>>(`SELECT dimension FROM legacy_reconciliation_results WHERE tenant_id=$1::uuid ORDER BY dimension`, tenant);
    assert.deepEqual(rows.map((row) => row.dimension), [...dimensions].sort());
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.$disconnect();
  }
});
