// B-LEG-M06-07 — ensaio das duas migrações do retorno do leilão: a tabela sobe, recusa o que não pode, desce e sobe;
// a permissão chega exatamente aos papéis do catálogo e pode ser aplicada de novo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

const read = (name: string) => readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const TABLE = "20270114070000_auction_return_entries";
const PERMISSION_MIGRATION = "20270114070100_grant_auction_record_return";
const KEY = "auction:record_return";
const granted = DEFAULT_ROLES.filter((role) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(KEY)).sort();
const connectionString = process.env.DATABASE_URL?.trim();
const needsDb = { skip: connectionString ? false : "DATABASE_URL do PostgreSQL de teste é necessária" };

test("retorno (estático): as duas migrações são transacionais e a concessão bate com o catálogo", () => {
  for (const name of [TABLE, PERMISSION_MIGRATION]) {
    assert.ok(name > "20270114060100", "o carimbo vem depois do último da principal");
    assert.match(read(name), /^BEGIN;/m);
    assert.match(read(name), /^COMMIT;/m);
  }
  const sql = read(PERMISSION_MIGRATION).replace(/^\s*--[^\n]*$/gm, "");
  const listed = [...sql.match(/r\.key IN \(([\s\S]*?)\)/)![1]!.matchAll(/'([^']+)'/g)].map(([, role]) => role).sort();
  assert.deepEqual(listed, granted);
  assert.match(sql, /WHERE r\.tenant_id IS NULL/);
});

test("retorno (-db): a tabela sobe, recusa linha inválida, desce e sobe igual", needsDb, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  const schema = `return_drill_${randomUUID().replaceAll("-", "")}`;
  const sql = read(TABLE);
  const rollback = sql.match(/^--   (DROP TABLE "auction_return_entries";)$/m)?.[1];
  assert.ok(rollback, "rollback documentado na migração");
  try {
    await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    for (const parent of ["auction_events", "auction_lot_dispatch_items", "auction_lots", "impound_processes", "auction_attempts"]) {
      await db.query(`CREATE TABLE ${parent} (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))`);
    }
    await db.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    const catalog = async () => (await db.query(`
      SELECT 'index ' || indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = 'auction_return_entries'
      UNION ALL SELECT 'policy ' || policyname || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies WHERE schemaname = $1
      UNION ALL SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'auction_return_entries'::regclass
      UNION ALL SELECT 'rls ' || relrowsecurity || ' ' || relforcerowsecurity FROM pg_class WHERE oid = 'auction_return_entries'::regclass
      ORDER BY 1`, [schema])).rows.map((row: { definition: string }) => row.definition);
    await db.query(sql);
    const first = await catalog();
    assert.ok(first.includes("rls true true"));

    const [tenant, parent, ana, bia] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.query("INSERT INTO tenants (id) VALUES ($1)", [tenant]);
    for (const name of ["auction_events", "auction_lot_dispatch_items", "auction_lots", "impound_processes", "auction_attempts"]) {
      await db.query(`INSERT INTO ${name} (tenant_id, id) VALUES ($1, $2)`, [tenant, parent]);
    }
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    const insert = (row: Record<string, unknown>) => {
      const data = { tenant_id: tenant, event_id: parent, dispatch_item_id: parent, lot_id: parent, process_id: parent, round_number: 1, client_action_id: randomUUID(), sale_amount: "100.00", created_by: ana, ...row };
      const keys = Object.keys(data);
      return db.query(`INSERT INTO auction_return_entries (${keys.join(", ")}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(", ")})`, Object.values(data));
    };
    const reviewed = { reviewed_at: new Date(), sale_id: parent, status: "CONFIRMED" };
    await assert.rejects(insert({ sale_amount: "99.99" }), /auction_return_entries_amount_chk/);
    await assert.rejects(insert({ winner_name: "Só o nome" }), /auction_return_entries_winner_chk/);
    await assert.rejects(insert({ ...reviewed, reviewed_by: ana }), /auction_return_entries_status_chk/, "a mesma pessoa não confere");
    await insert({ ...reviewed, reviewed_by: bia });
    const action = randomUUID();
    await insert({ client_action_id: action });
    await assert.rejects(insert({}), { code: "23505" }, "um lançamento à espera por lote");
    await assert.rejects(insert({ client_action_id: action, status: "RETURNED", reviewed_by: bia, reviewed_at: new Date(), review_reason: "x" }), { code: "23505" }, "a chave do pedido não se repete");

    await db.query(rollback);
    assert.equal((await db.query("SELECT to_regclass('auction_return_entries') AS rel")).rows[0].rel, null);
    await db.query(sql);
    assert.deepEqual(await catalog(), first);
  } finally {
    await db.query("ROLLBACK").catch(() => undefined);
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});

