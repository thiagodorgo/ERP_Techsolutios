import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("B-LEG-M08-10 drill exige DATABASE_URL", { skip: "Executado no job backend-postgres." }, () => {});
} else {
  test("20261203123000_add_external_owner_lookup aplicou três tabelas tenant-first com RLS forçado", async () => {
    const db = createPrismaClient(connectionString);
    try {
      const tables = ["external_lookup_calls", "external_lookup_daily_usages", "external_lookup_limits"];
      const rows = await db.$queryRawUnsafe(`SELECT c.relname AS name,c.relforcerowsecurity AS forced,(SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY 1`, tables) as Array<{ name: string; forced: boolean; policies: number }>;
      assert.deepEqual(rows.map((row) => row.name), [...tables].sort());
      assert.ok(rows.every((row) => row.forced && row.policies === 1));
      const migration = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name='20261203123000_add_external_owner_lookup' AND finished_at IS NOT NULL`) as Array<{ n: number }>;
      assert.equal(migration[0]?.n, 1);
      const trigger = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='external_lookup_calls_block_mutation' AND NOT tgisinternal`) as Array<{ n: number }>;
      assert.equal(trigger[0]?.n, 1);
    } finally {
      await db.$disconnect();
    }
  });
}
