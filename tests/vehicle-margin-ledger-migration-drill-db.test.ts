import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// d15marg · etapa 2. Drill da migração `20270111020000_vehicle_margin_ledger`: rollback por prefixo (prova que o
// script é uma transação só) + invariantes do livro: imutabilidade, UNIQUE por (tenant, pagamento canônico, parcela),
// soma gross = base + margem + tarifa e o congelamento da regra (percentual/id/versão gravados, nunca relidos).

const table = "vehicle_margin_ledger_entries";
const migration = new URL(
  "../prisma/migrations/20270111020000_vehicle_margin_ledger/migration.sql",
  import.meta.url,
);

async function connectDb() {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatória no backend-postgres");
  const client = new Client({ connectionString });
  await client.connect();
  return client;
}

async function seedSchema(client: Client) {
  const schema = `vmargin_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);
  await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
  await client.query("CREATE TABLE yards (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id))");
  await client.query("CREATE TABLE platform_payout_share_rates (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id))");
  return schema;
}

test("margem do veículo: rollback de cada prefixo da migração", async () => {
  const client = await connectDb();
  const sql = await readFile(migration, "utf8");
  const body = splitStatements(sql).slice(1, -1);
  const tenant = randomUUID();
  const yard = randomUUID();
  const rate = randomUUID();
  try {
    const schema = await seedSchema(client);
    try {
      await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
      await client.query("INSERT INTO yards (id, tenant_id) VALUES ($1, $2)", [yard, tenant]);
      await client.query("INSERT INTO platform_payout_share_rates (id, tenant_id) VALUES ($1, $2)", [rate, tenant]);
      await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);

      for (let prefix = 1; prefix <= body.length; prefix++) {
        await client.query("BEGIN");
        for (const statement of body.slice(0, prefix)) await client.query(statement.text);
        await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
        await client.query("ROLLBACK");
        const residue = await client.query(
          `SELECT to_regclass($1) AS relation, to_regprocedure($2) AS routine`,
          [`${schema}.${table}`, `${schema}.${table}_guard_history()`],
        );
        assert.deepEqual(residue.rows, [{ relation: null, routine: null }], `prefixo ${prefix}`);
      }
    } finally {
      await client.query("ROLLBACK");
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});

test("margem do veículo: livro imutável, único por parcela e congela a regra de origem", async () => {
  const client = await connectDb();
  const sql = await readFile(migration, "utf8");
  const body = splitStatements(sql).slice(1, -1);
  const tenant = randomUUID();
  const yard = randomUUID();
  const rateA = randomUUID();
  const rateB = randomUUID();
  try {
    const schema = await seedSchema(client);
    try {
      await client.query("INSERT INTO tenants VALUES ($1)", [tenant]);
      await client.query("INSERT INTO yards (id, tenant_id) VALUES ($1, $2)", [yard, tenant]);
      await client.query("INSERT INTO platform_payout_share_rates (id, tenant_id) VALUES ($1, $2), ($3, $2)", [rateA, tenant, rateB]);
      await client.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
      for (const statement of body) await client.query(statement.text);

      const base = { tenant, yard, rate: rateA };
      // 1 centavo a 50% → margem 1 (half-up na fronteira do centavo); gross = 1 + 1 + 0.
      await client.query(
        `INSERT INTO ${table}
          (tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
           base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents, modality, evidence)
         VALUES ($1, $2, 'guia-01', 1, 'stripe_direct', now(), date '2026-01-01',
           1, $3, 3, 50.000000, 1, 0, 2, 'direct_charge', '{}')`,
        [base.tenant, base.yard, base.rate],
      );

      const frozen = await client.query(
        `SELECT rate_id, rate_version, rate_percent, margin_cents, gross_cents FROM ${table} WHERE canonical_payment_ref = 'guia-01'`,
      );
      assert.deepEqual(frozen.rows.map((r) => ({ rate_id: r.rate_id, rate_version: Number(r.rate_version), rate_percent: String(r.rate_percent), margin_cents: Number(r.margin_cents), gross_cents: Number(r.gross_cents) })),
        [{ rate_id: base.rate, rate_version: 3, rate_percent: "50.000000", margin_cents: 1, gross_cents: 2 }],
        "1 centavo a 50% vira margem 1 e congela taxa/versão/id da regra de origem");

      // Repetir o mesmo pagamento canônico (mesma parcela) → viola a unicidade, mesmo com outra regra.
      await assert.rejects(
        client.query(
          `INSERT INTO ${table}
            (tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
             base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents, modality, evidence)
           VALUES ($1, $2, 'guia-01', 1, 'stripe_direct', now(), date '2026-01-01',
             1, $3, 4, 60.000000, 1, 0, 2, 'direct_charge', '{}')`,
          [base.tenant, base.yard, rateB],
        ),
        { code: "23505" },
        "uma obrigação por parcela econômica",
      );

      // Imutabilidade: UPDATE proibido.
      await assert.rejects(
        client.query(`UPDATE ${table} SET margin_cents = 9 WHERE canonical_payment_ref = 'guia-01'`),
        { code: "23514" },
        "livro imutável: update proibido",
      );

      // Soma inválida recusada na fronteira (gross ≠ base + margem + tarifa).
      await assert.rejects(
        client.query(
          `INSERT INTO ${table}
            (tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
             base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents, modality, evidence)
           VALUES ($1, $2, 'guia-02', 1, 'stripe_direct', now(), date '2026-01-01',
             10000, $3, 3, 2.500000, 2500, 100, 10000, 'direct_charge', '{}')`,
          [base.tenant, base.yard, base.rate],
        ),
        { code: "23514" },
        "soma gross = base + margem + tarifa validada no banco",
      );
    } finally {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});