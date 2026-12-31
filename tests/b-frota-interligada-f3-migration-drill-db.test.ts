import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const directory = new URL("../prisma/migrations/", import.meta.url);
const HISTORY = "20270118100000_vehicle_base_yard_history";
const CARDS = "20270118100100_fleet_cards";

/** O que cada migração instala no catálogo. */
const drills = new Map<string, readonly string[]>([
  [HISTORY, [
    "table:vehicle_base_yard_history",
    "policy:vehicle_base_yard_history.vehicle_base_yard_history_tenant_isolation",
    "index:vehicle_base_yard_history_tenant_id_vehicle_id_effective_at_idx",
    "index:vehicle_base_yard_history_tenant_id_base_yard_id_idx",
    "function:vehicle_base_yard_history_record()",
    "trigger:vehicles.vehicles_record_new_base_yard",
    "trigger:vehicles.vehicles_record_base_yard_change",
  ]],
  [CARDS, [
    "table:fleet_cards",
    "policy:fleet_cards.fleet_cards_tenant_isolation",
    "index:fleet_cards_tenant_id_id_key",
    "index:fleet_cards_tenant_id_label_key_key",
    "constraint:fleet_cards.fleet_cards_no_number_check",
    "constraint:fleet_cards.fleet_cards_last_digits_check",
    "constraint:fleet_cards.fleet_cards_days_check",
    "column:fuel_logs.fleet_card_id",
    "constraint:fuel_logs.fuel_logs_tenant_id_fleet_card_id_fkey",
    "constraint:fuel_logs.fuel_logs_fleet_card_mode_check",
    "index:fuel_logs_tenant_id_fleet_card_id_payment_due_date_idx",
  ]],
]);

/** A volta escrita no cabeçalho da migração. */
const rollbackOf = (sql: string) => [...sql.matchAll(/^--   (.+;)\r?$/gm)].map(([, statement]) => statement!);

async function snapshot(db: Client) {
  const { rows } = await db.query<{ key: string; definition: string }>(`
    SELECT 'table:' || c.relname AS key,
      jsonb_build_array(c.relkind, c.relrowsecurity, c.relforcerowsecurity)::text AS definition
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    UNION ALL
    SELECT 'column:' || c.relname || '.' || a.attname,
      jsonb_build_array(format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid))::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint:' || c.relname || '.' || p.conname, pg_get_constraintdef(p.oid)
    FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid
    WHERE c.relnamespace = 'public'::regnamespace AND p.contype <> 't'
    UNION ALL
    SELECT 'index:' || indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'policy:' || tablename || '.' || policyname, concat(cmd, '|', qual, '|', with_check)
    FROM pg_policies WHERE schemaname = 'public'
    UNION ALL
    SELECT 'trigger:' || c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
    UNION ALL
    SELECT 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind <> 'a'
    ORDER BY 1
  `);
  return new Map(rows.map(({ key, definition }) => [key, definition]));
}

