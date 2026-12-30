import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const directory = new URL("../prisma/migrations/", import.meta.url);
const balance = "20270113010100_payout_charge_balance_hold_refunds";
const releaseCap = "20270113010200_payout_hold_active_release_cap";
const dispatch = "20270113010400_payout_outbox_dispatch";
const recovery = "20270113010600_payout_refund_recovery_integrity";
const webhook = "20270113030002_provider_webhook_key_confirmation";
const outboxColumns = {
  next_attempt_at: "timestamp with time zone",
  lease_until: "timestamp with time zone",
  claim_token: "uuid",
  operation_fingerprint: "text",
  provider_evidence: "jsonb",
};

const deferred = (name: string, events: string, table: string, fn: string) =>
  `CREATE CONSTRAINT TRIGGER ${name} AFTER ${events} ON public.${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${fn}()`;

const expected = new Map<string, { functions: string[]; definitions: Record<string, string> }>([
  [balance, {
    functions: ["payout_hold_delivered_amount", "payout_charge_assert_balance"],
    definitions: {
      "trigger:payout_hold_refund_parts.payout_hold_refund_balance_trigger":
        deferred("payout_hold_refund_balance_trigger", "INSERT", "payout_hold_refund_parts", "payout_charge_assert_balance"),
    },
  }],
  [releaseCap, {
    functions: ["payout_hold_draw_cap"],
    definitions: {
      "trigger:payout_hold_releases.payout_hold_release_draw_cap_trigger":
        deferred("payout_hold_release_draw_cap_trigger", "INSERT", "payout_hold_releases", "payout_hold_draw_cap"),
    },
  }],
  [dispatch, {
    functions: ["payout_hold_delivered_amount", "payout_outbox_check_evidence", "payout_outbox_check_release_completion"],
    definitions: {
      ...Object.fromEntries(Object.entries(outboxColumns).map(([name, type]) =>
        [`column:payout_outbox_events.${name}`, JSON.stringify([type, false, null, "", ""]).replace(/,/g, ", ")])),
      "constraint:payout_outbox_events.payout_outbox_lease_complete_check":
        "CHECK (((claim_token IS NULL) = (lease_until IS NULL)))",
      "index:payout_outbox_dispatch_ready_idx":
        "CREATE INDEX payout_outbox_dispatch_ready_idx ON public.payout_outbox_events USING btree (tenant_id, occurred_at, id) WHERE (status = 'PENDING'::text)",
      "trigger:payout_outbox_events.payout_outbox_evidence_trigger":
        "CREATE TRIGGER payout_outbox_evidence_trigger BEFORE UPDATE ON public.payout_outbox_events FOR EACH ROW EXECUTE FUNCTION payout_outbox_check_evidence()",
      "trigger:payout_outbox_events.payout_outbox_release_completion_trigger":
        deferred("payout_outbox_release_completion_trigger", "UPDATE", "payout_outbox_events", "payout_outbox_check_release_completion"),
    },
  }],
  [recovery, {
    functions: ["payout_refund_check_complete", "payout_refund_part_cap", "payout_refund_check_completion_evidence"],
    definitions: {
      "trigger:payout_refund_parts.payout_refund_allocation_completeness_trigger":
        deferred("payout_refund_allocation_completeness_trigger", "INSERT", "payout_refund_parts", "payout_refund_check_complete"),
      "trigger:payout_hold_refund_parts.payout_refund_hold_completeness_trigger":
        deferred("payout_refund_hold_completeness_trigger", "INSERT", "payout_hold_refund_parts", "payout_refund_check_complete"),
      "trigger:payout_refunds.payout_refund_recovery_completion_trigger":
        deferred("payout_refund_recovery_completion_trigger", "INSERT OR UPDATE", "payout_refunds", "payout_refund_check_completion_evidence"),
    },
  }],
  [webhook, {
    functions: [],
    definitions: {
      "column:provider_webhook_routes.confirmation_id": '["uuid", false, null, "", ""]',
      "index:provider_webhook_routes_confirmation_id_key":
        "CREATE UNIQUE INDEX provider_webhook_routes_confirmation_id_key ON public.provider_webhook_routes USING btree (confirmation_id)",
    },
  }],
]);

