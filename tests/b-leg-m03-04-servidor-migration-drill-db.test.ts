import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL;
if (!url) {
  test("B-LEG-M03-04-SERVIDOR drill requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  test("migracao legacy_billed_period_checks aditiva com drill", async () => {
    const migration = fs.readFileSync(new URL("../prisma/migrations/20261221072000_legacy_billed_period_checks/migration.sql", import.meta.url), "utf8");
    assert.match(migration, /BEGIN;[\s\S]*ALTER TABLE "legacy_billed_period_checks" FORCE ROW LEVEL SECURITY;[\s\S]*COMMIT;/);
    const db = createPrismaClient(url);
    try {
      const rel = await db.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
        SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'legacy_billed_period_checks'::regclass
      `;
      assert.deepEqual(rel[0], { relrowsecurity: true, relforcerowsecurity: true });
      const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
        SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'legacy_billed_period_checks'
      `;
      const normalized = indexes.map((row) => `${row.indexname}: ${row.indexdef.replaceAll('"', '').replace(/\s+/g, ' ')}`).sort();
      assert.ok(normalized.some((line) => line.includes("legacy_billed_period_checks_process_seq_idx") && line.includes("tenant_id, impound_process_id, seq DESC")));
      const constraints = await db.$queryRaw<Array<{ name: string; definition: string }>>`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint WHERE conrelid = 'legacy_billed_period_checks'::regclass
      `;
      assert.ok(constraints.some((row) => row.name === "legacy_billed_period_checks_process_fkey" && row.definition.includes("FOREIGN KEY (tenant_id, impound_process_id)")));
    } finally {
      await db.$disconnect();
    }
  });
}
