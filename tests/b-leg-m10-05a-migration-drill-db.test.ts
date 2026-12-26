import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const migration = new URL("../prisma/migrations/20261229120100_add_m10_parity_reconciliation_checks/", import.meta.url);
const forward = readFileSync(new URL("migration.sql", migration), "utf8");
const rollback = readFileSync(new URL("rollback.sql", migration), "utf8");
const oldDimensions = ["counts", "money", "fiscal", "media", "parity", "geography"];
const newDimensions = ["map_integrity", "field_parity"];
const version = "m10_parity@1";
const dimensionCheck = "legacy_reconciliation_results_dimension_check";
const statusCheck = "legacy_reconciliation_results_status_check";

test("M10-05a: CHECKs por versão, preservação e volta transacional", async (t) => {
  assert.ok(process.env.DATABASE_URL);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    // Exercita os arquivos reais em uma cópia privada dos CHECKs do banco migrado.
    await db.query(`CREATE TEMP TABLE legacy_reconciliation_results
      (LIKE public.legacy_reconciliation_results INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
    const definitions = async (schema: "public" | "pg_temp") => {
      const { rows } = await db.query(`
        SELECT conname, pg_get_constraintdef(oid) AS definition, convalidated
        FROM pg_constraint
        WHERE conrelid = $1::regclass AND conname IN ($2, $3)
        ORDER BY conname`, [schema + ".legacy_reconciliation_results", dimensionCheck, statusCheck]);
      assert.deepEqual(rows.map((row) => row.conname), [dimensionCheck, statusCheck]);
      assert.ok(rows.every((row) => row.convalidated));
      return rows;
    };
    const insert = (report: string, dimension: string, status: string) => db.query(`
      INSERT INTO pg_temp.legacy_reconciliation_results
        (tenant_id, import_batch_id, report_version, dimension, status, result, integrity_sha256)
      VALUES (gen_random_uuid(), gen_random_uuid(), $1, $2, $3, '{}', repeat('0', 64))
    `, [report, dimension, status]);
    const snapshot = async () => (await db.query(
      "SELECT * FROM pg_temp.legacy_reconciliation_results ORDER BY id"
    )).rows;
    const assertDimensionVersion = async () => {
      for (const dimension of newDimensions) {
        for (const report of ["legacy_reconciliation@1", "m10_parity@2", "m10_parity@10"]) {
          await assert.rejects(insert(report, dimension, "blocked"), { code: "23514", constraint: dimensionCheck });
        }
        await insert(version, dimension, "blocked");
      }
      await assert.rejects(insert(version, "invalid", "blocked"), { code: "23514", constraint: dimensionCheck });
    };
    const assertStatusDimension = async () => {
      for (const dimension of newDimensions) {
        await insert(version, dimension, "ok");
        await assert.rejects(insert(version, dimension, "invalid"), { code: "23514", constraint: statusCheck });
      }
      for (const dimension of oldDimensions) {
        for (const report of [version, "legacy_reconciliation@1", "m10_parity@2"]) {
          await assert.rejects(insert(report, dimension, "ok"), { code: "23514", constraint: statusCheck });
        }
      }
    };

    await db.query(rollback);
    const before = await definitions("pg_temp");
    for (const report of ["legacy_reconciliation@1", version, "m10_parity@2"]) {
      for (const dimension of oldDimensions) {
        for (const status of ["ready", "blocked"]) await insert(report, dimension, status);
      }
    }
    const original = await snapshot();
    await t.test("T-CHECK-01: a volta recupera os dois predicados e preserva os 36 registros", async () => {
      assert.equal(original.length, 36);
      await db.query(forward);
      assert.deepEqual(await definitions("pg_temp"), await definitions("public"));
      assert.deepEqual(await snapshot(), original);
      await db.query(rollback);
      assert.deepEqual(await definitions("pg_temp"), before);
      assert.deepEqual(await snapshot(), original);
      for (const dimension of newDimensions) {
        await assert.rejects(insert(version, dimension, "blocked"), { code: "23514", constraint: dimensionCheck });
      }
      await assert.rejects(insert(version, "counts", "ok"), { code: "23514", constraint: statusCheck });
    });

    await db.query(forward);
    await t.test("T-CHECK-02: dimensão nova exige m10_parity@1", assertDimensionVersion);
    await t.test("T-CHECK-03: ok exige uma dimensão M10 e preserva os demais estados", assertStatusDimension);
    await t.test("T-CHECK-04: volta incompatível falha sem perda de resultados ou CHECKs", async () => {
      const current = await snapshot();
      await assert.rejects(db.query(rollback), { code: "23514" });
      await db.query("ROLLBACK");
      assert.deepEqual(await snapshot(), current);
      assert.deepEqual(await definitions("pg_temp"), await definitions("public"));
    });
  } finally {
    await db.end();
  }
});
