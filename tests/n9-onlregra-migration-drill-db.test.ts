import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Client } from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

import { buildTechnicalTables } from "../scripts/build-metering-census.mjs";
import { CENSORED_TENANT_TABLES } from "../src/modules/subscription-billing/metering/censored-tables.js";

const databaseUrl = process.env.DATABASE_URL;
const migrationPath = "prisma/migrations/20270104110000_online_settlement_facts/migration.sql";
const tables = [
  "impound_payment_receipts",
  "impound_payment_money_events",
  "impound_payment_money_links",
  "impound_online_settlement_allocations",
  "impound_online_settlement_unlinks",
] as const;

test("T-1 · as cinco tabelas entram no artefato gerado do censo (T-MED-db-8)", () => {
  assert.deepEqual([...CENSORED_TENANT_TABLES].filter((table) => tables.some((name) => name === table)).sort(), [...tables].sort());
});

const definition = (sql: string) => sql.replace(/\s+/g, " ").replaceAll("public.", "").trim();

async function refuses(db: Client, run: () => Promise<unknown>, code: string, constraint?: string) {
  await db.query("SAVEPOINT refusal");
  try {
    await assert.rejects(run, constraint ? { code, constraint } : { code });
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT refusal; RELEASE SAVEPOINT refusal");
  }
}

