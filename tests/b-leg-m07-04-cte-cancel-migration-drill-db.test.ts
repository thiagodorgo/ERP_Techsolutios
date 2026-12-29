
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

async function seedLegacyNfse(db: Client, slug: string) {
  async function id(sql: string, values: unknown[]): Promise<string> {
    const { rows } = await db.query<{ id: string }>(sql, values);
    assert.ok(rows[0]?.id);
    return rows[0].id;
  }
  const tenant = await id("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id", [slug]);
  const actor = await id("INSERT INTO users (tenant_id,name,email) VALUES ($1,'Operador',$2) RETURNING id", [tenant, `${slug}@test.invalid`]);
  const yard = await id("INSERT INTO yards (tenant_id,name,address,city_ibge_code) VALUES ($1,'Pátio','Rua X, 1','3550308') RETURNING id", [tenant]);
  const profile = await id(`
    INSERT INTO jurisdiction_profiles (tenant_id,name,scope,daily_model,daily_cap)
    VALUES ($1,'Perfil','PUBLIC_AGREEMENT','ROLLING_24H','SIX_MONTHS') RETURNING id
  `, [tenant]);
  const process = await id(`
    INSERT INTO impound_processes (tenant_id,profile_id,yard_id,origin_authority,vehicle_unidentified,unidentified_reason,status)
    VALUES ($1,$2,$3,'Autoridade sintética',true,'Placa adulterada','ACTIVE_CUSTODY') RETURNING id
  `, [tenant, profile, yard]);
  const classification = await id(`
    INSERT INTO fiscal_service_classifications (tenant_id,service_code,description,created_by,updated_by)
    VALUES ($1,'06.04','Serviço sintético',$2,$2) RETURNING id
  `, [tenant, actor]);
  const rule = await id(`
    INSERT INTO fiscal_tax_rules (tenant_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,created_by)
    VALUES ($1,$2,'YARD','MUNICIPAL','ISS',5,'1',$3) RETURNING id
  `, [tenant, yard, actor]);
  const issuer = await id(`
    INSERT INTO tenant_fiscal_settings (tenant_id,scope_type,issuer_document,issuer_municipality_code,credential_secret_ref,created_by)
    VALUES ($1,'TENANT','00000000000000','3550308','synthetic-not-a-secret',$2) RETURNING id
  `, [tenant, actor]);

  async function document(status: "DRAFT" | "REJECTED") {
    const charge = await id(`
      INSERT INTO process_charges (tenant_id,process_id,kind,unit_amount,total_amount)
      VALUES ($1,$2,'ADDITIONAL',100.00,100.00) RETURNING id
    `, [tenant, process]);
    const note = await id(`
      INSERT INTO fiscal_documents (
        tenant_id,process_id,charge_id,yard_id,status,total_amount,recipient_role,recipient_snapshot,
        classification_id,tax_rule_id,issuer_setting_id,service_snapshot,actor_id,client_action_id,payload_digest,
        dispatch_state,created_by,updated_by
      )
      VALUES ($1,$2,$3,$4,$5,100.00,'OWNER','{}',$6,$7,$8,'{}',$9,$10,repeat('d',64),$11,$9,$9) RETURNING id
    `, [tenant, process, charge, yard, status, classification, rule, issuer, actor, randomUUID(), status === "DRAFT" ? "PENDING" : "REJECTED"]);
    return { tenant_id: tenant, charge_id: charge, document_id: note };
  }
  return { active: await document("DRAFT"), terminal: await document("REJECTED") };
}

async function checkRollbackAndApply(db: Client, directory: string, firstTable: string, checkBackfillRollback = false): Promise<void> {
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
  if (checkBackfillRollback) {
    assert.equal(commands.at(-1)?.replace(/;$/, "").trim(), "COMMIT");
    await db.query(commands.slice(0, -1).join(";\n"));
    assert.equal(await visible(), firstTable);
    await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
    await db.query("ROLLBACK");
    assert.equal(await visible(), null);
  }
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
    const north = await seedLegacyNfse(db, "cte-synthetic-one");
    const south = await seedLegacyNfse(db, "cte-synthetic-two");
    const sourceBefore = (await db.query(
      "SELECT tenant_id,id,charge_id,status,total_amount FROM fiscal_documents ORDER BY id",
    )).rows;
    await checkRollbackAndApply(db, base, "fiscal_sequences", true);
    assert.deepEqual((await db.query(
      "SELECT tenant_id,id,charge_id,status,total_amount FROM fiscal_documents ORDER BY id",
    )).rows, sourceBefore);
    const fresh = await seedLegacyNfse(db, "cte-synthetic-three");
    const activeUses = (await db.query(`
      SELECT tenant_id,charge_id,document_id FROM fiscal_charge_uses
      WHERE released_at IS NULL AND document_type = 'NFSE' ORDER BY document_id
    `)).rows;
    const expected = [north.active, south.active, fresh.active].sort((a, b) => a.document_id.localeCompare(b.document_id));
    assert.deepEqual(activeUses, expected, "T-13d migração ocupa o acervo ativo e a escrita NFS-e posterior");
    assert.equal((await db.query("SELECT count(*)::int AS count FROM fiscal_charge_uses")).rows[0]?.count, 3);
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