async function catalog(db: Client) {
  const { rows } = await db.query<{ key: string; definition: string }>(`
    SELECT 'table:' || c.relname AS key,
      jsonb_build_array(c.relkind, c.relrowsecurity, c.relforcerowsecurity)::text AS definition
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    UNION ALL
    SELECT 'column:' || c.relname || '.' || a.attname,
      jsonb_build_array(format_type(a.atttypid, a.atttypmod), a.attnotnull,
        pg_get_expr(d.adbin, d.adrelid), a.attgenerated, a.attidentity)::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    -- As restrições do tipo trigger já são registradas pela definição em pg_trigger.
    SELECT 'constraint:' || c.relname || '.' || p.conname, pg_get_constraintdef(p.oid)
    FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid
    WHERE c.relnamespace = 'public'::regnamespace AND p.contype <> 't'
    UNION ALL
    SELECT 'index:' || indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'trigger:' || c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
    UNION ALL
    SELECT 'function:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
      pg_get_functiondef(p.oid)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind <> 'a'
    ORDER BY 1
  `);
  return new Map(rows.map(({ key, definition }) => [key, definition]));
}

const seedTables = [
  "tenants", "users", "branches", "yards", "jurisdiction_profiles", "impound_processes",
  "impound_payment_intents", "provider_connections", "provider_webhook_routes", "payout_recipients",
  "payout_charges", "payout_allocations", "payout_holds", "payout_hold_releases",
  "payout_outbox_events", "payout_refunds", "payout_hold_refund_parts", "payout_refund_parts",
] as const;

async function oldRows(db: Client, tenant: string) {
  const selects = seedTables.map((table) =>
    `SELECT '${table}' AS table_name, to_jsonb(t) AS data, t.${table === "provider_webhook_routes" ? "webhook_key_hash" : "id"}::text AS row_key
     FROM public.${table} t
     WHERE t.${table === "tenants" ? "id" : "tenant_id"} = $1`);
  const { rows } = await db.query<{ table_name: typeof seedTables[number]; data: Record<string, unknown> }>(
    `SELECT table_name, data FROM (${selects.join(" UNION ALL ")}) AS seeded ORDER BY table_name, row_key`, [tenant],
  );
  return rows;
}

