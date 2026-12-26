import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const migration = "prisma/migrations/20261227153000_b_leg_m13_04_billing_report_indexes/migration.sql";

test("T-04a-13: aplica e reaplica a migração de faturamento após rollback", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const rollback = new Error("rollback do ensaio");
  const [begin, ...body] = readFileSync(migration, "utf8").split(";").map((statement) => statement.trim()).filter(Boolean);
  assert.equal(begin, "BEGIN");
  assert.equal(body.pop(), "COMMIT");
  try {
    for (const attempt of [1, 2]) {
      await assert.rejects(db.$transaction(async (tx) => {
        const previous = await tx.$queryRaw<Array<{ present: boolean }>>`SELECT to_regclass('pg_temp.process_charges') IS NOT NULL AS present`;
        assert.equal(previous[0]?.present, false, `início da tentativa ${attempt}`);
        await tx.$executeRaw`CREATE TEMP TABLE process_charges (
          tenant_id uuid, process_id uuid, settled_at timestamptz, kind text, ref_date date
        )`;
        await tx.$executeRaw`CREATE TEMP TABLE impound_manual_settlements (tenant_id uuid, paid_at timestamptz, process_id uuid)`;
        await tx.$executeRaw`CREATE TEMP TABLE impound_settlement_reversals (tenant_id uuid, occurred_at timestamptz, settlement_id uuid)`;
        for (const statement of body) await tx.$executeRawUnsafe(statement);
        const indexes = await tx.$queryRaw<Array<{ indexname: string }>>`
          SELECT indexname FROM pg_indexes WHERE schemaname = (
            SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema()
          ) ORDER BY indexname
        `;
        assert.deepEqual(indexes.map((row) => row.indexname), [
          "impound_manual_settlements_tenant_paid_process_idx",
          "impound_settlement_reversals_tenant_occurred_settlement_idx",
          "process_charges_tenant_kind_ref_process_idx",
          "process_charges_tenant_settled_process_idx",
        ]);
        throw rollback;
      }), (error: unknown) => error === rollback);
    }
  } finally {
    await db.$disconnect();
  }
});
