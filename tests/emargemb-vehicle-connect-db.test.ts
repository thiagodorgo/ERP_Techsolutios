import assert from "node:assert/strict";
import test from "node:test";

import { createCensusPrismaClient } from "./helpers/census-db.js";

test("T-6-db · definições do vínculo, conta única e histórico por ambiente", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL obrigatória no backend-postgres");
  const db = createCensusPrismaClient(databaseUrl);
  try {
    const indexes = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND indexname IN (
        'vehicle_connect_accounts_owner_key', 'vehicle_connect_binding_versions_pkey'
      )
      ORDER BY indexname
    `;
    assert.deepEqual(indexes, [
      {
        indexname: "vehicle_connect_accounts_owner_key",
        indexdef: "CREATE UNIQUE INDEX vehicle_connect_accounts_owner_key ON public.vehicle_connect_accounts USING btree (environment, account_id)",
      },
      {
        indexname: "vehicle_connect_binding_versions_pkey",
        indexdef: "CREATE UNIQUE INDEX vehicle_connect_binding_versions_pkey ON public.vehicle_connect_binding_versions USING btree (tenant_id, environment, version)",
      },
    ]);
    const keys = await db.$queryRaw<{ conname: string; definition: string }[]>`
      SELECT conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'public.vehicle_connect_binding_versions'::regclass
        AND conname = 'vehicle_connect_binding_versions_account_fkey'
    `;
    assert.deepEqual(keys, [{
      conname: "vehicle_connect_binding_versions_account_fkey",
      definition: "FOREIGN KEY (tenant_id, environment, account_id) REFERENCES vehicle_connect_accounts(tenant_id, environment, account_id) ON DELETE RESTRICT",
    }]);
    const defaults = await db.$queryRaw<{ column_default: string }[]>`
      SELECT column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'vehicle_connect_binding_versions' AND column_name = 'enabled'
    `;
    assert.deepEqual(defaults, [{ column_default: "false" }]);
  } finally {
    await db.$disconnect();
  }
});
