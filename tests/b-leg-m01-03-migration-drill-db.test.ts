import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

const MIGRATION = "20261201000000_impound_entry_identity";
const OWNER_LATE_GRANT_MIGRATION = "20261201120000_impound_entry_owner_late_grant";
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test(`${MIGRATION}: drill exige DATABASE_URL`, { skip: "Defina DATABASE_URL para executar o drill." });
} else {
  test(`${MIGRATION} + ${OWNER_LATE_GRANT_MIGRATION}: colunas, RLS, permissões e FKs existem`, async () => {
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
        ,(SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema='public' AND table_name='impound_processes'
            AND column_name IN ('driver_name','owner_name','owner_postal_code','owner_street','owner_number','owner_complement','owner_neighborhood','owner_city','owner_state','owner_ibge')) AS owner_columns
        ,(SELECT count(*)::int FROM pg_class WHERE relname='impound_late_entry_grants' AND relrowsecurity AND relforcerowsecurity) AS grant_rls
        ,(SELECT count(*)::int FROM pg_constraint
          WHERE conrelid='impound_late_entry_grants'::regclass AND contype='f') AS grant_fks
        ,(SELECT count(*)::int FROM permissions
          WHERE key IN ('impound:correct_entry_date','late_entry:grant')) AS permission_count
    `)) as Array<{ columns: number; indexes: number; fk: number; fk_definition: string; owner_columns: number; grant_rls: number; grant_fks: number; permission_count: number }>;
    assert.equal(rows[0]?.columns, 2);
    assert.equal(rows[0]?.indexes, 2);
    assert.equal(rows[0]?.fk, 1);
    assert.match(
      String(rows[0]?.fk_definition),
      /FOREIGN KEY \(tenant_id, vehicle_type_id\) REFERENCES vehicle_types\(tenant_id, id\)/,
    );
    assert.equal(rows[0]?.owner_columns, 10);
    assert.equal(rows[0]?.grant_rls, 1);
    assert.equal(rows[0]?.grant_fks, 3, "tenant, solicitante e aprovador têm FKs duras");
    assert.equal(rows[0]?.permission_count, 2);
  });
}
