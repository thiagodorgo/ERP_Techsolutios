import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { runHarnessDdlTx } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261202010000_add_impound_presentations";

function statements(): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test(`B-LEG-M01-09: drill ${MIGRATION} exige DATABASE_URL`, { skip: "Defina DATABASE_URL." });
} else {
  const db = createPrismaClient(connectionString);
  test.after(async () => db.$disconnect());

  test("B-LEG-M01-09: catálogo real tem RLS forçada, FKs tenant-first e unicidade por liberação", async () => {
    const [{ relrowsecurity, relforcerowsecurity }] = (await db.$queryRawUnsafe(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'impound_presentations'::regclass`,
    )) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    assert.equal(relrowsecurity, true);
    assert.equal(relforcerowsecurity, true);
    const constraints = (await db.$queryRawUnsafe(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'impound_presentations'::regclass`,
    )) as Array<{ conname: string; def: string }>;
    assert.match(constraints.find((row) => row.conname.endsWith("process_id_fkey"))?.def ?? "", /FOREIGN KEY \(tenant_id, process_id\)/i);
    assert.match(constraints.find((row) => row.conname.endsWith("release_id_fkey"))?.def ?? "", /FOREIGN KEY \(tenant_id, release_id\)/i);
    const indexes = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'impound_presentations'`,
    )) as Array<{ indexdef: string }>;
    assert.ok(indexes.some((row) => /UNIQUE.*\(tenant_id, release_id\)/i.test(row.indexdef)));
  });

  test("B-LEG-M01-09: todo prefixo quebrado reverte e restaura a tabela migrada", async () => {
    const body = statements();
    assert.ok(body.length >= 10, "o drill acompanha todas as sentenças da migração");
    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(
        runHarnessDdlTx(db, async (tx) => {
          await tx.$executeRawUnsafe(`DROP TABLE "impound_presentations"`);
          for (const statement of body.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
          await tx.$executeRawUnsafe(`SELECT * FROM impound_presentation_prefix_failure_${prefix}`);
        }),
        new RegExp(`impound_presentation_prefix_failure_${prefix}`),
      );
      const [{ exists }] = (await db.$queryRawUnsafe(
        `SELECT to_regclass('public.impound_presentations') IS NOT NULL AS exists`,
      )) as Array<{ exists: boolean }>;
      assert.equal(exists, true, `prefixo ${prefix}: rollback restaurou a tabela real`);
    }
  });
}
