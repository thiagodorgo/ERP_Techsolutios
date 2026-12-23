import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

// Drill por prefixo da 20261203120000_add_release_recipient_party (B-LEG-M08-03). O job backend-postgres
// executa migrate deploy antes desta prova; sem DATABASE_URL a bateria de memória declara skip.
const connectionString = process.env.DATABASE_URL;
if (!connectionString) { test("B-LEG-M08-03 drill exige DATABASE_URL", { skip: "Executado no job backend-postgres." }, () => {}); } else {
  test("20261203120000_add_release_recipient_party aplicou colunas aditivas com FK composta e CHECK", async () => {
    const db = createPrismaClient(connectionString);
    try {
      const columns = await db.$queryRawUnsafe(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='impound_releases' AND column_name IN ('recipient_party_id','invoice_recipient_role') ORDER BY 1`) as Array<{ column_name: string }>;
      assert.deepEqual(columns.map((c) => c.column_name), ["invoice_recipient_role", "recipient_party_id"]);
      const fk = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname='impound_releases_tenant_id_recipient_party_id_fkey' AND contype='f'`) as Array<{ n: number }>;
      assert.equal(fk[0]?.n, 1);
      const chk = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname='impound_releases_invoice_recipient_role_chk' AND contype='c'`) as Array<{ n: number }>;
      assert.equal(chk[0]?.n, 1);
      const migration = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name='20261203120000_add_release_recipient_party' AND finished_at IS NOT NULL`) as Array<{ n: number }>;
      assert.equal(migration[0]?.n, 1);
    } finally { await db.$disconnect(); }
  });
}