test("F3: cada prefixo abortado restaura o catálogo; carga inicial, gatilhos e volta", { timeout: 900_000 }, async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL é necessária no backend-postgres");
  const database = `frota_f3_drill_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: databaseUrl });
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  const lock = createPrismaClient(databaseUrl);
  const ordered = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name).sort();
  const names = [...drills.keys()];
  for (const name of names) assert.ok(ordered.includes(name), name);

  const one = async (sql: string, ...values: unknown[]) => (await db.query<{ id: string }>(sql, values)).rows[0]!.id;
  const yards: string[] = [];
  let based = "";
  let baseless = "";
  /** Duas viaturas de antes da migração: uma com pátio de base, outra sem. */
  async function seedVehicles() {
    const tenant = await one("INSERT INTO tenants (name, slug) VALUES ('Ensaio F3', 'ensaio-f3') RETURNING id");
    const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F3') RETURNING id", tenant);
    for (const name of ["Norte", "Sul"]) {
      yards.push(await one("INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Endereço') RETURNING id", tenant, branch, name));
    }
    const vehicle = "INSERT INTO vehicles (tenant_id, plate, model, base_yard_id, updated_at) VALUES ($1::uuid, $2, 'Ensaio', $3::uuid, '2026-05-01T12:00:00Z') RETURNING id";
    based = await one(vehicle, tenant, "TSTF301", yards[0]);
    baseless = await one(vehicle, tenant, "TSTF302", null);
  }
  const history = async (id: string) =>
    (await db.query<{ base_yard_id: string | null; effective_at: Date }>(
      "SELECT base_yard_id, effective_at FROM vehicle_base_yard_history WHERE vehicle_id = $1::uuid ORDER BY effective_at", [id],
    )).rows;
  async function checkHistory() {
    const [initial, ...others] = await history(based);
    assert.deepEqual([initial?.base_yard_id, initial?.effective_at.toISOString(), others.length], [yards[0], "2026-05-01T12:00:00.000Z", 0]);
    assert.deepEqual(await history(baseless), []);
    await db.query("UPDATE vehicles SET base_yard_id = base_yard_id, model = 'Outro' WHERE id = $1::uuid", [based]);
    assert.equal((await history(based)).length, 1, "salvar sem trocar a base não cria linha");
    await db.query("UPDATE vehicles SET base_yard_id = $2::uuid WHERE id = $1::uuid", [based, yards[1]]);
    await db.query("UPDATE vehicles SET base_yard_id = NULL WHERE id = $1::uuid", [based]);
    assert.deepEqual((await history(based)).map((row) => row.base_yard_id), [yards[0], yards[1], null]);
  }

  await admin.connect();
  try {
    await withRoleCatalogLock(lock, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      for (const name of ordered) {
        const sql = readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");
        const installs = drills.get(name);
        if (!installs) {
          try {
            await db.query(sql);
          } catch (cause) {
            throw new Error(`Falha ao aplicar o histórico em ${name}`, { cause });
          }
          continue;
        }

        let verified = false;
        await context.test(name, async () => {
          const statements = splitStatements(sql);
          assert.equal(statements[0]?.code, "BEGIN");
          assert.equal(statements.at(-1)?.code, "COMMIT");
          const body = statements.slice(1, -1);
          if (name === HISTORY) await seedVehicles();

          const before = await snapshot(db);
          for (let k = 1; k <= body.length; k++) {
            await db.query("BEGIN");
            try {
              for (const { text } of body.slice(0, k)) await db.query(text);
              await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" }, `falha injetada após ${k} sentenças`);
            } finally {
              await db.query("ROLLBACK");
            }
            assert.deepEqual(await snapshot(db), before, `catálogo após o prefixo ${k}`);
          }

          await db.query(sql);
          const after = await snapshot(db);
          for (const key of installs) {
            assert.ok(after.has(key), key);
            assert.notEqual(after.get(key), before.get(key), `${key} é instalado por esta migração`);
          }
          for (const key of installs.filter((entry) => entry.startsWith("table:"))) {
            assert.equal(after.get(key), '["r", true, true]', `${key}: isolamento forçado`);
          }
          if (name === HISTORY) await checkHistory();

          const rollback = rollbackOf(sql);
          assert.ok(rollback.length > 0, "a migração traz a volta escrita");
          await db.query("BEGIN");
          try {
            for (const statement of rollback) await db.query(statement);
            assert.deepEqual(await snapshot(db), before, "a volta desfaz tudo");
          } finally {
            await db.query("ROLLBACK");
          }
          verified = true;
        });
        // node:test registra a falha do subteste e resolve a promessa: pare no primeiro erro.
        if (!verified || name === names.at(-1)) break;
      }
    } finally {
      try {
        await db.end();
      } finally {
        await withRoleCatalogLock(lock, () => admin.query(`DROP DATABASE "${database}"`));
      }
    }
  } finally {
    await Promise.all([admin.end(), lock.$disconnect()]);
  }
});
