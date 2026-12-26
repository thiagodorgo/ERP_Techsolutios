// T-TP-16: ensaio da migração em banco isolado, com dados anteriores à tabela nova.
import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261226010000_yard_transfers";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const connectionString = process.env.DATABASE_URL?.trim();

test("T-TP-16: migração, corte, volta e nova subida preservam os dados", async () => {
  assert.ok(connectionString, "DATABASE_URL é necessária para o drill");
  const databaseName = `troca_drill_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const url = new URL(connectionString);
  url.pathname = `/${databaseName}`;
  const admin = new pg.Client({ connectionString });
  const client = new pg.Client({ connectionString: url.toString() });
  let created = false;
  let connected = false;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    created = true;
    const prisma = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prisma, "migrate", "deploy"], {
      cwd: root, env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe", timeout: 900_000,
    });
    await client.connect();
    connected = true;
    const exists = async () => (await client.query("SELECT to_regclass('public.yard_transfers') AS name")).rows[0].name;
    const rollback = `BEGIN; DROP TABLE "yard_transfers"; DROP FUNCTION public."yard_transfers_guard_mutation"(); COMMIT;`;
    assert.equal(await exists(), "yard_transfers");
    const index = await client.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'yard_transfers_one_open_per_process'`);
    assert.equal(index.rows.length, 1);
    assert.equal(index.rows[0].indexdef.replace(/\s+/g, " "),
      "CREATE UNIQUE INDEX yard_transfers_one_open_per_process ON public.yard_transfers USING btree (tenant_id, process_id) WHERE (status = 'IN_TRANSIT'::text)");
    const policy = await client.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.yard_transfers'::regclass`);
    assert.deepEqual(policy.rows[0], { relrowsecurity: true, relforcerowsecurity: true });
    await client.query(rollback);
    assert.equal(await exists(), null);

    const tenant = (await client.query(`INSERT INTO tenants (name, slug) VALUES ('Ensaio', $1) RETURNING id`, [databaseName])).rows[0].id;
    const profile = (await client.query(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES ($1, 'P', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`, [tenant])).rows[0].id;
    await client.query(`INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority)
      VALUES ($1, $2, 'ENS0001', 'ACTIVE_CUSTODY', 'Órgão')`, [tenant, profile]);

    // Captura todas as tabelas antigas, não apenas a tabela de processos.
    const snapshot = async () => {
      const tables = (await client.query<{ tablename: string }>(`SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'yard_transfers' ORDER BY tablename`)).rows;
      const result: Record<string, unknown> = {};
      for (const { tablename } of tables) {
        const escaped = tablename.replaceAll('"', '""');
        result[tablename] = (await client.query(`SELECT count(*)::int AS count,
          md5(COALESCE(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text), '')) AS digest FROM public."${escaped}" t`)).rows[0];
      }
      return result;
    };
    const before = await snapshot();
    for (const anchor of ['\nCREATE FUNCTION public."yard_transfers_guard_mutation"', '\nALTER TABLE "yard_transfers" ENABLE ROW LEVEL SECURITY', '\nCOMMIT;']) {
      const cut = sql.indexOf(anchor);
      assert.ok(cut > 0, `âncora ausente: ${anchor}`);
      try {
        await client.query(`${sql.slice(0, cut)}\nSELECT 1/0;`);
        assert.fail("o corte deveria abortar");
      } catch (error) {
        assert.equal((error as { code?: string }).code, "22012");
      } finally {
        await client.query("ROLLBACK");
      }
      assert.equal(await exists(), null);
      assert.deepEqual(await snapshot(), before);
    }
    await client.query(sql);
    assert.equal(await exists(), "yard_transfers");
    // A tabela só fica visível a outra conexão se a transação foi confirmada.
    const observer = new pg.Client({ connectionString: url.toString() });
    await observer.connect();
    try {
      const visible = await observer.query("SELECT to_regclass('public.yard_transfers') AS name");
      assert.equal(visible.rows[0].name, "yard_transfers");
    } finally {
      await observer.end();
    }
    assert.deepEqual(await snapshot(), before);
    await client.query(rollback);
    assert.equal(await exists(), null);
    assert.deepEqual(await snapshot(), before);
    await client.query(sql);
    assert.equal(await exists(), "yard_transfers");
    assert.deepEqual(await snapshot(), before);
  } finally {
    if (connected) await client.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});