test("retorno (-db): a concessão grava só os papéis do catálogo e repete sem mudar nada", needsDb, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  try {
    await db.query(`
      SET search_path TO pg_temp;
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
    `);
    await db.query("INSERT INTO roles (key, name, scope) SELECT key, key, 'system' FROM unnest($1::text[]) AS seed(key)", [DEFAULT_ROLES]);
    const grants = async () => (await db.query(`SELECT r.key AS role, rp.id FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = $1 ORDER BY r.key COLLATE "C"`, [KEY])).rows as Array<{ role: string; id: string }>;
    await db.query(read(PERMISSION_MIGRATION));
    const first = await grants();
    assert.deepEqual(first.map((row) => row.role), granted);
    await db.query(read(PERMISSION_MIGRATION));
    assert.deepEqual(await grants(), first);
  } finally {
    await db.end();
  }
});

const SOLE = "20270114070200_auction_return_sole_and_sent_outside";

test("retorno (-db): pessoa única e enviado por fora sobem inteiras ou nada, recusam linha inválida, descem e sobem", needsDb, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  const schema = `return_sole_${randomUUID().replaceAll("-", "")}`;
  const sql = read(SOLE);
  const statements = sql.replace(/^\s*--[^\n]*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
  const rollback = [...sql.matchAll(/^--   (.*)$/gm)].map(([, line]) => line).join("\n");
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  try {
    await db.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"`);
    for (const parent of ["auction_events", "auction_lot_dispatch_items", "auction_lots", "impound_processes", "auction_attempts"]) {
      await db.query(`CREATE TABLE ${parent} (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))`);
    }
    await db.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await db.query(read(TABLE));
    const catalog = async () => (await db.query(`
      SELECT 'column ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS definition
        FROM information_schema.columns WHERE table_schema = $1 AND table_name IN ('auction_lots', 'auction_return_entries')
      UNION ALL SELECT 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid IN ('auction_lots'::regclass, 'auction_return_entries'::regclass)
      ORDER BY 1`, [schema])).rows.map((row: { definition: string }) => row.definition);
    const before = await catalog();

    for (let prefix = 1; prefix < statements.length - 1; prefix += 1) {
      await db.query("BEGIN");
      for (const statement of statements.slice(1, prefix + 1)) await db.query(statement);
      await assert.rejects(db.query("SELECT 1 / 0"));
      await db.query("ROLLBACK");
      assert.deepEqual(await catalog(), before, `falha depois da sentença ${prefix} não deixa resto`);
    }
    await db.query(sql);
    const after = await catalog();
    assert.notDeepEqual(after, before);

    const [tenant, parent, ana, bia] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.query("INSERT INTO tenants (id) VALUES ($1)", [tenant]);
    for (const name of ["auction_events", "auction_lot_dispatch_items", "auction_lots", "impound_processes", "auction_attempts"]) {
      await db.query(`INSERT INTO ${name} (tenant_id, id) VALUES ($1, $2)`, [tenant, parent]);
    }
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    const insert = (row: Record<string, unknown>) => {
      const data = { tenant_id: tenant, event_id: parent, lot_id: parent, process_id: parent, round_number: 1, client_action_id: randomUUID(), sale_amount: "100.00", created_by: ana, reviewed_at: new Date(), sale_id: parent, status: "CONFIRMED", ...row };
      const keys = Object.keys(data);
      return db.query(`INSERT INTO auction_return_entries (${keys.join(", ")}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(", ")})`, Object.values(data));
    };
    const chk = /auction_return_entries_status_chk/;
    await assert.rejects(insert({ reviewed_by: ana }), chk, "sozinha sem motivo");
    await assert.rejects(insert({ reviewed_by: ana, sole_reason: "  " }), chk, "motivo em branco");
    await assert.rejects(insert({ reviewed_by: bia, sole_reason: "x" }), chk, "com duas pessoas não há motivo");
    await assert.rejects(db.query("UPDATE auction_lots SET sent_outside_on = current_date"), /auction_lots_sent_outside_chk/);

    await db.query(rollback);
    assert.deepEqual(await catalog(), before);
    await db.query(sql);
    assert.deepEqual(await catalog(), after);
  } finally {
    await db.query("ROLLBACK").catch(() => undefined);
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});
