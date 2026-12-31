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
const MIGRATION = "20261201170000_add_legacy_import_map";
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
test("B-LEG-M14-04 G1: a migração tem BEGIN/COMMIT e corpo multipasso", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.ok(bodyStatements().length >= 20);
});

if (!connectionString) {
  test("B-LEG-M14-04 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M14-04 G2: todo prefixo falho reverte tabelas e FKs; corpo íntegro reaplica", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_legacy_import_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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
    await removeMigrationObjects(db);
    assert.deepEqual(await migrationObjects(db), { tables: 0, batchFks: 0 });

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction(
          [
            ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
            db.$executeRawUnsafe(`SELECT * FROM legacy_import_prefix_failure_${prefix}`),
          ],
          { timeout: 600_000, maxWait: 30_000 },
        ),
      );
      assert.deepEqual(await migrationObjects(db), { tables: 0, batchFks: 0 }, `prefixo ${prefix}`);
    }

    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)), { timeout: 600_000, maxWait: 30_000 });
    assert.deepEqual(await migrationObjects(db), { tables: 2, batchFks: 3 });
  });
}

async function removeMigrationObjects(db: ReturnType<typeof createPrismaClient>): Promise<void> {
  // M11-02 é posterior ao objeto deste drill e referencia lote/registro histórico. A base é
  // descartável e exclusiva: remova o dependente nominalmente, nunca por CASCADE.
  // B-CONCILIACAO-MIGRADOR: historical_record_versions referencia o lote; sai nominalmente, antes do lote.
  await db.$executeRawUnsafe('DROP TABLE "historical_record_versions"');
  // B-GRV-MIGRACAO-MIDIA: legacy_media_uploads referencia o lote; sai nominalmente, antes do lote.
  await db.$executeRawUnsafe('DROP TABLE "legacy_media_uploads"');
  // B-LEG-M02-15b-fix: legacy_m02_media_counters referencia o lote; sai nominalmente, antes do lote.
  await db.$executeRawUnsafe('DROP TABLE "legacy_m02_media_counters"');
  // B-GRV-LEGADO-IDEMPOTENCIA: a lease tenant-scoped referencia o lote; sai nominalmente, antes do lote.
  await db.$executeRawUnsafe('DROP TABLE "legacy_import_tenant_leases"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_inspection_maps"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_user_reconciliations"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_reconciliation_results"');
  await db.$executeRawUnsafe('ALTER TABLE "historical_records" DROP CONSTRAINT "historical_records_tenant_id_import_batch_id_fkey"');
  await db.$executeRawUnsafe('ALTER TABLE "historical_attachments" DROP CONSTRAINT "historical_attachments_tenant_id_import_batch_id_fkey"');
  await db.$executeRawUnsafe('ALTER TABLE "historical_links" DROP CONSTRAINT "historical_links_tenant_id_import_batch_id_fkey"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_record_maps"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_import_issues"');
  // M14-11 F1 e F10b referenciam o lote; o clone descartável não precisa desses dois filhos.
  await db.$executeRawUnsafe('DROP TABLE "legacy_cutover_states", "legacy_cutover_events"');
  await db.$executeRawUnsafe('DROP TABLE "legacy_import_batches"');
}

async function migrationObjects(db: ReturnType<typeof createPrismaClient>): Promise<{ tables: number; batchFks: number }> {
  const [row] = await db.$queryRawUnsafe<Array<{ tables: number; batch_fks: number }>>(
    `SELECT
       (SELECT count(*)::int FROM pg_class WHERE relkind='r' AND relname IN ('legacy_import_batches','legacy_record_maps')) AS tables,
       (SELECT count(*)::int FROM pg_constraint WHERE contype='f' AND conname IN (
         'historical_records_tenant_id_import_batch_id_fkey',
         'historical_attachments_tenant_id_import_batch_id_fkey',
         'historical_links_tenant_id_import_batch_id_fkey'
       )) AS batch_fks`,
  );
  return { tables: row!.tables, batchFks: row!.batch_fks };
}
