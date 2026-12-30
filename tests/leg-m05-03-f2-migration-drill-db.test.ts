import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// B-LEG-M05-03 F2 — drill aditivo da migração de hold/release/estorno/outbox: objetos por nome
// e definição completa normalizada, RLS FORCE, triggers diferidos e bloco de DELETE na fila.

const migration = new URL("../prisma/migrations/20270111070000_leg_m05_03_hold_refund_outbox/migration.sql", import.meta.url);
const releaseCompleteness = new URL("../prisma/migrations/20270113010300_payout_release_completeness/migration.sql", import.meta.url);
const tables = ["payout_hold_refund_parts", "payout_hold_releases", "payout_outbox_events", "payout_refund_parts", "payout_refunds"];
const databaseUrl = process.env.DATABASE_URL;

test("T-23 F2 · migração aditiva cria as 5 tabelas com RLS FORCE, UNIQUEs nomeadas e gatilhos diferidos", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const sql = await readFile(migration, "utf8");
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.text, "BEGIN");
  assert.equal(statements.at(-1)?.text, "COMMIT");
  const client = new Client({ connectionString: databaseUrl });
  const schema = `f2_${randomUUID().replaceAll("-", "")}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE payout_charges (id uuid, tenant_id uuid, intent_id uuid, process_id uuid,
        PRIMARY KEY (tenant_id, id, intent_id, process_id));
      CREATE TABLE payout_allocations (id uuid, tenant_id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE payout_settlements (tenant_id uuid, allocation_id uuid, credited_amount numeric);
      CREATE TABLE payout_holds (id uuid, tenant_id uuid, charge_id uuid, intent_id uuid, process_id uuid,
        due_recipient_id uuid, reason text NOT NULL, basis_reason text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'DUE', amount numeric NOT NULL, remaining_amount numeric NOT NULL,
        PRIMARY KEY (tenant_id, id));
      CREATE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NEW; END; $$;
    `);
    await client.query(sql);
    await client.query(await readFile(releaseCompleteness, "utf8"));

    const { rows: created } = await client.query(
      "SELECT relname FROM pg_class WHERE relnamespace = $1::regnamespace AND relname = ANY($2) ORDER BY relname",
      [schema, tables],
    );
    assert.deepEqual(created.map((row) => row.relname), [...tables].sort());

    const { rows: policies } = await client.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c WHERE c.relnamespace = $1::regnamespace AND c.relname = ANY($2) ORDER BY c.relname
    `, [schema, tables]);
    assert.deepEqual(policies.map((row) => [row.relname, row.relrowsecurity, row.relforcerowsecurity]),
      tables.map((table) => [table, true, true]));

    const { rows: indexes } = await client.query(`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = $1 AND tablename IN ('payout_hold_releases', 'payout_refunds', 'payout_outbox_events')
      ORDER BY indexname
    `, [schema]);
    const normalize = (definition: string) => definition.replaceAll(`${schema}.`, "").replace(/\s+/g, " ").trim();
    const definitions = new Map(indexes.map((row) => [row.indexname, normalize(row.indexdef)]));
    assert.equal(definitions.get("payout_hold_release_unique"),
      "CREATE UNIQUE INDEX payout_hold_release_unique ON payout_hold_releases USING btree (tenant_id, hold_id) WHERE (cancelled_at IS NULL)");
    assert.equal(definitions.get("payout_refund_head_unique"),
      "CREATE UNIQUE INDEX payout_refund_head_unique ON payout_refunds USING btree (tenant_id, charge_id, refund_ref)");
    assert.equal(definitions.get("payout_outbox_events_tenant_idempotency_key"),
      "CREATE UNIQUE INDEX payout_outbox_events_tenant_idempotency_key ON payout_outbox_events USING btree (tenant_id, idempotency_key)");

    const { rows: triggers } = await client.query(`
      SELECT tgname, tgdeferrable, tginitdeferred FROM pg_trigger
      WHERE tgrelid IN ('payout_refunds'::regclass, 'payout_refund_parts'::regclass, 'payout_hold_refund_parts'::regclass, 'payout_hold_releases'::regclass)
        AND NOT tgisinternal ORDER BY tgname
    `);
    assert.deepEqual(
      triggers.filter((row) => row.tgname.includes("completeness") || row.tgname.includes("teto") || row.tgname.includes("cap")).map((row) => [row.tgname, row.tgdeferrable, row.tginitdeferred]),
      [
        ["payout_hold_draw_cap_trigger", true, true],
        ["payout_refund_completeness_trigger", true, true],
        ["payout_refund_part_teto_trigger", true, true],
        ["payout_release_completeness_trigger", true, true],
      ],
    );
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  }
});

test("T-23 F2 · nada de DELETE físico na caixa de saída (trigger block)", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const client = new Client({ connectionString: databaseUrl });
  const schema = `f2del_${randomUUID().replaceAll("-", "")}`;
  const tenant = randomUUID();
  const charge = randomUUID();
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE payout_charges (id uuid, tenant_id uuid, intent_id uuid, process_id uuid,
        PRIMARY KEY (tenant_id, id, intent_id, process_id));
      CREATE TABLE payout_allocations (id uuid, tenant_id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE payout_settlements (tenant_id uuid, allocation_id uuid, credited_amount numeric);
      CREATE TABLE payout_holds (id uuid, tenant_id uuid, charge_id uuid, intent_id uuid, process_id uuid,
        due_recipient_id uuid, reason text NOT NULL, basis_reason text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'DUE', amount numeric NOT NULL, remaining_amount numeric NOT NULL,
        PRIMARY KEY (tenant_id, id));
      CREATE FUNCTION payout_preserve_ledger_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NEW; END; $$;
    `);
    await client.query('INSERT INTO tenants VALUES ($1)', [tenant]);
    const sql = await readFile(migration, "utf8");
    await client.query(sql);
    await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    await client.query(`INSERT INTO payout_charges VALUES ($1, $2, $3, $4)`, [charge, tenant, randomUUID(), randomUUID()]);
    await client.query(`
      INSERT INTO payout_outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload, target, occurred_at, idempotency_key)
      VALUES ($1, 'refund', $2, 'refund', '{}'::jsonb, 'asaas', now(), 'key-1')
    `, [tenant, charge]);
    await assert.rejects(
      client.query(`DELETE FROM payout_outbox_events WHERE tenant_id = $1`, [tenant]),
      { code: "23001" },
    );
  } finally {
    try {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  }
});