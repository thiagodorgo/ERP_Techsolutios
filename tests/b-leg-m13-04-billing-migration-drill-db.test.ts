import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const migration = "prisma/migrations/20261230150000_b_leg_m13_04_billing_report_indexes/migration.sql";

const settledIndex = "process_charges_tenant_settled_process_idx";
const kindRefIndex = "process_charges_tenant_kind_ref_process_idx";
const billingIndexDefinitions = {
  [settledIndex]:
    "CREATE INDEX process_charges_tenant_settled_process_idx ON public.process_charges USING btree (tenant_id, settled_at, process_id) WHERE (settled_at IS NOT NULL)",
  [kindRefIndex]:
    "CREATE INDEX process_charges_tenant_kind_ref_process_idx ON public.process_charges USING btree (tenant_id, kind, ref_date, process_id) WHERE ((ref_date IS NOT NULL) AND (kind = ANY (ARRAY['DAILY'::text, 'ADJUSTMENT'::text])))",
  impound_manual_settlements_tenant_paid_process_idx:
    "CREATE INDEX impound_manual_settlements_tenant_paid_process_idx ON public.impound_manual_settlements USING btree (tenant_id, paid_at, process_id)",
  impound_settlement_reversals_tenant_occurred_settlement_idx:
    "CREATE INDEX impound_settlement_reversals_tenant_occurred_settlement_idx ON public.impound_settlement_reversals USING btree (tenant_id, occurred_at, settlement_id)",
};

async function assertIndexDefinition(
  db: Pick<ReturnType<typeof createPrismaClient>, "$queryRaw">,
  schema: string,
  name: string,
  expected: string,
) {
  const [index] = await db.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef FROM pg_indexes WHERE schemaname = ${schema} AND indexname = ${name}
  `;
  assert.ok(index, `índice ausente: ${schema}.${name}`);
  const definition = index.indexdef.replace(/\s+/g, " ").trim();
  // pg_get_indexdef pode usar o alias pg_temp para o esquema temporário desta sessão.
  const normalized = schema.startsWith("pg_temp_")
    ? definition.replace(`INDEX ${name} ON pg_temp.`, `INDEX ${name} ON ${schema}.`)
    : definition;
  assert.equal(normalized, expected, `indexdef divergente: ${name}`);
}

test("T-04a-12: confere as definições integrais dos índices de faturamento", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  try {
    for (const [name, expected] of Object.entries(billingIndexDefinitions)) {
      await assertIndexDefinition(db, "public", name, expected);
    }

    await db.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE process_charges (
        tenant_id uuid, process_id uuid, settled_at timestamptz, kind text, ref_date date
      ) ON COMMIT DROP`;
      await tx.$executeRaw`
        CREATE INDEX process_charges_tenant_settled_process_idx
        ON pg_temp.process_charges (tenant_id, settled_at, process_id) WHERE settled_at IS NULL
      `;
      await tx.$executeRaw`
        CREATE INDEX process_charges_tenant_kind_ref_process_idx
        ON pg_temp.process_charges (tenant_id, kind, ref_date, process_id)
        WHERE ref_date IS NOT NULL AND kind IN ('DAILY', 'REMOVAL')
      `;
      const [temp] = await tx.$queryRaw<Array<{ nspname: string }>>`
        SELECT nspname::text FROM pg_namespace WHERE oid = pg_my_temp_schema()
      `;
      assert.ok(temp, "schema temporário dos controles de predicado");
      const predicateChanges = [
        [settledIndex, "settled_at IS NOT NULL", "settled_at IS NULL"],
        [kindRefIndex, "'ADJUSTMENT'::text", "'REMOVAL'::text"],
      ] as const;
      for (const [name, original, changed] of predicateChanges) {
        const expected = billingIndexDefinitions[name].replace(" ON public.", ` ON ${temp.nspname}.`);
        await assert.rejects(assertIndexDefinition(tx, temp.nspname, name, expected), {
          code: "ERR_ASSERTION",
          message: new RegExp(`^indexdef divergente: ${name}(?:\\n|$)`),
          actual: expected.replace(original, changed),
          expected,
        });
      }
    });
  } finally {
    await db.$disconnect();
  }
});

test("T-04a-13: aplica e reaplica a migração de faturamento após rollback", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const rollback = new Error("rollback do ensaio");
  const [begin, ...body] = readFileSync(migration, "utf8").split(";").map((statement) => statement.trim()).filter(Boolean);
  assert.equal(begin, "BEGIN");
  assert.equal(body.pop(), "COMMIT");
  const indexNames = [
    "process_charges_tenant_settled_process_idx",
    "process_charges_tenant_kind_ref_process_idx",
    "impound_manual_settlements_tenant_paid_process_idx",
    "impound_settlement_reversals_tenant_occurred_settlement_idx",
  ];
  assert.equal(body.length, indexNames.length);
  const prefixes = [...indexNames.map((_, index) => index + 1), indexNames.length];
  try {
    for (const [attempt, prefix] of prefixes.entries()) {
      await assert.rejects(db.$transaction(async (tx) => {
        const previous = await tx.$queryRaw<Array<{ present: boolean }>>`SELECT to_regclass('pg_temp.process_charges') IS NOT NULL AS present`;
        assert.equal(previous[0]?.present, false, `início da tentativa ${attempt}`);
        await tx.$executeRaw`CREATE TEMP TABLE process_charges (
          tenant_id uuid, process_id uuid, settled_at timestamptz, kind text, ref_date date
        )`;
        await tx.$executeRaw`CREATE TEMP TABLE impound_manual_settlements (tenant_id uuid, paid_at timestamptz, process_id uuid)`;
        await tx.$executeRaw`CREATE TEMP TABLE impound_settlement_reversals (tenant_id uuid, occurred_at timestamptz, settlement_id uuid)`;
        for (const statement of body.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
        const indexes = await tx.$queryRaw<Array<{ indexname: string }>>`
          SELECT indexname FROM pg_indexes WHERE schemaname = (
            SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema()
          ) ORDER BY indexname
        `;
        assert.deepEqual(indexes.map((row) => row.indexname), indexNames.slice(0, prefix).sort());
        throw rollback;
      }), (error: unknown) => error === rollback);
    }
  } finally {
    await db.$disconnect();
  }
});
