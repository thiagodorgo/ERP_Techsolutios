import assert from "node:assert/strict";
import test from "node:test";

import { createCensusPrismaClient } from "./helpers/census-db.js";

test("T-8-db · fila tem uma tentativa por operação e limite exato de soma", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatória no backend-postgres");
  const db = createCensusPrismaClient(databaseUrl);
  try {
    const keys = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
        'vehicle_direct_charge_attempts_create_version_key', 'vehicle_direct_charge_outbox_pkey'
      )
      ORDER BY indexname
    `;
    assert.deepEqual(keys, [
      {
        indexname: "vehicle_direct_charge_attempts_create_version_key",
        indexdef: "CREATE UNIQUE INDEX vehicle_direct_charge_attempts_create_version_key ON public.vehicle_direct_charge_attempts USING btree (tenant_id, intent_id, version, operation)",
      },
      {
        indexname: "vehicle_direct_charge_outbox_pkey",
        indexdef: "CREATE UNIQUE INDEX vehicle_direct_charge_outbox_pkey ON public.vehicle_direct_charge_outbox USING btree (tenant_id, attempt_id)",
      },
    ]);
    const sums = await db.$queryRaw<{ name: string; expr: string }[]>`
      SELECT c.conname AS name, regexp_replace(pg_get_expr(c.conbin, c.conrelid), '[()[:space:]]', '', 'g') AS expr
      FROM pg_constraint c
      WHERE c.conrelid = 'public.vehicle_direct_charge_attempts'::regclass
        AND c.conname = 'vehicle_direct_charge_attempts_amount_cents_check'
    `;
    assert.deepEqual(sums, [{
      name: "vehicle_direct_charge_attempts_amount_cents_check",
      expr: "amount_cents=service_cents+margin_cents+fee_cents",
    }]);
  } finally {
    await db.$disconnect();
  }
});
