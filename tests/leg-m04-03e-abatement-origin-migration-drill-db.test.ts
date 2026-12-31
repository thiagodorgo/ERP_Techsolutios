// Drill da migração 20270118210000_abatement_legacy_origin em base própria: o registro que já existia segue igual, todo
// prefixo quebrado é atômico, a volta comentada devolve o estado anterior e recusa quando perderia a diferença sem autor.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20270118210000_abatement_legacy_origin";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const [up, down] = sql.split(/^-- ROLLBACK.*$/m) as [string, string];
const statementsOf = (text: string) => text.split(";").map((part) => part.trim()).filter((part) => part && !/^(BEGIN|COMMIT)$/.test(part));
const body = statementsOf(up.split("\n").filter((line) => !line.startsWith("--")).join("\n"));
const back = statementsOf(down.split("\n").map((line) => line.replace(/^-- ?/, "")).join("\n"));
const connectionString = process.env.DATABASE_URL;

test("a migração é atômica, só acrescenta, e a trava do autor entra antes de a coluna aceitar vazio", () => {
  assert.equal(body.length, 4);
  assert.equal(back.length, 4);
  assert.deepEqual([(up.match(/^BEGIN;$/gm) ?? []).length, (up.match(/^COMMIT;$/gm) ?? []).length], [1, 1]);
  assert.doesNotMatch(body.join(";"), /\b(UPDATE|DELETE|INSERT|POLICY|INDEX|GRANT|TRIGGER)\b|DROP (?!NOT NULL)/);
  assert.equal(body.findIndex((statement) => statement.includes("author_check")) < body.findIndex((statement) => statement.includes("DROP NOT NULL")), true);
});

if (!connectionString) {
  test("o drill em base própria exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("drill: registro existente, prefixos, travas e volta", async (t) => {
    const name = `${decodeURIComponent(new URL(connectionString).pathname.slice(1))}_drill_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/);
    const admin = new Client({ connectionString });
    await admin.connect();
    const target = new URL(connectionString);
    target.pathname = `/${name}`;
    const db = new Client({ connectionString: target.toString() });
    t.after(async () => {
      await db.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    });
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    execFileSync(process.execPath, [createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"],
      { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    await db.connect();

    const run = async (statements: readonly string[]) => {
      await db.query("BEGIN");
      try { for (const statement of statements) await db.query(statement); await db.query("COMMIT"); }
      catch (error) { await db.query("ROLLBACK"); throw error; }
    };
    /** Coluna, travas, índices, política e gatilho: tudo o que a migração pode mudar e tudo o que não pode. */
    const shape = async () => JSON.stringify((await db.query(`SELECT
      (SELECT json_agg(json_build_array(column_name, is_nullable, column_default) ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'financial_title_abatements') AS columns,
      (SELECT json_agg(json_build_array(conname, pg_get_constraintdef(oid)) ORDER BY conname) FROM pg_constraint WHERE conrelid = 'financial_title_abatements'::regclass) AS checks,
      (SELECT json_agg(indexdef ORDER BY indexname) FROM pg_indexes WHERE tablename = 'financial_title_abatements') AS indexes,
      (SELECT json_agg(json_build_array(policyname, qual, with_check)) FROM pg_policies WHERE tablename = 'financial_title_abatements') AS policies,
      (SELECT json_agg(tgname ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'financial_title_abatements'::regclass AND NOT tgisinternal) AS triggers,
      (SELECT json_build_array(relrowsecurity, relforcerowsecurity) FROM pg_class WHERE oid = 'financial_title_abatements'::regclass) AS rls`)).rows[0]);
    const after = await shape();
    await run(back);
    const before = await shape();
    assert.notEqual(before, after);

    const one = async (text: string, values: unknown[]) => (await db.query(text, values)).rows[0].id as string;
    const slug = `m0403e-${randomUUID().slice(0, 8)}`;
    const tenant = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", [slug]);
    const account = await one("INSERT INTO financial_accounts (tenant_id, name, kind, updated_at) VALUES ($1, 'Conta sintética', 'bank', now()) RETURNING id", [tenant]);
    const settled = async () => {
      const title = await one(`INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount, abatement_amount, status, competencia)
        VALUES ($1, 'receivable', 'customer', 'Cliente sintético', 100, 'BRL', now(), now(), 60, 40, 'paid', '2027-01') RETURNING id`, [tenant]);
      const entry = await one(`INSERT INTO financial_entries (tenant_id, account_id, title_id, direction, amount, currency, payment_method, occurred_at, competencia)
        VALUES ($1, $2, $3, 'in', 60, 'BRL', 'pix', now(), '2027-01') RETURNING id`, [tenant, account, title]);
      return [tenant, title, entry];
    };
    const existing = await one("INSERT INTO financial_title_abatements (tenant_id, title_id, settlement_entry_id, amount, reason, created_by) VALUES ($1, $2, $3, 40, 'Anterior', gen_random_uuid()) RETURNING id", await settled());
    const kept = async () => (await db.query("SELECT to_jsonb(a) - 'origin' AS row FROM financial_title_abatements a WHERE id = $1", [existing])).rows[0].row;
    const original = await kept();

    for (let size = 0; size <= body.length; size += 1) {
      await assert.rejects(run([...body.slice(0, size), "SELECT * FROM falha_de_proposito"]), /falha_de_proposito/);
      assert.equal(await shape(), before, `prefixo ${size} não deixa resíduo`);
    }
    await run(body);
    assert.equal(await shape(), after);
    assert.deepEqual(await kept(), original, "o registro anterior não muda");
    assert.equal((await db.query("SELECT origin FROM financial_title_abatements WHERE id = $1", [existing])).rows[0].origin, "standard");

    const insert = async (columns: string, values: string, params: unknown[]) =>
      db.query(`INSERT INTO financial_title_abatements (tenant_id, title_id, settlement_entry_id, amount, reason${columns}) VALUES ($1, $2, $3, 40, 'Sintético'${values})`, params);
    const keys = await settled();
    await assert.rejects(insert("", "", keys), /author_check/);
    await assert.rejects(insert(", origin, created_by", ", 'outra', gen_random_uuid()", keys), /origin_check/);
    await assert.rejects(insert(", origin, reverses_abatement_id", ", 'legacy', $4", [...keys, existing]), /origin_check/);
    await insert(", origin", ", 'legacy'", keys);

    await assert.rejects(run(back), /null values/, "a volta não perde a diferença sem autor em silêncio");
    assert.equal(await shape(), after);
  });
}
