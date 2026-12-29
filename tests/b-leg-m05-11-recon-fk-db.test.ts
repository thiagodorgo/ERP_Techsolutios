import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { Client } from "pg";

import { withUtcSessionTimezone } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const foreignKey = "billing_provider_reconciliations_tenant_id_ledger_id_fkey";
const ledgerUnique = "billing_provider_reconciliations_ledger_id_key";
const dbOptions = { skip: !connectionString && "Defina DATABASE_URL para a suíte -db." };

async function withDatabase(run: (db: Client) => Promise<void>): Promise<void> {
  assert.ok(connectionString, "DATABASE_URL é obrigatória para o drill");
  const db = new Client({ connectionString: withUtcSessionTimezone(connectionString) });
  await db.connect();
  try {
    await db.query("BEGIN");
    await run(db);
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
}

async function seedLedger(db: Client) {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const yardId = randomUUID();
  const processId = randomUUID();
  const profileId = randomUUID();
  const connectionId = randomUUID();
  const intentId = randomUUID();
  const ledgerId = randomUUID();
  const tariffId = randomUUID();

  await db.query(
    "INSERT INTO tenants (id, name, slug) VALUES ($1, 'Organização A', $1::uuid::text), ($2, 'Organização B', $2::uuid::text)",
    [tenantId, otherTenantId],
  );
  const [{ id: branchId }] = (await db.query<{ id: string }>(
    "INSERT INTO branches (tenant_id, name, code, kind) VALUES ($1, 'Filial do drill', 'DRILL', 'FILIAL') RETURNING id", [tenantId],
  )).rows;
  await db.query("INSERT INTO yards (id, tenant_id, name, address, branch_id) VALUES ($1, $2, 'Pátio do drill', 'Rua Sintética', $3)", [yardId, tenantId, branchId]);
  await db.query("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1, $2, 'Perfil do drill', 'PUBLIC_AGREEMENT')", [profileId, tenantId]);
  await db.query(
    `INSERT INTO impound_processes
       (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head)
     VALUES ($1, $2, $3, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now(), now(), 0)`,
    [processId, tenantId, profileId],
  );
  await db.query(
    `INSERT INTO payment_connections (id, tenant_id, provider, scope, active, methods)
     VALUES ($1, $2, 'stripe', 'organization', true, ARRAY['pix'])`,
    [connectionId, tenantId],
  );
  await db.query(
    `INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
     VALUES ($1, $2, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())`,
    [connectionId, tenantId],
  );
  await db.query(
    `INSERT INTO impound_payment_intents
       (id, tenant_id, process_id, status, amount, methods, payer_name, payer_document, provider, payment_connection_id, expires_at, settled_charge_ids)
     VALUES ($1, $2, $3, 'pending', 1.01, ARRAY['pix'], 'Pagador do drill', '00000000000', 'stripe', $4, now() + interval '1 day', '{}'::uuid[])`,
    [intentId, tenantId, processId, connectionId],
  );
  await db.query(
    `INSERT INTO billing_provider_configs (provider, kind, environment)
     VALUES ('stripe', 'payment', 'sandbox') ON CONFLICT (provider) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO billing_provider_tariffs
       (id, provider, currency, payment_method, card_region, installment_count, fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
     VALUES ($1, 'stripe', 'BRL', 'pix', 'not_applicable', 0, 1, 0, 'gross_up_minimum_net_v1', clock_timestamp())`,
    [tariffId],
  );
  await db.query(
    `INSERT INTO impound_payment_ledgers
       (id, tenant_id, yard_id, intent_id, operation, provider, external_reference, service_due_cents,
        platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents, tariff_id,
        tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at, request_fingerprint)
     SELECT $1, $2, $3, $4, 'charge', provider, $1::uuid::text, 100, 0, 0, 1, 101, id,
            effective_from, payment_method, card_region, installment_count, fixed_fee_cents,
            percentage_rate_micros, calculation_rule, now(), repeat('a', 64)
     FROM billing_provider_tariffs WHERE id = $5`,
    [ledgerId, tenantId, yardId, intentId, tariffId],
  );
  return { tenantId, otherTenantId, yardId, intentId, ledgerId };
}

test("T-RECON-FK-01 aceita o par correto, mantém uma pendência por livro e rejeita organização divergente", dbOptions, async () => {
  await withDatabase(async (db) => {
    const { tenantId, otherTenantId, yardId, intentId, ledgerId } = await seedLedger(db);
    const insert = `INSERT INTO billing_provider_reconciliations
      (tenant_id, ledger_id, yard_id, intent_id, provider, expected_provider_fee_cents, reason)
      VALUES ($1, $2, $3, $4, 'stripe', 1, 'provider_fee_missing')
      RETURNING tenant_id, ledger_id, status`;
    const valid = await db.query(insert, [tenantId, ledgerId, yardId, intentId]);
    assert.deepEqual(valid.rows, [{ tenant_id: tenantId, ledger_id: ledgerId, status: "OPEN" }]);

    await db.query("SAVEPOINT duplicate");
    await assert.rejects(db.query(insert, [tenantId, ledgerId, yardId, intentId]), {
      code: "23505",
    });
    await db.query("ROLLBACK TO SAVEPOINT duplicate");

    await db.query("SAVEPOINT inconsistent");
    await assert.rejects(
      db.query("UPDATE billing_provider_reconciliations SET tenant_id = $1 WHERE ledger_id = $2", [otherTenantId, ledgerId]),
      { code: "23503", constraint: foreignKey },
      "a pendência não pode manter o ledger e passar para outra organização",
    );
    await db.query("ROLLBACK TO SAVEPOINT inconsistent");

    const retained = await db.query(
      "SELECT tenant_id, ledger_id, status FROM billing_provider_reconciliations WHERE ledger_id = $1",
      [ledgerId],
    );
    assert.deepEqual(retained.rows, valid.rows);
  });
});

test("T-RECON-FK-02 catálogo confirma a FK validada, o índice único e a fila por organização", dbOptions, async () => {
  await withDatabase(async (db) => {
    const constraints = await db.query(`
      SELECT conname AS name, convalidated AS validated, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'public.billing_provider_reconciliations'::regclass AND contype = 'f'
      ORDER BY conname
    `);
    assert.deepEqual(constraints.rows, [{
      name: foreignKey,
      validated: true,
      definition: "FOREIGN KEY (tenant_id, ledger_id) REFERENCES impound_payment_ledgers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    }]);

    const index = await db.query(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'billing_provider_reconciliations' AND indexname = $1
    `, [ledgerUnique]);
    assert.deepEqual(index.rows, [{
      indexdef: "CREATE UNIQUE INDEX billing_provider_reconciliations_ledger_id_key ON public.billing_provider_reconciliations USING btree (ledger_id)",
    }]);

    const security = await db.query(`
      SELECT relrowsecurity, relforcerowsecurity,
        ARRAY(SELECT polname::text FROM pg_policy WHERE polrelid = pg_class.oid ORDER BY polname) AS policies
      FROM pg_class WHERE oid = 'public.billing_provider_reconciliations'::regclass
    `);
    assert.deepEqual(security.rows, [{ relrowsecurity: true, relforcerowsecurity: true, policies: ["billing_provider_reconciliations_tenant_isolation"] }]);
  });
});