async function fixtures(db: Client) {
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await db.query(sql, params)).rows[0].id;
  const mark = randomUUID();
  const tenant = await one("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", mark);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant]);
  const actor = await one(
    "INSERT INTO users (tenant_id, name, email, status) VALUES ($1, 'Operador', $2, 'active') RETURNING id",
    tenant, mark + "@example.invalid",
  );
  const branch = await one("INSERT INTO branches (tenant_id, name, code) VALUES ($1, 'Filial', 'F1') RETURNING id", tenant);
  const account = (name: string) => one(
    "INSERT INTO financial_accounts (tenant_id, name) VALUES ($1, $2) RETURNING id", tenant, name,
  );
  const origin = await account("Pátio");
  const other = await account("Outro caixa");
  const yard = await one(
    "INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1, $2, 'Pátio', 'Rua', $3) RETURNING id",
    tenant, branch, origin,
  );
  const profile = await one(
    "INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id",
    tenant,
  );
  const processId = await one(
    `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status)
       VALUES ($1, $2, $3, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY') RETURNING id`,
    tenant, profile, yard,
  );
  const connection = await one(
    "INSERT INTO payment_connections (tenant_id, provider, scope, methods) VALUES ($1, 'stripe', 'organization', ARRAY['pix']) RETURNING id", tenant,
  );
  await db.query(
    `INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
       VALUES ($1, $2, 'payment', 'stripe', 'sandbox', 'Stripe sintético', 'active', $3)`,
    [connection, tenant, actor],
  );
  const intent = await one(
    `INSERT INTO impound_payment_intents (tenant_id, process_id, status, amount, methods, payer_name, payer_document,
       provider, payment_connection_id, expires_at, settled_charge_ids, applied_amount, paid_amount)
       VALUES ($1, $2, 'settled', 10, ARRAY['pix'], 'Pagador', '00000000000', 'stripe', $3, now(), ARRAY[]::uuid[], 10, 10)
       RETURNING id`,
    tenant, processId, connection,
  );
  const newReceipt = (charge: string, paymentIntent = "pi_confirmado", refunded = 0) => one(
    `INSERT INTO impound_payment_receipts (tenant_id, intent_id, provider, external_charge_id, provider_payment_intent_id,
       gross_cents, service_cents, provider_paid_at, refunded_observed_cents, applied_service_cents, origin_account_id, dispute_id, disputed_at)
       VALUES ($1, $2, 'stripe', $3, $4, 1100, 1000, '2027-01-31 23:40Z', $5, 1000, $6, 'dp_confirmada', '2027-02-03 14:00Z') RETURNING id`,
    tenant, intent, charge, paymentIntent, refunded, origin,
  );
  const receipt = await newReceipt("ch_confirmada", "pi_confirmado", 250);
  const title = await one(
    `INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
       paid_amount, status, competencia, created_by, updated_by)
       VALUES ($1, 'receivable', 'customer', 'Pagador', 10, 'BRL', '2027-02-01', '2027-02-01',
       10, 'paid', '2027-02', $2, $2) RETURNING id`, tenant, actor,
  );
  const entry = (direction = "in", accountId = origin, cents = 1000, date = "2027-02-01") => one(
    `INSERT INTO financial_entries (tenant_id, account_id, direction, amount, payment_method, occurred_at, competencia, created_by, updated_by)
       VALUES ($1, $2, $3, $4::numeric / 100, 'pix', $6::date::timestamp AT TIME ZONE 'America/Sao_Paulo',
         to_char($6::date, 'YYYY-MM'), $5, $5) RETURNING id`,
    tenant, accountId, direction, cents, actor, date,
  );
  const act = (action: string, entryId: string, actNumber?: number, receiptId = receipt) => one(
    `INSERT INTO impound_manual_settlements
       (tenant_id, process_id, actor_user_id, client_action_id, request_fingerprint, title_id, entry_id, account_id,
        payment_method, amount, paid_at, receipt_snapshot, created_by, origin, payment_intent_id, receipt_id, act_n, posting_date)
       VALUES ($1, $2, $3, $4, repeat('a', 64), $5, $6, $7, 'pix', 6, '2027-01-31 23:40Z', '{}'::jsonb,
         $3, CASE WHEN $8::int IS NULL THEN 'counter' ELSE 'online' END, $9, $10, $8, $11) RETURNING id`,
    tenant, processId, actor, action, title, entryId, origin, actNumber ?? null,
    actNumber ? intent : null, actNumber ? receiptId : null, actNumber ? "2027-02-01" : null,
  );
  const event = (input: {
    kind: "capture" | "refund" | "dispute_debit";
    key: string;
    movement?: string;
    cents: number;
    occurredAt?: string;
    entryId?: string;
    postingDate?: string;
    effective?: boolean;
    serviceCents?: number;
    receiptId?: string;
  }) => one(
    `INSERT INTO impound_payment_money_events (tenant_id, receipt_id, kind, provider_fact_key, provider_movement_id,
       gross_cents, service_cents, occurred_at, posting_date, account_id, entry_id, effective_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    tenant, input.receiptId ?? receipt, input.kind, input.key, input.movement ?? null, input.cents,
    input.effective ? input.serviceCents ?? input.cents : null, input.occurredAt ?? "2027-01-31 23:40Z", input.postingDate ?? null,
    input.effective ? origin : null, input.entryId ?? null, input.effective ? "2027-02-04 15:00Z" : null,
  );
  const allocation = (settlement: string, ingress: string, receiptId = receipt) => db.query(
    `INSERT INTO impound_online_settlement_allocations (tenant_id, receipt_id, settlement_id, money_event_id, service_cents)
       VALUES ($1, $2, $3, $4, 600)`, [tenant, receiptId, settlement, ingress],
  );
  const unlink = (settlement: string, trigger: string | null, dispute: string | null, date: string | null, reason = "refund") =>
    db.query(`INSERT INTO impound_online_settlement_unlinks
       (tenant_id, receipt_id, settlement_id, trigger_money_event_id, dispute_id, occurred_at, posting_date, reason)
       VALUES ($1, $2, $3, $4, $5, '2027-02-03 14:00Z', $6, $7)`, [tenant, receipt, settlement, trigger, dispute, date, reason]);
  const link = (out: string, ingress: string, cents: number) => db.query(
    `INSERT INTO impound_payment_money_links (tenant_id, receipt_id, account_id, out_event_id, ingress_event_id, service_cents)
       VALUES ($1, $2, $3, $4, $5, $6)`, [tenant, receipt, origin, out, ingress, cents],
  );
  const charge = await one(
    `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
       VALUES ($1, $2, 'ADDITIONAL', 1, 6, 6, 'BRL') RETURNING id`, tenant, processId,
  );
  const line = (settlement: string) => db.query(
    "INSERT INTO impound_manual_settlement_lines (tenant_id, settlement_id, charge_id, amount) VALUES ($1, $2, $3, 6)",
    [tenant, settlement, charge],
  );
  return { tenant, receipt, other, entry, act, event, allocation, unlink, link, newReceipt, line };
}

async function succession(db: Client) {
  const f = await fixtures(db);
  const entry = await f.entry();
  const ingress = await f.event({ kind: "capture", key: "ch_confirmada", cents: 1000, entryId: entry, effective: true, postingDate: "2027-02-01" });
  const first = await f.act("online:1", entry, 1);
  await f.allocation(first, ingress);
  await f.line(first);
  const second = await f.act("online:2", entry, 2);
  await refuses(db, () => f.line(second), "23505", "impound_settlement_line_single_active");
  await f.unlink(first, null, "dp_confirmada", "2027-02-03", "dispute");
  await f.line(second);
  await f.allocation(second, ingress);
  const active = await db.query(`SELECT a.settlement_id, a.service_cents FROM impound_online_settlement_allocations a
    WHERE a.tenant_id = $1 AND a.receipt_id = $2 AND NOT EXISTS (
      SELECT 1 FROM impound_online_settlement_unlinks u WHERE u.tenant_id = a.tenant_id AND u.settlement_id = a.settlement_id)`,
  [f.tenant, f.receipt]);
  assert.deepEqual(active.rows, [{ settlement_id: second, service_cents: "600" }]);
  await refuses(db, () => f.act("online:repetido", entry, 2), "23505", "impound_manual_settlements_online_act_key");
  const counterEntry = await f.entry();
  await f.act("counter:1", counterEntry);
  await refuses(db, () => f.act("counter:2", counterEntry), "23505", "impound_manual_settlements_entry_key");
}

async function repeatRefund(db: Client) {
  const f = await fixtures(db);
  const out = await f.entry("out", undefined, 100);
  await f.event({ kind: "refund", key: "re_jan", cents: 100, entryId: out, effective: true, postingDate: "2027-02-01" });
  const anotherOut = await f.entry("out", undefined, 100);
  await refuses(db, () => f.event({
    kind: "refund", key: "re_jan", cents: 100, entryId: anotherOut, effective: true, postingDate: "2027-02-01",
  }), "23505", "impound_payment_money_events_fact_key");
}

async function wrongAccount(db: Client) {
  const f = await fixtures(db);
  const entry = await f.entry("out", f.other, 100);
  await refuses(db, () => f.event({
    kind: "refund", key: "re_wrong", cents: 100, entryId: entry, effective: true, postingDate: "2027-02-01",
  }), "23503", "impound_payment_money_events_entry_fkey");
}

async function missingPostingDate(db: Client) {
  const f = await fixtures(db);
  const entry = await f.entry();
  await refuses(db, () => f.event({
    kind: "capture", key: "ch_missing_date", cents: 1000, entryId: entry, effective: true,
  }), "23514", "impound_payment_money_events_posting_chk");
}

test("T-1 · catálogo, fatos efetivos, dois re_, ida e volta e vermelhos BO34a/b/c e BO40", {
  skip: !databaseUrl && "Executado no backend-postgres com DATABASE_URL.",
}, async (t) => {
  assert.ok(databaseUrl);
  const source = new URL(databaseUrl);
  const database = "onlregra_" + randomUUID().replaceAll("-", "");
  const admin = new Client({ connectionString: source.toString() });
  await admin.connect();
  let db: Client | undefined;
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    const target = new URL(source);
    target.pathname = "/" + database;
    const require = createRequire(import.meta.url);
    execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe",
    });
    db = new Client({ connectionString: target.toString() });
    await db.connect();
    const client = db;
    const isolated = async (work: () => Promise<void>) => {
      await client.query("BEGIN");
      try { await work(); } finally { await client.query("ROLLBACK"); }
    };
    await t.test("CA-1 catálogo e T-MED-db-8", () => checkCatalog(client));
    await t.test("CA-1 ingresso em dois atos sucessivos e guarda do balcão", () => isolated(() => succession(client)));
    await t.test("CA-1 mesmo re_ com outro lançamento é recusado", () => isolated(() => repeatRefund(client)));
    await t.test("CA-1 saída não usa outra conta da mesma organização", () => isolated(() => wrongAccount(client)));
    await t.test("CA-1 movimento exige posting_date", () => isolated(() => missingPostingDate(client)));
    await t.test("CA-1 dois re_ com datas e vínculos, observação separada", () => isolated(() => refundHistory(client)));
    await t.test("CA-1 papel de aplicação lê pelo contexto corrente sob RLS", async () => {
      const prisma = createPrismaClient(target.toString());
      try {
        const runtime = await createEphemeralRole(prisma, target.toString());
        try {
          await isolated(() => checkRls(client, runtime.roleName));
        } finally {
          await runtime.drop();
        }
      } finally {
        await prisma.$disconnect();
      }
    });
    await t.test("CA-1 volta restaura o balcão, reentrada restaura o contrato", () => isolated(() => drill(client)));
    const mutations = [
      ["BO34a", `DROP INDEX impound_manual_settlements_entry_key;
        CREATE UNIQUE INDEX impound_manual_settlements_entry_key ON impound_manual_settlements (tenant_id, entry_id)`, succession, { code: "23505", constraint: "impound_manual_settlements_entry_key" }],
      ["BO34b", "ALTER TABLE impound_payment_money_events DROP CONSTRAINT impound_payment_money_events_fact_key", repeatRefund, { code: "ERR_ASSERTION" }],
      ["BO34c", `ALTER TABLE impound_payment_money_events DROP CONSTRAINT impound_payment_money_events_entry_fkey,
        ADD CONSTRAINT impound_payment_money_events_entry_fkey FOREIGN KEY (tenant_id, entry_id)
        REFERENCES financial_entries(tenant_id, id) ON DELETE RESTRICT`, wrongAccount, { code: "ERR_ASSERTION" }],
      ["BO40", `ALTER TABLE impound_payment_money_events DROP CONSTRAINT impound_payment_money_events_posting_chk,
        ADD CONSTRAINT impound_payment_money_events_posting_chk CHECK (entry_id IS NOT NULL OR posting_date IS NULL)`, missingPostingDate, { code: "ERR_ASSERTION" }],
    ] as const;
    for (const [name, sql, proof, expected] of mutations) {
      await t.test(name + " derruba sua prova de produto", () => isolated(async () => {
        await client.query(sql);
        await assert.rejects(() => proof(client), expected);
      }));
    }
    await t.test("mutações restauradas: catálogo integral", () => checkCatalog(client));
  } finally {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.end();
  }
});

async function checkCatalog(db: Client) {
  const indexes = {
    impound_payment_receipts_charge_key:
      "CREATE UNIQUE INDEX impound_payment_receipts_charge_key ON impound_payment_receipts USING btree (provider, external_charge_id)",
    impound_manual_settlements_entry_key:
      "CREATE UNIQUE INDEX impound_manual_settlements_entry_key ON impound_manual_settlements USING btree (tenant_id, entry_id) WHERE (origin = 'counter'::text)",
    impound_manual_settlements_actor_action_key:
      "CREATE UNIQUE INDEX impound_manual_settlements_actor_action_key ON impound_manual_settlements USING btree (tenant_id, actor_user_id, client_action_id)",
    impound_payment_money_events_movement_key:
      "CREATE UNIQUE INDEX impound_payment_money_events_movement_key ON impound_payment_money_events USING btree (tenant_id, receipt_id, provider_movement_id) WHERE (provider_movement_id IS NOT NULL)",
    impound_payment_money_events_entry_key:
      "CREATE UNIQUE INDEX impound_payment_money_events_entry_key ON impound_payment_money_events USING btree (tenant_id, entry_id) WHERE (entry_id IS NOT NULL)",
    impound_settlement_reversals_counter_entry_key:
      "CREATE UNIQUE INDEX impound_settlement_reversals_counter_entry_key ON impound_settlement_reversals USING btree (tenant_id, counter_entry_id)",
  };
  const indexRows = await db.query(
    "SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])",
    [Object.keys(indexes)],
  );
  assert.deepEqual(Object.fromEntries(indexRows.rows.map(({ name, def }) => [name, definition(def)])), indexes);
  const constraints = {
    impound_payment_receipts_intent_fkey: "FOREIGN KEY (tenant_id, intent_id) REFERENCES impound_payment_intents(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_payment_receipts_origin_fkey: "FOREIGN KEY (tenant_id, origin_account_id) REFERENCES financial_accounts(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_payment_money_events_fact_key: "UNIQUE (tenant_id, receipt_id, kind, provider_fact_key)",
    impound_payment_money_events_entry_fkey: "FOREIGN KEY (tenant_id, account_id, entry_id) REFERENCES financial_entries(tenant_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_payment_money_events_receipt_account_fkey: "FOREIGN KEY (tenant_id, receipt_id, account_id) REFERENCES impound_payment_receipts(tenant_id, id, origin_account_id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_payment_money_events_posting_chk: "CHECK ((((entry_id IS NOT NULL) AND (posting_date IS NOT NULL)) OR ((entry_id IS NULL) AND (posting_date IS NULL))))",
    impound_payment_money_links_out_fkey: "FOREIGN KEY (tenant_id, receipt_id, account_id, out_event_id) REFERENCES impound_payment_money_events(tenant_id, receipt_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_payment_money_links_ingress_fkey: "FOREIGN KEY (tenant_id, receipt_id, account_id, ingress_event_id) REFERENCES impound_payment_money_events(tenant_id, receipt_id, account_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_manual_settlements_online_act_key: "UNIQUE (tenant_id, receipt_id, act_n)",
    impound_manual_settlements_online_receipt_fkey: "FOREIGN KEY (tenant_id, receipt_id, payment_intent_id, account_id) REFERENCES impound_payment_receipts(tenant_id, id, intent_id, origin_account_id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_online_settlement_allocations_act_fkey: "FOREIGN KEY (tenant_id, receipt_id, settlement_id) REFERENCES impound_manual_settlements(tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_online_settlement_allocations_event_fkey: "FOREIGN KEY (tenant_id, receipt_id, money_event_id) REFERENCES impound_payment_money_events(tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_online_settlement_unlinks_act_fkey: "FOREIGN KEY (tenant_id, receipt_id, settlement_id) REFERENCES impound_manual_settlements(tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_online_settlement_unlinks_event_fkey: "FOREIGN KEY (tenant_id, receipt_id, trigger_money_event_id) REFERENCES impound_payment_money_events(tenant_id, receipt_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    impound_online_settlement_unlinks_dispute_fkey: "FOREIGN KEY (tenant_id, receipt_id, dispute_id) REFERENCES impound_payment_receipts(tenant_id, id, dispute_id) ON UPDATE RESTRICT ON DELETE RESTRICT",
  };
  const constraintRows = await db.query(`SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`, [Object.keys(constraints)]);
  assert.deepEqual(Object.fromEntries(constraintRows.rows.map(({ name, def }) => [name, definition(def)])), constraints);
  const date = await db.query(`SELECT format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required FROM pg_attribute a
     WHERE a.attrelid = 'impound_online_settlement_unlinks'::regclass AND a.attname = 'posting_date'`);
  assert.deepEqual(date.rows, [{ type: "date", required: true }]);
  const actual = await db.query(`SELECT relname AS name, relrowsecurity AS enabled, relforcerowsecurity AS forced
    FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND
      relforcerowsecurity AND relname = ANY($1::text[]) ORDER BY relname`, [tables]);
  assert.deepEqual(actual.rows, [...tables].sort().map((name) => ({ name, enabled: true, forced: true })));
  const policies = await db.query(`SELECT tablename, policyname, qual, with_check
    FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY tablename`, [tables]);
  const scope = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policies.rows, [...tables].sort().map((tablename) => ({
    tablename, policyname: tablename + "_tenant_isolation", qual: scope, with_check: scope,
  })));
  const triggers = await db.query(`SELECT c.relname AS name, pg_get_triggerdef(t.oid) AS def
    FROM pg_class c JOIN pg_trigger t ON t.tgrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])
      AND t.tgname = c.relname || '_block_mutation' ORDER BY c.relname`, [tables]);
  assert.deepEqual(triggers.rows.map(({ name, def }) => [name, definition(def)]), [...tables].sort().map((name) => {
    const timing = name === "impound_payment_receipts" || name === "impound_payment_money_events" ? "DELETE" : "DELETE OR UPDATE";
    return [name, "CREATE TRIGGER " + name + "_block_mutation BEFORE " + timing + " ON " + name
      + " FOR EACH ROW EXECUTE FUNCTION impound_manual_settlements_block_mutation()"];
  }));
  const census = await db.query(`SELECT c.relname AS name FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relforcerowsecurity
      AND a.attname = 'tenant_id' AND a.attnotnull AND NOT a.attisdropped
      AND c.relname NOT IN ('cloud_charge_rules', 'roles', 'platform_audit_logs') ORDER BY c.relname`);
  assert.deepEqual(census.rows.map((row) => row.name), [...CENSORED_TENANT_TABLES, ...buildTechnicalTables()].sort());
}

async function refundHistory(db: Client) {
  const f = await fixtures(db);
  await refuses(db, () => f.newReceipt("ch_confirmada"), "23505", "impound_payment_receipts_charge_key");
  await refuses(db, () => f.newReceipt("ch_invalid", "pi_confirmado", 1101), "23514", "impound_payment_receipts_refunds_chk");
  await refuses(db, () => f.event({ kind: "refund", key: "re_future", cents: 150, postingDate: "2027-02-01" }),
    "23514", "impound_payment_money_events_posting_chk");
  const entry = await f.entry();
  const ingress = await f.event({ kind: "capture", key: "ch_confirmada", cents: 1000, entryId: entry, effective: true, postingDate: "2027-02-01" });
  const fees = await f.event({ kind: "capture", key: "ch_tarifa", cents: 100, serviceCents: 0, effective: true });
  const feeEvent = await db.query(`SELECT service_cents::int, posting_date, entry_id, effective_at IS NOT NULL AS effective
    FROM impound_payment_money_events WHERE tenant_id = $1 AND receipt_id = $2 AND id = $3`, [f.tenant, f.receipt, fees]);
  assert.deepEqual(feeEvent.rows, [{ service_cents: 0, posting_date: null, entry_id: null, effective: true }]);
  const reJan = await f.event({ kind: "refund", key: "re_jan", movement: "txn_jan", cents: 100,
    entryId: await f.entry("out", undefined, 100), effective: true, postingDate: "2027-02-01" });
  const reFeb = await f.event({ kind: "refund", key: "re_fev", movement: "txn_fev", cents: 150, occurredAt: "2027-02-03 14:00Z" });
  await refuses(db, () => f.event({ kind: "dispute_debit", key: "dp_debito", movement: "txn_fev", cents: 150 }),
    "23505", "impound_payment_money_events_movement_key");
  await f.link(reJan, ingress, 100);
  const act = await f.act("online:refund", entry, 1);
  await f.allocation(act, ingress);
  const anotherReceipt = await f.newReceipt("ch_outra");
  const otherIngress = await f.event({
    kind: "capture", key: "ch_outra", cents: 1000, entryId: await f.entry(),
    effective: true, postingDate: "2027-02-01", receiptId: anotherReceipt,
  });
  await refuses(db, () => f.allocation(act, otherIngress, anotherReceipt), "23503", "impound_online_settlement_allocations_act_fkey");
  await refuses(db, () => f.unlink(act, reJan, null, null), "23502");
  await refuses(db, () => f.unlink(act, reJan, "dp_confirmada", "2027-02-01"), "23514", "impound_online_settlement_unlinks_trigger_chk");
  await refuses(db, () => f.unlink(act, null, "dp_outra", "2027-02-01", "dispute"), "23503", "impound_online_settlement_unlinks_dispute_fkey");
  await refuses(db, () => f.unlink(act, ingress, null, "2027-02-01"), "23514", "impound_online_settlement_unlinks_trigger_chk");
  await f.unlink(act, reJan, null, "2027-02-01");
  const rows = async () => (await db.query(`SELECT provider_fact_key, occurred_at, posting_date::text, service_cents::int, entry_id
    FROM impound_payment_money_events WHERE tenant_id = $1 AND receipt_id = $2 AND kind = 'refund'
    ORDER BY occurred_at, provider_fact_key`, [f.tenant, f.receipt])).rows;
  const before = await rows();
  assert.deepEqual(before.map((row) => [row.provider_fact_key, row.occurred_at.toISOString(), row.posting_date, row.service_cents]), [
    ["re_jan", "2027-01-31T23:40:00.000Z", "2027-02-01", 100],
    ["re_fev", "2027-02-03T14:00:00.000Z", null, null],
  ]);
  const exit = await f.entry("out", undefined, 150, "2027-02-03");
  await db.query(`UPDATE impound_payment_money_events
    SET entry_id = $3, account_id = (SELECT origin_account_id FROM impound_payment_receipts WHERE tenant_id = $1 AND id = $4),
      posting_date = '2027-02-03', effective_at = '2027-02-04 15:00Z', service_cents = 150
    WHERE tenant_id = $1 AND id = $2`, [f.tenant, reFeb, exit, f.receipt]);
  await f.link(reFeb, ingress, 150);
  await db.query(`UPDATE impound_payment_receipts SET refunded_cents = 250, refunded_service_cents = 250,
    applied_service_cents = 0, held_service_cents = 750, held_reason = 'reversal_remainder'
    WHERE tenant_id = $1 AND id = $2`, [f.tenant, f.receipt]);
  const after = await rows();
  assert.deepEqual(after, [before[0], {
    provider_fact_key: "re_fev", occurred_at: new Date("2027-02-03T14:00:00Z"),
    posting_date: "2027-02-03", entry_id: exit, service_cents: 150,
  }]);
  const recorded = await db.query(`SELECT r.provider_payment_intent_id, r.refunded_observed_cents::int, r.refunded_cents::int,
      sum(l.service_cents)::int AS linked
    FROM impound_payment_receipts r JOIN impound_payment_money_links l ON l.tenant_id = r.tenant_id AND l.receipt_id = r.id
    WHERE r.tenant_id = $1 AND r.id = $2 GROUP BY r.id`, [f.tenant, f.receipt]);
  assert.deepEqual(recorded.rows, [{ provider_payment_intent_id: "pi_confirmado", refunded_observed_cents: 250, refunded_cents: 250, linked: 250 }]);
}

async function checkRls(db: Client, roleName: string) {
  const f = await fixtures(db);
  await db.query(`SET LOCAL ROLE "${roleName}"`);
  const roleResult = await db.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(roleResult.rows, [{ rolsuper: false, rolbypassrls: false }]);
  const own = await db.query("SELECT id FROM impound_payment_receipts");
  assert.deepEqual(own.rows, [{ id: f.receipt }]);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");
  const unscoped = await db.query("SELECT id FROM impound_payment_receipts");
  assert.deepEqual(unscoped.rows, []);
}

async function drill(db: Client) {
  const sql = readFileSync(migrationPath, "utf8").replaceAll("\r\n", "\n");
  const up = sql.match(/^BEGIN;\n([\s\S]+?)\nCOMMIT;/m)?.[1];
  assert.ok(up);
  const down = sql.split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
  assert.ok(down);
  // A volta desfaz da mais nova para a mais antiga (decisão do coordenador): as migrações do
  // veículo penduram FKs novos em impound_payment_receipts (20270114090400 vehicle_margin_return_
  // requests e 20270114090300 vehicle_margin_ledger_entries.payment_receipt_id); sem os rodapés
  // delas o DROP TABLE do rollback on-line morre em 2BP01. Cada rodapé desfaz só o que a própria
  // migração criou — nunca CASCADE.
  const vehicleSql = (migration: string) => readFileSync(`prisma/migrations/${migration}/migration.sql`, "utf8").replaceAll("\r\n", "\n");
  const footerOf = (text: string) => {
    const footer = text.split("-- ROLLBACK SQL\n")[1]?.split("\n").filter((line) => line.startsWith("-- ")).map((line) => line.slice(3)).join("\n");
    assert.ok(footer);
    return footer;
  };
  const bodyOf = (text: string) => {
    const body = text.match(/^BEGIN;\n([\s\S]+?)\nCOMMIT;/m)?.[1];
    assert.ok(body);
    return body;
  };
  const notice = vehicleSql("20270114090300_vehicle_connect_notice");
  const reversal = vehicleSql("20270114090400_vehicle_margin_reversal");
  await db.query(footerOf(reversal));
  await db.query(footerOf(notice));
  await db.query(down);
  const names = await db.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[])", [tables]);
  assert.deepEqual(names.rows, []);
  const legacy = await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'impound_manual_settlements_entry_key'");
  assert.equal(definition(legacy.rows[0]?.indexdef),
    "CREATE UNIQUE INDEX impound_manual_settlements_entry_key ON impound_manual_settlements USING btree (tenant_id, entry_id)");
  await db.query(up);
  // O censo integral do checkCatalog exige as tabelas do veículo de volta: re-aplica os corpos na
  // ordem (a 20270114090500 não foi desfeita — nada dela bloqueia a volta — e re-aplicar o corpo
  // dela daria 42723 na função, que segue existindo; os vínculos dela caíram com as tabelas).
  await db.query(bodyOf(notice));
  await db.query(bodyOf(reversal));
  await checkCatalog(db);
}