async function seedLedger(db: Client, tenant: string) {
  const actor = randomUUID();
  const branch = randomUUID();
  const yard = randomUUID();
  const profile = randomUUID();
  const process = randomUUID();
  const connection = randomUUID();
  const intent = randomUUID();
  const recipient = randomUUID();
  const charge = randomUUID();
  const hold = randomUUID();

  await db.query("BEGIN");
  try {
    await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Ensaio AD', 'trem-ad-drill')", [tenant]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    await db.query("INSERT INTO users (id, tenant_id, name, email) VALUES ($1, $2, 'Operador', 'ad@example.invalid')", [actor, tenant]);
    await db.query("INSERT INTO branches (id, tenant_id, name, code, kind) VALUES ($1, $2, 'Filial AD', 'FIL-AD', 'FILIAL')", [branch, tenant]);
    await db.query("INSERT INTO yards (id, tenant_id, branch_id, name, address) VALUES ($1, $2, $3, 'Pátio AD', 'Rua de teste')", [yard, tenant, branch]);
    await db.query("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1, $2, 'Perfil AD', 'PUBLIC_AGREEMENT')", [profile, tenant]);
    await db.query(`
      INSERT INTO impound_processes (id, tenant_id, yard_id, profile_id, origin_authority, vehicle_plate, status, entered_at)
      VALUES ($1, $2, $3, $4, 'Autoridade de teste', 'ABC1D23', 'ACTIVE_CUSTODY', '2026-06-01T00:00:00Z')
    `, [process, tenant, yard, profile]);
    await db.query(`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES ($1, $2, 'payment', 'asaas', 'sandbox', 'Conexão AD', 'active', $3)
    `, [connection, tenant, actor]);
    await db.query(`
      INSERT INTO provider_webhook_routes (webhook_key_hash, tenant_id, connection_id, created_by, revoked_at)
      VALUES (repeat('a', 64), $1, $2, $3, NULL), (repeat('b', 64), $1, $2, $3, now())
    `, [tenant, connection, actor]);
    await db.query(`
      INSERT INTO impound_payment_intents (id, tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, created_at, settled_charge_ids)
      VALUES ($1, $2, $3, 100.00, ARRAY['pix'], 'Pagador sintético', '00000000000',
        'asaas', $4, '2030-01-01T00:00:00Z', '2026-06-01T00:00:00Z', '{}'::uuid[])
    `, [intent, tenant, process, connection]);
    await db.query(`
      INSERT INTO payout_recipients (id, tenant_id, kind, display_name, status, payment_account_ref, account_confirmed_at,
        created_by, updated_by, effective_from)
      VALUES ($1, $2, 'ORGANIZATION', 'Destinatário AD', 'ACTIVE', 'drill-ad', now(), $3, $3, '2025-01-01T00:00:00Z')
    `, [recipient, tenant, actor]);
    await db.query(`
      INSERT INTO payout_charges (id, tenant_id, intent_id, process_id, yard_id, yard_active, rule_business_at,
        service_due_amount, platform_margin_amount, gross_amount, gateway_fee_amount, tax_invoice_amount,
        tax_municipal_amount, distributable_base_amount)
      VALUES ($1, $2, $3, $4, $5, true, '2026-06-01T00:00:00Z', 100, 0, 100, 0, 0, 0, 100)
    `, [charge, tenant, intent, process, yard]);
    await db.query(`
      INSERT INTO payout_allocations (tenant_id, charge_id, intent_id, process_id, kind, recipient_id, payment_account_ref, amount)
      VALUES ($1, $2, $3, $4, 'RESIDUAL', $5, 'drill-ad', 0)
    `, [tenant, charge, intent, process, recipient]);
    await db.query(`
      INSERT INTO payout_holds (id, tenant_id, charge_id, intent_id, process_id, reason, amount, remaining_amount)
      VALUES ($1, $2, $3, $4, $5, 'NO_RULE', 100, 100)
    `, [hold, tenant, charge, intent, process]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  return { charge, intent, process, hold };
}

async function seedRefundAndRelease(db: Client, tenant: string, ledger: Awaited<ReturnType<typeof seedLedger>>) {
  const { charge, intent, process, hold } = ledger;
  const refund = randomUUID();
  const outbox = randomUUID();
  await db.query("BEGIN");
  try {
    await db.query(`
      INSERT INTO payout_refunds (id, tenant_id, charge_id, intent_id, process_id, refund_ref, amount, reason)
      VALUES ($1, $2, $3, $4, $5, 'estorno-ad', 25, 'Estorno de ensaio')
    `, [refund, tenant, charge, intent, process]);
    await db.query("UPDATE payout_holds SET remaining_amount = 75 WHERE tenant_id = $1 AND id = $2", [tenant, hold]);
    await db.query(`
      INSERT INTO payout_hold_refund_parts (tenant_id, refund_id, hold_id, amount) VALUES ($1, $2, $3, 25)
    `, [tenant, refund, hold]);
    await db.query(`
      INSERT INTO payout_outbox_events (id, tenant_id, aggregate_type, aggregate_id, event_type, payload, target, occurred_at, idempotency_key)
      VALUES ($1, $2, 'hold_release', $3, 'hold_release', '{}'::jsonb, 'asaas', now(), 'release-ad')
    `, [outbox, tenant, hold]);
    await db.query(`
      INSERT INTO payout_hold_releases (tenant_id, hold_id, outbox_event_id, released_amount) VALUES ($1, $2, $3, 75)
    `, [tenant, hold, outbox]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function assertDispatchIndex(db: Client, installed: Map<string, string>, tenant: string, hold: string) {
  const index = "payout_outbox_yard_credit_unique";
  await db.query("BEGIN");
  try {
    // Deixe o PostgreSQL normalizar a expressão e o predicado completos com o mesmo deparser.
    await db.query(`
      CREATE TEMP TABLE drill_ad_index (LIKE payout_outbox_events);
      CREATE UNIQUE INDEX payout_outbox_yard_credit_unique ON drill_ad_index
        (tenant_id, target, (provider_evidence -> 0 ->> 'referenceHash'))
        WHERE status = 'SENT' AND event_type = 'hold_release' AND provider_evidence -> 0 ->> 'role' = 'YARD';
    `);
    const { rows: [reference] } = await db.query<{ definition: string }>(
      "SELECT pg_get_indexdef('pg_temp.payout_outbox_yard_credit_unique'::regclass) AS definition",
    );
    assert.equal(installed.get(`index:${index}`),
      reference.definition.replace(/ON (?:pg_temp(?:_\d+)?\.)?drill_ad_index\b/, "ON public.payout_outbox_events"));

    // Uma linha antiga nunca tem a evidência exigida pelo predicado. Exercite a colisão
    // com duas novas linhas descartáveis, com chaves de idempotência distintas.
    const insert = (key: string) => db.query(`
      INSERT INTO payout_outbox_events (tenant_id, aggregate_type, aggregate_id, event_type, payload,
        target, occurred_at, idempotency_key, status, provider_evidence)
      VALUES ($1, 'hold_release', $2, 'hold_release', '{}'::jsonb, 'asaas', now(), $3, 'SENT',
        jsonb_build_array(jsonb_build_object('role', 'YARD', 'referenceHash', repeat('d', 64), 'amountCents', 7500)))
    `, [tenant, hold, key]);
    await insert("credito-ad-1");
    await assert.rejects(insert("credito-ad-2"), { code: "23505", constraint: index });
  } finally {
    await db.query("ROLLBACK");
  }
  await assert.rejects(db.query(
    "UPDATE payout_outbox_events SET claim_token = $2 WHERE tenant_id = $1 AND idempotency_key = 'release-ad'",
    [tenant, randomUUID()],
  ), { code: "23514", constraint: "payout_outbox_lease_complete_check" });
}

async function assertWebhookUniqueness(db: Client, tenant: string) {
  await db.query("BEGIN");
  try {
    const confirmation = randomUUID();
    const assign = (key: string) => db.query(
      "UPDATE provider_webhook_routes SET confirmation_id = $3 WHERE tenant_id = $1 AND webhook_key_hash = $2",
      [tenant, key.repeat(64), confirmation],
    );
    assert.equal((await assign("a")).rowCount, 1);
    await assert.rejects(assign("b"), { code: "23505", constraint: "provider_webhook_routes_confirmation_id_key" });
  } finally {
    await db.query("ROLLBACK");
  }
}

test("AD · as cinco migrações restauram catálogo e dados em cada prefixo interrompido", { timeout: 900_000 }, async (context) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL é necessária no backend-postgres");
  const database = `trem_ad_drill_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: databaseUrl });
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  const lock = createPrismaClient(databaseUrl);
  const ordered = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name).sort();
  for (const name of expected.keys()) assert.ok(ordered.includes(name), name);

  const tenant = randomUUID();
  let ledger: Awaited<ReturnType<typeof seedLedger>> | undefined;
  await admin.connect();
  try {
    await withRoleCatalogLock(lock, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      await db.query("SET TIME ZONE 'UTC'");
      for (const name of ordered) {
        const sql = readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");
        const target = expected.get(name);
        if (!target) {
          try {
            await db.query(sql);
          } catch (cause) {
            throw new Error(`Falha ao aplicar o histórico em ${name}`, { cause });
          }
          continue;
        }

        if (name === balance) ledger = await seedLedger(db, tenant);
        assert.ok(ledger, "cobrança histórica semeada antes da primeira migração");
        const { hold } = ledger;
        if (name === releaseCap) await seedRefundAndRelease(db, tenant, ledger);

        let verified = false;
        await context.test(name, async () => {
          const statements = splitStatements(sql);
          assert.equal(statements[0]?.code, "BEGIN");
          assert.equal(statements.at(-1)?.code, "COMMIT");
          const body = statements.slice(1, -1);
          assert.ok(body.length > 1);

          const beforeCatalog = await catalog(db);
          const beforeRows = await oldRows(db, tenant);
          const requiredTable = name === webhook ? "provider_webhook_routes"
            : name === dispatch ? "payout_outbox_events"
            : name === recovery ? "payout_hold_refund_parts"
            : name === releaseCap ? "payout_hold_releases" : "payout_holds";
          assert.ok(beforeRows.some(({ table_name }) => table_name === requiredTable), requiredTable);
          if (name === dispatch) {
            assert.ok(beforeRows.some(({ table_name, data }) => table_name === "payout_outbox_events" && data.status === "PENDING"));
          }

          for (let k = 1; k <= body.length; k++) {
            await db.query("BEGIN");
            try {
              for (const { text } of body.slice(0, k)) await db.query(text);
              await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" }, `falha injetada após ${k} sentenças`);
            } finally {
              await db.query("ROLLBACK");
            }
            assert.deepEqual(await catalog(db), beforeCatalog, `catálogo após rollback do prefixo ${k}`);
            assert.deepEqual(await oldRows(db, tenant), beforeRows, `linhas após rollback do prefixo ${k}`);
          }

          await db.query(sql);
          const installed = await catalog(db);
          const definitions = new Map(Object.entries(target.definitions));
          for (const fn of target.functions) {
            const prefix = `function:${fn}(`;
            const functions = [...installed].filter(([key]) => key.startsWith(prefix));
            assert.equal(functions.length, 1, fn);
            const [[key, definition]] = functions;
            const statement = body.find(({ text }) => new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION "?${fn}"?\\(`, "i").test(text));
            assert.ok(statement, fn);
            assert.equal(definition.match(/\$function\$([\s\S]*?)\$function\$/)?.[1], statement.text.split("$$")[1], fn);
            definitions.set(key, definition);
          }
          for (const [key, definition] of definitions) {
            const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
            assert.ok(installed.has(key), key);
            assert.equal(normalize(installed.get(key)!), normalize(definition), key);
          }
          if (name === dispatch) {
            await assertDispatchIndex(db, installed, tenant, hold);
            definitions.set("index:payout_outbox_yard_credit_unique", installed.get("index:payout_outbox_yard_credit_unique")!);
          }
          if (name === webhook) await assertWebhookUniqueness(db, tenant);
          const changed = new Set([...beforeCatalog.keys(), ...installed.keys()]);
          assert.deepEqual(
            [...changed].filter((key) => beforeCatalog.get(key) !== installed.get(key)).sort(),
            [...definitions.keys()].sort(),
            "deltas de catálogo após instalar a migração completa",
          );

          const addedTable = name === dispatch ? "payout_outbox_events" : name === webhook ? "provider_webhook_routes" : undefined;
          const newColumns = name === dispatch ? Object.keys(outboxColumns) : ["confirmation_id"];
          const nulls = Object.fromEntries(newColumns.map((column) => [column, null]));
          assert.deepEqual(await oldRows(db, tenant), beforeRows.map((row) =>
            row.table_name === addedTable ? { ...row, data: { ...row.data, ...nulls } } : row),
          "a migração inteira preserva as linhas antigas e inicializa as colunas novas com NULL");
          verified = true;
        });
        // node:test registra a falha do subteste e resolve a promessa. Pare no primeiro
        // erro para preservar o diagnóstico e evitar ensaiar um histórico incompleto.
        if (!verified || name === webhook) break;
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
