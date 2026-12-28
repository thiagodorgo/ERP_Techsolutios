import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const table = "additional_service_catalog_items";
const primaryKey = "additional_service_catalog_items_pkey";
const priceCheck = "additional_service_catalog_items_unit_price_nonnegative_check";
const nanCheck = "additional_service_catalog_items_unit_price_not_nan_check";

async function readMigration() {
  // O montador pode recarimbar a migração sem alterar seu sufixo.
  const matching = (await readdir(migrations)).filter((name) =>
    /^\d{14}_m13_additional_service_catalog$/.test(name),
  );
  assert.equal(matching.length, 1, "deve existir uma migração para o catálogo");
  const sql = await readFile(new URL(`${matching[0]}/migration.sql`, migrations), "utf8");
  const up = sql.split(/\r?\n/).filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();
  const down = sql.split(/\r?\n/).filter((line) => line.startsWith("-- rollback: "))
    .map((line) => line.slice("-- rollback: ".length)).join("\n");
  return { up, down };
}

test("T-08E-03 · arquivo do catálogo tem ida e volta transacionais", async () => {
  const { up, down } = await readMigration();
  assert.match(up, /^BEGIN;\s+[\s\S]+\s+COMMIT;$/);
  assert.equal(down, "BEGIN;\nDROP TABLE additional_service_catalog_items;\nCOMMIT;");
});

test("T-08E-03 · migração do catálogo faz ida volta ida e confere definições", async (t) => {
  const { up, down } = await readMigration();
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória para o drill");
  const client = new Client({ connectionString });
  const schema = `m13_08e_${randomUUID().replaceAll("-", "")}`;

  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    try {
      const assertAbsent = async () => {
        const { rows } = await client.query("SELECT to_regclass($1) AS relation", [`${schema}.${table}`]);
        assert.deepEqual(rows, [{ relation: null }]);
      };
      const insert = (code: string, price: string, active: boolean) => client.query(
        `INSERT INTO ${table} (code, label, description, active, unit_price)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING code, label, description, active, unit_price::text AS unit_price`,
        [code, "Consulta sintética", "Descrição sintética", active, price],
      );
      const rejectNegative = () => assert.rejects(insert("synthetic-negative", "-0.01", true), {
        code: "23514",
        constraint: priceCheck,
      });

      await assertAbsent();
      for (const pass of ["ida", "reaplicação"]) {
        await client.query(up);

        // A prova comportamental vem antes da inspeção da definição do CHECK.
        await rejectNegative();
        await assert.rejects(insert("synthetic-nan", "NaN", true), { code: "23514", constraint: nanCheck });
        await insert("synthetic-paid", "9876543210.19", true);
        await insert("synthetic-free", "0.00", false);
        await assert.rejects(insert("synthetic-paid", "1.00", false), { code: "23505", constraint: primaryKey });

        const records = await client.query(
          `SELECT code, label, description, active, unit_price::text AS unit_price FROM ${table} ORDER BY code`,
        );
        assert.deepEqual(records.rows, [
          {
            code: "synthetic-free", label: "Consulta sintética", description: "Descrição sintética",
            active: false, unit_price: "0.00",
          },
          {
            code: "synthetic-paid", label: "Consulta sintética", description: "Descrição sintética",
            active: true, unit_price: "9876543210.19",
          },
        ], pass);

        const columns = await client.query(
          `SELECT column_name, data_type, is_nullable, column_default, numeric_precision, numeric_scale
             FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
          [schema, table],
        );
        assert.deepEqual(columns.rows, [
          ["code", "text", "NO", null, null, null],
          ["label", "text", "NO", null, null, null],
          ["description", "text", "NO", null, null, null],
          ["active", "boolean", "NO", null, null, null],
          ["unit_price", "numeric", "NO", null, 12, 2],
        ].map(([column_name, data_type, is_nullable, column_default, numeric_precision, numeric_scale]) => ({
          column_name, data_type, is_nullable, column_default, numeric_precision, numeric_scale,
        })), pass);

        const constraints = await client.query(
          `SELECT conname AS name, pg_get_constraintdef(oid) AS definition
             FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname`,
          [table],
        );
        assert.deepEqual(constraints.rows, [
          { name: primaryKey, definition: "PRIMARY KEY (code)" },
          { name: priceCheck, definition: "CHECK ((unit_price >= (0)::numeric))" },
          { name: nanCheck, definition: "CHECK ((unit_price <> 'NaN'::numeric))" },
        ], pass);

        const indexes = await client.query(
          `SELECT indexname AS name, indexdef AS definition
             FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`,
          [schema, table],
        );
        assert.deepEqual(indexes.rows.map(({ name, definition }) => ({
          name, definition: definition.replace(/\s+/g, " ").trim(),
        })), [{
          name: primaryKey,
          definition: `CREATE UNIQUE INDEX ${primaryKey} ON ${schema}.${table} USING btree (code)`,
        }], pass);

        if (pass === "ida") {
          await client.query(down);
          await assertAbsent();
        }
      }

      await client.query("BEGIN");
      try {
        await client.query(`
          ALTER TABLE ${table} DROP CONSTRAINT ${priceCheck},
            ADD CONSTRAINT ${priceCheck} CHECK (unit_price >= -0.01)
        `);
        await assert.rejects(rejectNegative(), {
          code: "ERR_ASSERTION",
          operator: "rejects",
          message: /^Missing expected rejection/,
        });
        const { rows } = await client.query(`SELECT unit_price::text AS unit_price FROM ${table} WHERE code = $1`, [
          "synthetic-negative",
        ]);
        assert.deepEqual(rows, [{ unit_price: "-0.01" }]);
        t.diagnostic("M08: a base recusou -0.01 com 23514; o predicado mutado gravou -0.01 e fez falhar a mesma asserção");
      } finally {
        await client.query("ROLLBACK");
      }
      await rejectNegative();
      await client.query(down);
      await assertAbsent();
    } finally {
      await client.query("ROLLBACK");
      await client.query(`DROP TABLE IF EXISTS ${schema}.${table}`);
      await client.query(`DROP SCHEMA ${schema}`);
    }
  } finally {
    await client.end();
  }
});
