import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import pg from "pg";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const migration = "20270110072100_billing_webhook_event_provenance";
const sql = readFileSync(new URL(`${migration}/migration.sql`, migrations), "utf8").replaceAll("\r\n", "\n");
const baseline = readFileSync(new URL("20260900000000_ass08_billing_outbox/migration.sql", migrations), "utf8");
const tableDdl = baseline.match(/CREATE TABLE "billing_webhook_events" \([\s\S]+?CREATE INDEX "billing_webhook_events_status_received_at_idx"[^;]+;/)?.[0];

const constraint = "billing_webhook_events_provenance_check";
const indexName = "billing_webhook_events_provider_external_event_id_key";
const indexDdl = `CREATE UNIQUE INDEX ${indexName} ON public.billing_webhook_events USING btree (provider, external_event_id)`;
const migrationCheck = "CHECK (provenance = 'webhook'::text OR provenance = 'stripe_api'::text AND NOT signature_ok)";

test("T-REC-INGRESS-DRILL-DB: prefixos atômicos, legado preservado e proveniência nominal", { timeout: 900_000 }, async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é necessária para o drill");
  assert.ok(tableDdl, "DDL original da tabela do recibo");
  const databaseName = `recovery_ingress_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const url = new URL(connectionString);
  url.pathname = `/${databaseName}`;
  const admin = new pg.Client({ connectionString });
  const client = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    try {
      await client.connect();
      await client.query(tableDdl);
      await client.query(`
        INSERT INTO billing_webhook_events
          (provider, external_event_id, body_digest, signature_ok, external_resource_id, status, job_attempts, received_at)
        VALUES ('stripe', 'evt_old_signed', repeat('a', 64), true, 'pi_old', 'processed', 1, '2026-12-01 10:00Z'),
               ('stripe', 'evt_old_unsigned', repeat('b', 64), false, 'cs_old', 'rejected', 2, '2026-12-01 12:00Z')
      `);
      const snapshot = async () => (await client.query(`
        SELECT to_jsonb(event) - 'provenance' AS row FROM billing_webhook_events event ORDER BY external_event_id
      `)).rows;
      const original = await snapshot();
      const columnState = async () => (await client.query(`
        SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'billing_webhook_events' AND column_name = 'provenance'
      `)).rows;
      const checkState = async () => (await client.query(`
        SELECT pg_get_constraintdef(oid, true) AS def FROM pg_constraint
        WHERE conrelid = 'public.billing_webhook_events'::regclass AND conname = $1 AND convalidated
      `, [constraint])).rows;
      const checkIndex = async () => {
        const { rows } = await client.query(`
          SELECT indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = 'billing_webhook_events' AND indexname = $1
        `, [indexName]);
        assert.deepEqual(rows, [{ indexdef: indexDdl }]);
      };

      for (const anchor of ['\nALTER TABLE "billing_webhook_events"\n  ADD CONSTRAINT', "\nCOMMIT;"]) {
        const boundary = sql.indexOf(anchor);
        assert.ok(boundary > 0, `prefixo encontrado: ${anchor}`);
        try {
          await assert.rejects(client.query(sql.slice(0, boundary) + "\nSELECT 1/0;"), { code: "22012" });
        } finally {
          await client.query("ROLLBACK");
        }
        assert.deepEqual(await columnState(), []);
        assert.deepEqual(await checkState(), []);
        assert.deepEqual(await snapshot(), original);
        await checkIndex();
      }

      await client.query(sql);
      assert.deepEqual(await columnState(), [{ data_type: "text", is_nullable: "NO", column_default: "'webhook'::text" }]);
      assert.deepEqual(await checkState(), [{ def: migrationCheck }]);
      await checkIndex();
      assert.deepEqual(await snapshot(), original);
      assert.deepEqual((await client.query(`
        SELECT external_event_id, provenance, signature_ok FROM billing_webhook_events ORDER BY external_event_id
      `)).rows, [
        { external_event_id: "evt_old_signed", provenance: "webhook", signature_ok: true },
        { external_event_id: "evt_old_unsigned", provenance: "webhook", signature_ok: false },
      ]);

      const insert = (id: string, provenance: string, signature: boolean) => client.query(`
        INSERT INTO billing_webhook_events (provider, external_event_id, body_digest, provenance, signature_ok)
        VALUES ('stripe', $1, repeat('c', 64), $2, $3) RETURNING provenance, signature_ok
      `, [id, provenance, signature]);
      assert.deepEqual((await insert("evt_read", "stripe_api", false)).rows, [{ provenance: "stripe_api", signature_ok: false }]);
      assert.deepEqual((await client.query(`
        INSERT INTO billing_webhook_events (provider, external_event_id, body_digest, signature_ok)
        VALUES ('stripe', 'evt_new_hook', repeat('d', 64), true) RETURNING provenance, signature_ok
      `)).rows, [{ provenance: "webhook", signature_ok: true }]);
      const checkSignature = () => assert.rejects(insert("evt_false_signature", "stripe_api", true), { code: "23514", constraint });
      await checkSignature();
      await assert.rejects(insert("evt_unknown", "unknown", false), { code: "23514", constraint });
      await assert.rejects(insert("evt_read", "webhook", true), { code: "23505", constraint: indexName });

      // Vermelho-controle: só a condição da assinatura sai do CHECK no banco descartável.
      const condition = ' AND NOT "signature_ok"';
      assert.equal(sql.split(condition).length, 2);
      const mutation = sql.slice(sql.indexOf('\nALTER TABLE "billing_webhook_events"\n  ADD CONSTRAINT'), sql.indexOf("\nCOMMIT;"))
        .replace(condition, "");
      await client.query("BEGIN");
      try {
        await client.query(`ALTER TABLE billing_webhook_events DROP CONSTRAINT ${constraint}`);
        await client.query(mutation);
        await assert.rejects(checkSignature, { code: "ERR_ASSERTION", message: "Missing expected rejection." });
      } finally {
        await client.query("ROLLBACK");
      }
      assert.deepEqual(await checkState(), [{ def: migrationCheck }]);
      await checkSignature();
    } finally {
      await client.end();
      await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
});
