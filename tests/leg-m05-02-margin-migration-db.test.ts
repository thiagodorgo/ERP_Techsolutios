import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import type { AddressInfo } from "node:net";
import express from "express";
import { createPayoutPlatformMarginRouter } from "../src/modules/payouts/payout-platform-margin.routes.js";
import { readPublishedPlatformMarginRules } from "../src/modules/payouts/payout-platform-margin-prisma.repository.js";
import { createPayoutPlatformMarginReader } from "../src/modules/payouts/payout-platform-margin.service.js";
import { createSchemaPrismaClient } from "./helpers/schema-prisma-client.js";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const table = "payout_platform_margin_rules";
const migrations = new URL("../prisma/migrations/", import.meta.url);

async function readMigration() {
  // O montador pode alterar o carimbo.
  const matches = (await readdir(migrations)).filter((name) => /^\d{14}_payout_platform_margin_rules$/.test(name));
  assert.equal(matches.length, 1, "deve existir uma única migração de margem");
  return readFile(new URL(`${matches[0]}/migration.sql`, migrations), "utf8");
}

test("margem: arquivo transacional com uma única ida", async () => {
  const statements = splitStatements(await readMigration());
  assert.equal(statements[0].code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  assert.deepEqual(statements.filter(({ code }) => /^(BEGIN|COMMIT|ROLLBACK)\b/.test(code)).map(({ code }) => code),
    ["BEGIN", "COMMIT"]);
  assert.match(statements[1].text, /^CREATE TABLE "payout_platform_margin_rules" \(/);
});

async function checkRules(client: Client, tenant: string) {
  const actor = randomUUID();
  const start = "2027-01-01T00:00:00Z";
  const end = "2027-02-01T00:00:00Z";
  const insert = (version: number, percentage: string, status: string, until: string | null = null,
    approvedAt: string | null = null, approvedBy: string | null = null) => client.query(
    `INSERT INTO ${table} (tenant_id, version, percentage, status, effective_from, effective_to,
       reason, contract_approved_at, contract_approved_by, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'Contrato de teste', $7, $8, $9, $9)
     RETURNING percentage::text, status`,
    [tenant, version, percentage, status, start, until, approvedAt, approvedBy, actor],
  );

  const reject = (operation: Promise<unknown>, name: string, code = "23514") =>
    assert.rejects(operation, { code, constraint: `${table}_${name}` });

  // M: sem o predicado de aprovação esta inserção deve derrubar a asserção de rejeição.
  await reject(insert(1, "0.000001", "ACTIVE"), "active_approval_check");
  await reject(insert(1, "2.5", "ACTIVE", null, start), "approval_pair_check");
  await reject(insert(1, "2.5", "DRAFT", null, null, actor), "approval_pair_check");
  await reject(insert(0, "2.5", "DRAFT"), "version_check");
  await reject(insert(1, "-0.000001", "DRAFT"), "percentage_check");
  await reject(insert(1, "100.000001", "DRAFT"), "percentage_check");
  await reject(insert(1, "NaN", "DRAFT"), "percentage_check");
  await reject(insert(1, "2.5", "DRAFT", start), "effective_order_check");
  await reject(insert(1, "2.5", "DRAFT", "2026-12-31T23:59:59Z"), "effective_order_check");
  await reject(insert(1, "2.5", "OTHER"), "status_check");

  assert.deepEqual((await insert(1, "100", "DRAFT")).rows, [{ percentage: "100.000000", status: "DRAFT" }]);
  await reject(insert(1, "0", "ACTIVE", null, start, actor), "tenant_version_key", "23505");
  assert.deepEqual((await insert(2, "0", "ACTIVE", end, start, actor)).rows,
    [{ percentage: "0.000000", status: "ACTIVE" }]);
  await insert(3, "2.123456", "ACTIVE", null, start, actor);

  const historyError = { code: "23514", message: "payout_margin_history_immutable" };
  await assert.rejects(client.query(`UPDATE ${table} SET percentage = 0 WHERE tenant_id = $1 AND version = 3`, [tenant]),
    historyError);
  await assert.rejects(client.query(`DELETE FROM ${table} WHERE tenant_id = $1 AND version = 2`, [tenant]), historyError);
  const archive = await client.query(
    `UPDATE ${table} SET status = 'ARCHIVED', effective_to = $2 WHERE tenant_id = $1 AND version = 3
     RETURNING percentage::text, contract_approved_by`, [tenant, end],
  );
  assert.deepEqual(archive.rows, [{ percentage: "2.123456", contract_approved_by: actor }]);
  await assert.rejects(client.query(`UPDATE ${table} SET status = 'ACTIVE' WHERE tenant_id = $1 AND version = 3`, [tenant]),
    historyError);
}

const normalize = (value: string) => value.trim().replace(/\s+/g, " ");

async function checkCatalog(client: Client, schema: string) {
  const relation = `${schema}.${table}`;
  await client.query("SET search_path TO pg_catalog");
  const columns = await client.query(
    `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) AS default_value
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [relation],
  );
  const date = "timestamp(6) with time zone";
  assert.deepEqual(columns.rows.map(Object.values), [
    ["tenant_id", "uuid", true, null],
    ["id", "uuid", true, "gen_random_uuid()"],
    ["version", "integer", true, null],
    ["percentage", "numeric(9,6)", true, null],
    ["status", "text", true, "'DRAFT'::text"],
    ["effective_from", date, true, null],
    ["effective_to", date, false, null],
    ["reason", "text", true, null],
    ["contract_approved_at", date, false, null],
    ["contract_approved_by", "uuid", false, null],
    ["created_by", "uuid", true, null],
    ["updated_by", "uuid", true, null],
    ["created_at", date, true, "CURRENT_TIMESTAMP"],
    ["updated_at", date, true, "CURRENT_TIMESTAMP"],
  ]);

  const checks = await client.query(
    `SELECT conname, convalidated, connoinherit, pg_get_expr(conbin, conrelid) AS predicate
       FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`, [relation],
  );
  const expectedChecks = {
    [`${table}_version_check`]: "(version > 0)",
    [`${table}_percentage_check`]: "((percentage >= (0)::numeric) AND (percentage <= (100)::numeric))",
    [`${table}_status_check`]: "(status = ANY (ARRAY['DRAFT'::text, 'ACTIVE'::text, 'ARCHIVED'::text]))",
    [`${table}_reason_check`]: "((char_length(btrim(reason)) >= 1) AND (char_length(btrim(reason)) <= 500))",
    [`${table}_effective_order_check`]: "((effective_to IS NULL) OR (effective_from < effective_to))",
    [`${table}_approval_pair_check`]: "((contract_approved_at IS NULL) = (contract_approved_by IS NULL))",
    [`${table}_active_approval_check`]:
      "((status <> 'ACTIVE'::text) OR (percentage = (0)::numeric) OR (contract_approved_at IS NOT NULL))",
  };
  assert.deepEqual(
    Object.fromEntries(checks.rows.map(({ conname, convalidated, connoinherit, predicate }) =>
      [conname, [convalidated, connoinherit, normalize(predicate)]])),
    Object.fromEntries(Object.entries(expectedChecks).map(([name, predicate]) => [name, [true, false, predicate]])),
  );

  const keys = await client.query(
    `SELECT c.conname, c.contype, c.convalidated, c.condeferrable, c.condeferred,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(num, position)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num
                   ORDER BY k.position) AS columns,
            n.nspname AS target_schema, r.relname AS target_table,
            ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(num, position)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num
                   ORDER BY k.position) AS target_columns,
            CASE WHEN c.contype = 'f' THEN c.confupdtype END AS confupdtype,
            CASE WHEN c.contype = 'f' THEN c.confdeltype END AS confdeltype,
            CASE WHEN c.contype = 'f' THEN c.confmatchtype END AS confmatchtype
       FROM pg_constraint c
       LEFT JOIN pg_class r ON r.oid = c.confrelid
       LEFT JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE c.conrelid = $1::regclass AND c.contype <> 'c'`, [relation],
  );
  assert.deepEqual(Object.fromEntries(keys.rows.map(({ conname, ...key }) => [conname, key])), {
    [`${table}_pkey`]: {
      contype: "p", convalidated: true, condeferrable: false, condeferred: false,
      columns: ["tenant_id", "id"], target_schema: null, target_table: null,
      target_columns: [], confupdtype: null, confdeltype: null, confmatchtype: null,
    },
    [`${table}_tenant_version_key`]: {
      contype: "u", convalidated: true, condeferrable: false, condeferred: false,
      columns: ["tenant_id", "version"], target_schema: null, target_table: null,
      target_columns: [], confupdtype: null, confdeltype: null, confmatchtype: null,
    },
    [`${table}_tenant_id_fkey`]: {
      contype: "f", convalidated: true, condeferrable: false, condeferred: false,
      columns: ["tenant_id"], target_schema: schema, target_table: "tenants",
      target_columns: ["id"], confupdtype: "c", confdeltype: "r", confmatchtype: "s",
    },
  });

  const indexes = await client.query(
    "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2", [schema, table],
  );
  assert.deepEqual(Object.fromEntries(indexes.rows.map(({ indexname, indexdef }) => [indexname, normalize(indexdef)])), {
    [`${table}_pkey`]: `CREATE UNIQUE INDEX ${table}_pkey ON ${schema}.${table} USING btree (tenant_id, id)`,
    [`${table}_tenant_version_key`]:
      `CREATE UNIQUE INDEX ${table}_tenant_version_key ON ${schema}.${table} USING btree (tenant_id, version)`,
    [`${table}_tenant_status_from_idx`]:
      `CREATE INDEX ${table}_tenant_status_from_idx ON ${schema}.${table} USING btree (tenant_id, status, effective_from)`,
  });

  const policies = await client.query(
    `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname, p.polcmd, p.polpermissive,
            p.polroles = ARRAY[0::oid] AS applies_to_public,
            pg_get_expr(p.polqual, p.polrelid) AS using_expr,
            pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
       FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.oid = $1::regclass`, [relation],
  );
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policies.rows, [{
    relrowsecurity: true, relforcerowsecurity: true, polname: `${table}_tenant_isolation`,
    polcmd: "*", polpermissive: true, applies_to_public: true, using_expr: predicate, check_expr: predicate,
  }]);

  const triggers = await client.query(
    `SELECT t.tgname, t.tgenabled, t.tgtype, t.tgnargs, t.tgattr::text AS update_columns,
            t.tgqual IS NULL AS unconditional, t.tgoldtable, t.tgnewtable,
            n.nspname AS function_schema, p.proname AS function_name, p.pronargs,
            p.prorettype = 'pg_catalog.trigger'::regtype AS returns_trigger,
            l.lanname, p.prosecdef, p.prosrc AS body
       FROM pg_trigger t
       JOIN pg_proc p ON p.oid = t.tgfoid
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
      WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal`, [relation],
  );
  const expectedBody = `
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payout_margin_history_immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'ARCHIVED'
     OR (OLD.status = 'ACTIVE' AND NEW.status <> 'ARCHIVED')
     OR ROW(NEW.tenant_id, NEW.id, NEW.version, NEW.percentage, NEW.effective_from,
            NEW.reason, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        ROW(OLD.tenant_id, OLD.id, OLD.version, OLD.percentage, OLD.effective_from,
            OLD.reason, OLD.created_by, OLD.created_at)
     OR (OLD.status = 'ACTIVE' AND
         ROW(NEW.contract_approved_at, NEW.contract_approved_by)
         IS DISTINCT FROM ROW(OLD.contract_approved_at, OLD.contract_approved_by)) THEN
    RAISE EXCEPTION 'payout_margin_history_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;`;
  // pg_trigger.h: ROW = 1, BEFORE = 2, DELETE = 8, UPDATE = 16.
  const beforeUpdateOrDeleteForEachRow = 1 | 2 | 8 | 16;
  assert.deepEqual(triggers.rows.map(({ body, ...trigger }) => ({ ...trigger, body: normalize(body) })), [{
    tgname: `${table}_history_trigger`, tgenabled: "O", tgtype: beforeUpdateOrDeleteForEachRow,
    tgnargs: 0, update_columns: "", unconditional: true, tgoldtable: null, tgnewtable: null,
    function_schema: schema, function_name: `${table}_guard_history`, pronargs: 0,
    returns_trigger: true, lanname: "plpgsql", prosecdef: false, body: normalize(expectedBody),
  }]);
}

async function checkMarginRoute(client: Client, connectionString: string, schema: string) {
  const tenant = randomUUID();
  const actor = randomUUID();
  await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
  await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
  await client.query(
    `INSERT INTO ${table} (tenant_id, version, percentage, status, effective_from, effective_to,
       reason, contract_approved_at, contract_approved_by, created_by, updated_by)
     VALUES ($1, 1, 2.123456, 'ACTIVE', '2027-01-01T00:00:00Z', '2027-02-01T00:00:00Z',
               'Contrato de teste', '2026-12-31T00:00:00Z', $2, $2, $2),
            ($1, 2, 4, 'ACTIVE', '2027-02-01T00:00:00Z', NULL,
               'Contrato de teste', '2026-12-31T00:00:00Z', $2, $2, $2)`,
    [tenant, actor],
  );

  const prisma = createSchemaPrismaClient(connectionString, schema);
  try {
    const reader = createPayoutPlatformMarginReader(
      (id) => readPublishedPlatformMarginRules(id, prisma),
      () => new Date("2027-02-01T00:00:00Z"),
    );
    const writingOutsideFixture = async () => { throw new Error("unexpected margin write"); };
    const app = express();
    app.use("/api/v1/platform/billing", createPayoutPlatformMarginRouter({
      createDraft: writingOutsideFixture,
      activate: writingOutsideFixture,
    }, reader));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const { port } = server.address() as AddressInfo;
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/platform/billing/organizations/${tenant}/payout-margin-rules`,
        { headers: {
          "x-tenant-id": "platform",
          "x-user-id": actor,
          "x-role": "platform_admin",
          "x-permissions": "platform:billing:read",
        } },
      );
      assert.equal(response.status, 200);
      const { data } = await response.json();
      assert.deepEqual(data.map(({ version, percentage }: { version: number; percentage: string }) =>
        [version, percentage]), [[2, "4.000000"]]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  } finally {
    await prisma.$disconnect();
  }
}

test("margem: aprovação, vigência, versões e catálogo integral", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const sql = await readMigration();
  const client = new Client({ connectionString });
  const schema = `margin_${randomUUID().replaceAll("-", "")}`;
  const tenant = randomUUID();
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    try {
      await client.query(`SET search_path TO ${schema}`);
      await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
      await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
      await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

      await client.query(sql);
      await checkRules(client, tenant);
      await checkMarginRoute(client, connectionString, schema);
      await checkCatalog(client, schema);
    } finally {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});
