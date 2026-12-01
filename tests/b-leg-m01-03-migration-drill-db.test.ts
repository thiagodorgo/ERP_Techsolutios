import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

const MIGRATION = "20261201000000_impound_entry_identity";
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test(`${MIGRATION}: drill exige DATABASE_URL`, { skip: "Defina DATABASE_URL para executar o drill." });
} else {
  test(`${MIGRATION}: colunas, índices tenant-first e FK composta existem`, async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const db = prisma as PrismaClient;
    const rows = (await db.$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema='public' AND table_name='impound_processes'
            AND column_name IN ('vehicle_type_id','removal_document_number')) AS columns,
        (SELECT count(*)::int FROM pg_indexes
          WHERE tablename='impound_processes'
            AND indexname IN ('impound_processes_tenant_id_vehicle_type_id_idx',
                              'impound_processes_tenant_id_removal_document_number_idx')) AS indexes,
        (SELECT count(*)::int FROM pg_constraint
          WHERE conname='impound_processes_tenant_id_vehicle_type_id_fkey' AND contype='f') AS fk,
        (SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conname='impound_processes_tenant_id_vehicle_type_id_fkey' AND contype='f') AS fk_definition
    `)) as Array<{ columns: number; indexes: number; fk: number; fk_definition: string }>;
    assert.equal(rows[0]?.columns, 2);
    assert.equal(rows[0]?.indexes, 2);
    assert.equal(rows[0]?.fk, 1);
    assert.match(
      String(rows[0]?.fk_definition),
      /FOREIGN KEY \(tenant_id, vehicle_type_id\) REFERENCES vehicle_types\(tenant_id, id\)/,
    );
  });
}
