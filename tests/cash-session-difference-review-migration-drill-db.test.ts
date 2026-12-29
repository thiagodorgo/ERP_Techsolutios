import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migration = "20270107233200_cash_session_difference_review";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const constraint = "financial_cash_sessions_review_all_or_none";
const reviewColumns = ["difference_reviewed_by", "difference_reviewed_at", "difference_review_note"];

function readMigration() {
  const matches = readdirSync(migrations).filter((name) => /^\d{14}_cash_session_difference_review$/.test(name));
  assert.equal(matches.length, 1, "deve existir uma única migração cash_session_difference_review");
  assert.equal(matches[0], migration);
  const sql = readFileSync(new URL(`${migration}/migration.sql`, migrations), "utf8");
  return {
    sql,
    statements: splitStatements(sql),
    rollback: sql.split(/\r?\n/).filter((line) => line.startsWith("-- rollback: "))
      .map((line) => line.slice("-- rollback: ".length)).join("\n"),
  };
}

test("a migracao da marca de conferencia abre e fecha a propria transacao", () => {
  const { statements, rollback } = readMigration();
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code, statements.length], ["BEGIN", "COMMIT", 4]);
  assert.ok(rollback, "a migração deve documentar a volta");
});

async function reviewCatalog(db: Client) {
  const columns = await db.query(`
    SELECT attname AS name, format_type(atttypid, atttypmod) AS type,
           attnotnull AS required, atthasdef AS "hasDefault"
      FROM pg_attribute
     WHERE attrelid = 'public.financial_cash_sessions'::regclass
       AND NOT attisdropped AND attname = ANY($1::name[])
     ORDER BY attnum`, [reviewColumns]);
  const checks = await db.query(`
    SELECT conname AS name, contype AS type, convalidated AS validated,
           pg_get_constraintdef(oid, true) AS definition
      FROM pg_constraint
     WHERE conrelid = 'public.financial_cash_sessions'::regclass AND conname = $1`, [constraint]);
  return { columns: columns.rows, checks: checks.rows };
}

async function seedClosedCashSession(db: Client) {
  const label = randomUUID();
  const opener = randomUUID();
  const { rows: [tenant] } = await db.query("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", [label]);
  const { rows: [account] } = await db.query(
    "INSERT INTO financial_accounts (tenant_id, name, kind, currency) VALUES ($1, $2, 'cash', 'BRL') RETURNING id",
    [tenant.id, label],
  );
  const { rows: [branch] } = await db.query(
    "INSERT INTO branches (tenant_id, name, code, kind) VALUES ($1, 'Filial de caixa', $2, 'FILIAL') RETURNING id",
    [tenant.id, label],
  );
  const { rows: [yard] } = await db.query(
    "INSERT INTO yards (tenant_id, name, address, branch_id) VALUES ($1, $2, 'Rua de teste', $3) RETURNING id", [tenant.id, label, branch.id],
  );
  const { rows: [session] } = await db.query(`
    INSERT INTO financial_cash_sessions
      (tenant_id, yard_id, account_id, status, opening_amount, expected_amount, counted_amount,
       difference_amount, difference_justification, opened_by, closed_by, closed_at)
    VALUES ($1, $2, $3, 'closed', 10, 24, 25, 1, 'Sobra na contagem', $4, $4, now())
    RETURNING id`, [tenant.id, yard.id, account.id, opener]);
  return session.id as string;
}

test("tres colunas, todas ou nenhuma", async () => {
  const { sql, statements, rollback } = readMigration();
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "Defina DATABASE_URL para um PostgreSQL descartável com CREATE DATABASE");
  const admin = new Client({ connectionString: connection });
  const database = `cash_review_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(connection);
  target.pathname = `/${database}`;
  const db = new Client({ connectionString: target.toString() });
  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    created = true;
    const prisma = createRequire(import.meta.url).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prisma, "migrate", "deploy"], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, DATABASE_URL: target.toString() },
      timeout: 600_000,
    });
    await db.connect();

    const id = await seedClosedCashSession(db);
    const full = [randomUUID(), "2026-12-28T04:00:00.123456Z", "Conferida com o comprovante"] as const;
    const updateReview = (values: readonly (string | null)[]) => db.query(`
      UPDATE financial_cash_sessions
         SET difference_reviewed_by = $1, difference_reviewed_at = $2, difference_review_note = $3
       WHERE id = $4`, [...values, id]);

    for (const mask of [1, 2, 3, 4, 5, 6]) {
      const partial = full.map((value, index) => (mask & (1 << index)) ? value : null);
      await assert.rejects(updateReview(partial), { code: "23514", constraint }, `combinação parcial ${mask}`);
    }

    const catalog = await reviewCatalog(db);
    assert.deepEqual(catalog, {
      columns: [
        { name: "difference_reviewed_by", type: "uuid", required: false, hasDefault: false },
        { name: "difference_reviewed_at", type: "timestamp(6) with time zone", required: false, hasDefault: false },
        { name: "difference_review_note", type: "character varying(500)", required: false, hasDefault: false },
      ],
      checks: [{
        name: constraint, type: "c", validated: true,
        definition: "CHECK (difference_reviewed_by IS NULL AND difference_reviewed_at IS NULL AND difference_review_note IS NULL"
          + " OR difference_reviewed_by IS NOT NULL AND difference_reviewed_at IS NOT NULL AND difference_review_note IS NOT NULL)",
      }],
    });

    assert.equal((await updateReview(full)).rowCount, 1);
    const readReview = () => db.query(`
      SELECT difference_reviewed_by AS reviewer,
             to_char(difference_reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS instant,
             difference_review_note AS note, difference_amount::text AS difference,
             difference_justification AS justification
        FROM financial_cash_sessions WHERE id = $1`, [id]);
    const reviewed = { reviewer: full[0], instant: full[1], note: full[2], difference: "1.00", justification: "Sobra na contagem" };
    assert.deepEqual((await readReview()).rows, [reviewed]);

    await assert.rejects(db.query(rollback), /Existem marcas de conferencia/);
    await db.query("ROLLBACK");
    assert.deepEqual((await readReview()).rows, [reviewed], "a volta recusada preserva a marca");
    assert.equal((await updateReview([null, null, null])).rowCount, 1);
    await db.query(rollback);
    const emptyCatalog = { columns: [], checks: [] };
    assert.deepEqual(await reviewCatalog(db), emptyCatalog);

    // Execute cada prefixo real, incluindo o BEGIN do arquivo e excluindo o COMMIT.
    for (let end = 2; end < statements.length; end += 1) {
      try {
        for (const statement of statements.slice(0, end)) await db.query(statement.text);
        await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      } finally {
        await db.query("ROLLBACK");
      }
      assert.deepEqual(await reviewCatalog(db), emptyCatalog, `resto após prefixo ${end - 1}`);
      const { rows } = await db.query(`
        SELECT difference_amount::text AS difference, difference_justification AS justification
        FROM financial_cash_sessions WHERE id = $1`, [id]);
      assert.deepEqual(rows, [{ difference: reviewed.difference, justification: reviewed.justification }]);
    }

    await db.query(sql);
    assert.deepEqual(await reviewCatalog(db), catalog, "a reaplicação repõe o mesmo catálogo");
    assert.deepEqual((await readReview()).rows, [{ ...reviewed, reviewer: null, instant: null, note: null }]);
  } finally {
    try {
      await db.end();
      if (created) await admin.query(`DROP DATABASE "${database}"`);
    } finally {
      await admin.end();
    }
  }
});
