import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const directory = new URL("../prisma/migrations/", import.meta.url);
const collectionGrantRepair = "20270114060000_globalize_collection_exception_grant";
const drills = {
  "20270110150004_fleet_maintenance_damage": ["damages", "maintenance_orders"],
  "20270111030000_d15soc_profile_yard_percentage": ["payout_rules"],
  "20270111040000_checklist_collection_web": ["checklist_runs"],
  "20270111050000_add_legacy_cutover_operational_mode": ["legacy_cutover_states"],
  "20270111050100_add_legacy_cutover_admissions": ["legacy_cutover_admissions"],
  "20270111050200_add_legacy_cutover_preparation": ["legacy_cutover_states"],
  "20270111080000_add_legacy_cutover_notices": ["legacy_cutover_notices"],
  "20270112000000_add_purchase_order_received_status": ["purchase_orders"],
  [collectionGrantRepair]: ["roles", "permissions", "role_permissions", "user_permission_grants"],
} as const;

async function snapshot(db: Client, tables: readonly string[]) {
  const query = (sql: string) => db.query(sql, [tables]).then(({ rows }) => rows);
  const relations = await query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY c.relname
  `);
  const columns = await query(`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY($1::text[])
    ORDER BY table_name, ordinal_position
  `);
  const definitions = await query(`
    SELECT c.relname AS relation, 'constraint' AS kind, p.conname AS name, pg_get_constraintdef(p.oid) AS definition
    FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
    UNION ALL
    SELECT c.relname, 'trigger', t.tgname, pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname = 'public' AND c.relname = ANY($1::text[])
    UNION ALL
    SELECT tablename, 'index', indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = ANY($1::text[])
    UNION ALL
    SELECT tablename, 'policy', policyname, concat(cmd, '|', qual, '|', with_check) FROM pg_policies
    WHERE schemaname = 'public' AND tablename = ANY($1::text[])
    ORDER BY 1, 2, 3
  `);
  const functions = (await db.query(`
    SELECT p.proname, pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])
    ORDER BY p.proname, pg_get_function_identity_arguments(p.oid)
  `, [[
    "payout_rules_guard_yard_percentage", "payout_check_rule", "payout_charge_assert_balance",
    "checklist_runs_collection_justification_immutable",
  ]])).rows;
  const permission = (await db.query(`
    SELECT p.key, r.key AS role, r.tenant_id FROM permissions p
    LEFT JOIN role_permissions rp ON rp.permission_id = p.id
    LEFT JOIN roles r ON r.id = rp.role_id
    WHERE p.key = 'checklist_runs:execute_collection_exception' ORDER BY r.key, r.tenant_id
  `)).rows;
  const cutover = tables.includes("legacy_cutover_states")
    ? (await db.query("SELECT to_jsonb(s) AS state FROM public.legacy_cutover_states s ORDER BY tenant_id, import_batch_id")).rows
    : [];
  return { relations, columns, definitions, functions, permission, cutover };
}

async function seedFrozenCutover(db: Client): Promise<void> {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  await db.query("BEGIN");
  try {
    await db.query("INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Drill AB', 'trem-ab-drill')", [tenantId]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    await db.query(`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, target_yard_legacy_id)
      VALUES ($1, $2, 'fixture', 'v1', 'v2', 'v1', 'archive', 'yard-a')
    `, [batchId, tenantId]);
    await db.query(`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, phase)
      VALUES ($1, $2, 'ab-drill', repeat('a', 64), repeat('b', 64), repeat('c', 40), 'v1', 'v2', true, 'BEFORE_OPEN')
    `, [tenantId, batchId]);
    await db.query(`
      UPDATE public.legacy_cutover_states SET t0 = $3, rehearsal_measurement = $4
      WHERE tenant_id = $1 AND import_batch_id = $2
    `, [tenantId, batchId, "2027-01-01T03:42:15.271Z", {
      execution_ref: "ab-drill", phase_durations_ms: [2], tests_and_acceptance_ms: 3, agreed_window_ms: 10,
    }]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

test("AB: cada prefixo abortado restaura o catálogo e as concessões", { timeout: 900_000 }, async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL é necessária no backend-postgres");
  const database = `trem_ab_drill_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: databaseUrl });
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  const catalog = createPrismaClient(databaseUrl);
  const ordered = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name).sort();
  for (const name of Object.keys(drills)) assert.ok(ordered.includes(name), name);

  await admin.connect();
  try {
    await withRoleCatalogLock(catalog, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      for (const name of ordered) {
        const sql = readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");
        if (Object.hasOwn(drills, name)) {
          const tables = drills[name as keyof typeof drills];
          await context.test(name, async () => {
            const statements = splitStatements(sql);
            assert.equal(statements[0]?.code, "BEGIN");
            assert.equal(statements.at(-1)?.code, "COMMIT");
            const body = statements.slice(1, -1);
            if (name === "20270111040000_checklist_collection_web") {
              await db.query(`
                INSERT INTO roles (key, name, scope)
                SELECT key, key, 'tenant' FROM unnest($1::text[]) AS fixture(key)
                WHERE NOT EXISTS (SELECT 1 FROM roles WHERE roles.key = fixture.key AND tenant_id IS NULL)
              `, [["super_admin", "tenant_admin", "manager", "legacy_unit_manager", "legacy_yard_supervisor", "legacy_unit_authority_manager"]]);
            }
            if (name === "20270111050000_add_legacy_cutover_operational_mode") await seedFrozenCutover(db);
            if (name === collectionGrantRepair) {
              const tenantId = randomUUID();
              await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Drill coleta', 'drill-grant-coleta')", [tenantId]);
              await db.query(`
                WITH local_role AS (
                  INSERT INTO roles (key, name, scope, tenant_id)
                  VALUES ('manager', 'Gestor local', 'tenant', $1) RETURNING id
                )
                INSERT INTO role_permissions (role_id, permission_id)
                SELECT local_role.id, p.id FROM local_role CROSS JOIN permissions p
                WHERE p.key = 'checklist_runs:execute_collection_exception'
              `, [tenantId]);
            }
            const baseline = await snapshot(db, tables);
            for (let prefix = 1; prefix <= body.length; prefix++) {
              await db.query("BEGIN");
              try {
                for (const { text } of body.slice(0, prefix)) await db.query(text);
                await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
              } finally {
                await db.query("ROLLBACK");
              }
              assert.deepEqual(await snapshot(db, tables), baseline, `prefixo ${prefix}`);
            }
            await db.query(sql);
            const committed = await snapshot(db, tables);
            assert.notDeepEqual(committed, baseline, "o commit deve mudar o catálogo");
            if (name === "20270112000000_add_purchase_order_received_status") {
              assert.deepEqual(committed, {
                ...baseline,
                definitions: baseline.definitions.map((definition) =>
                  definition.name === "purchase_orders_status_check"
                    ? { ...definition, definition: definition.definition.replace("'ordered'::text, 'canceled'::text", "'ordered'::text, 'received'::text, 'canceled'::text") }
                    : definition),
              });
            }
            if (name === "20270111050000_add_legacy_cutover_operational_mode") {
              assert.deepEqual(committed.cutover.map(({ state }) => state.operational_mode), ["FROZEN_FOR_LOAD"]);
            }
            if (name === "20270111040000_checklist_collection_web") {
              assert.deepEqual(committed.permission.map(({ role }) => role), [
                "legacy_unit_manager", "manager", "super_admin", "tenant_admin",
              ]);
            }
            if (name === collectionGrantRepair) {
              assert.deepEqual(committed.permission, baseline.permission.filter(({ tenant_id }) => tenant_id === null));
            }
          });
        } else {
          await db.query(sql);
        }
        if (name === collectionGrantRepair) break;
      }
    } finally {
      await db.end();
      await withRoleCatalogLock(catalog, () => admin.query(`DROP DATABASE "${database}"`));
    }
  } finally {
    await Promise.all([admin.end(), catalog.$disconnect()]);
  }
});
