
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const migrations = path.resolve("prisma/migrations");
const resolve = createRequire(import.meta.url).resolve;

const base = "20270110135801_fiscal_sequences_cte";
const cancel = "20270110135802_fiscal_cte_cancel";

function deployPrefix(url: string, first: string): void {
  const root = mkdtempSync(path.join(tmpdir(), "cte-cancel-prefix-"));
  const prefix = path.join(root, "migrations");
  mkdirSync(prefix);
  for (const name of readdirSync(migrations)) {
    if (name < first || name === "migration_lock.toml") {
      cpSync(path.join(migrations, name), path.join(prefix, name), { recursive: true });
    }
  }
  const config = path.join(root, "prisma.config.mjs");
  writeFileSync(config, [
    `import * as lib from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};`,
    "const defineConfig = lib.defineConfig ?? lib.default.defineConfig;",
    `export default defineConfig({ schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))},`,
    `migrations: { path: ${JSON.stringify(prefix)} }, datasource: { url: process.env.DATABASE_URL } });`,
  ].join("\n"));
  execFileSync(process.execPath, [resolve("prisma/build/index.js"), "migrate", "deploy", "--config", config], {
    env: { ...process.env, DATABASE_URL: url }, stdio: "pipe", timeout: 600_000,
  });
}

async function checkRollbackAndApply(db: Client, directory: string, firstTable: string): Promise<void> {
  const name = `public.${firstTable}`;
  const visible = async () => (await db.query("SELECT to_regclass($1)::text AS name", [name])).rows[0]?.name;
  assert.equal(await visible(), null);
  const sql = readFileSync(path.join(migrations, directory, "migration.sql"), "utf8");
  const commands = splitStatements(sql).map(({ text }: { text: string }) => text.trim());
  const firstDdl = commands.findIndex((statement) => statement.startsWith(`CREATE TABLE public.${firstTable} (`));
  assert.ok(firstDdl > 0);
  await db.query(commands.slice(0, firstDdl + 1).join(";\n"));
  assert.equal(await visible(), firstTable);
  await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
  await db.query("ROLLBACK");
  assert.equal(await visible(), null);
  await db.query(sql);
  assert.equal(await visible(), firstTable);
}

test("T-12 / T04B-12 migrações do CT-e revertem DDL parcial e preservam o catálogo final", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  assert.ok(base < cancel);
  const admin = new Client({ connectionString: url });
  const databaseName = `cte_drill_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(url);
  target.pathname = `/${databaseName}`;
  await admin.connect();
  let created = false;
  let db: Client | undefined;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    created = true;
    deployPrefix(target.href, base);
    db = new Client({ connectionString: target.href });
    await db.connect();
    await checkRollbackAndApply(db, base, "fiscal_sequences");
    await checkRollbackAndApply(db, cancel, "fiscal_cte_cancel_actions");

    const expectedIndexes = [
      {
        name: "fiscal_charge_uses_one_active",
        definition: "CREATE UNIQUE INDEX fiscal_charge_uses_one_active ON public.fiscal_charge_uses USING btree (tenant_id, charge_id) WHERE (released_at IS NULL)",
      },
      {
        name: "fiscal_cte_active_process_key",
        definition: "CREATE UNIQUE INDEX fiscal_cte_active_process_key ON public.fiscal_cte_documents USING btree (tenant_id, process_id) WHERE (status <> ALL (ARRAY['REJECTED'::text, 'CANCELLED'::text]))",
      },
      {
        name: "fiscal_cte_cancel_actions_open_key",
        definition: "CREATE UNIQUE INDEX fiscal_cte_cancel_actions_open_key ON public.fiscal_cte_cancel_actions USING btree (tenant_id, document_id) WHERE (state = ANY (ARRAY['PENDING'::text, 'UNKNOWN'::text]))",
      },
    ];
    assert.deepEqual((await db.query(`
      SELECT indexname AS name,indexdef AS definition FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY($1) ORDER BY indexname
    `, [expectedIndexes.map(({ name }) => name)])).rows, expectedIndexes);
    const expectedChecks = [
      { name: "fiscal_cte_cancel_actions_actor_fkey", definition: "FOREIGN KEY (tenant_id, actor_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT" },
      { name: "fiscal_cte_cancel_actions_document_fkey", definition: "FOREIGN KEY (tenant_id, document_id) REFERENCES fiscal_cte_documents(tenant_id, id) ON DELETE RESTRICT" },
      { name: "fiscal_cte_cancel_actions_generation_chk", definition: "CHECK ((generation > 0))" },
      { name: "fiscal_cte_cancel_actions_reason_chk", definition: "CHECK ((NULLIF(btrim(reason), ''::text) IS NOT NULL))" },
      { name: "fiscal_cte_cancel_actions_state_chk", definition: "CHECK ((state = ANY (ARRAY['PENDING'::text, 'UNKNOWN'::text, 'COMPLETED'::text, 'FAILED'::text])))" },
      { name: "fiscal_cte_documents_amount_chk", definition: "CHECK ((total_amount > (0)::numeric))" },
      { name: "fiscal_cte_documents_cancel_action_fkey", definition: "FOREIGN KEY (tenant_id, id, cancel_action_id) REFERENCES fiscal_cte_cancel_actions(tenant_id, document_id, id) ON DELETE RESTRICT" },
      { name: "fiscal_cte_documents_cancelled_at_chk", definition: "CHECK (((status <> 'CANCELLED'::text) OR (cancelled_at IS NOT NULL)))" },
      { name: "fiscal_cte_documents_status_chk", definition: "CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'REJECTED'::text, 'CANCELLED'::text])))" },
    ];
    assert.deepEqual((await db.query(`
      SELECT conname AS name,pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace AND conname = ANY($1) ORDER BY conname
    `, [expectedChecks.map(({ name }) => name)])).rows, expectedChecks);
    const relationNames = ["fiscal_charge_uses", "fiscal_cte_cancel_actions", "fiscal_cte_documents", "fiscal_cte_items", "fiscal_sequences"];
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual((await db.query(`
      SELECT c.relname AS name,c.relrowsecurity AS enabled,c.relforcerowsecurity AS forced,
        p.policyname AS policy,p.cmd,p.qual,p.with_check
      FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname AND p.schemaname = 'public'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) ORDER BY c.relname
    `, [relationNames])).rows, relationNames.map((name) => ({
      name, enabled: true, forced: true, policy: `${name}_tenant_isolation`, cmd: "ALL", qual: predicate, with_check: predicate,
    })));
    assert.deepEqual((await db.query(`
      SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition
      FROM pg_trigger WHERE tgrelid = 'public.fiscal_cte_cancel_actions'::regclass AND NOT tgisinternal
    `)).rows, [{
      name: "fiscal_cte_cancel_action_immutable", enabled: "O",
      definition: "CREATE TRIGGER fiscal_cte_cancel_action_immutable BEFORE DELETE OR UPDATE ON public.fiscal_cte_cancel_actions FOR EACH ROW EXECUTE FUNCTION fiscal_cte_cancel_action_immutable()",
    }]);
  } finally {
    await db?.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});
