import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;
const migration = new URL("../prisma/migrations/20261220140000_m09_04b_removal_call_received/migration.sql", import.meta.url);

if (!connectionString) {
  test("04b-1 drill exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-16/T-49 migração RECEIVED mantém objetos pelo nome e texto inteiro", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const [catalog] = await prisma.$queryRaw<Array<{ status_check: string; yard_fk: string; yard_index: string; received_fk: string }>>`
      SELECT
        pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname='authority_removal_requests_status_chk')) AS status_check,
        pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname='authority_removal_requests_tenant_id_yard_id_fkey')) AS yard_fk,
        pg_get_indexdef((SELECT indexrelid FROM pg_index WHERE indexrelid='authority_removal_requests_tenant_id_yard_id_idx'::regclass)) AS yard_index,
        pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname='authority_removal_requests_tenant_id_received_by_fkey')) AS received_fk
    `;
    const normalize = (value: string) => value.replaceAll('"', '').replace(/\s+/g, " ").trim();
    assert.equal(normalize(catalog.status_check), "CHECK ((status = ANY (ARRAY['OPEN'::text, 'RECEIVED'::text, 'DISPATCHED'::text, 'CANCELLED'::text])))");
    assert.equal(normalize(catalog.yard_fk), "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT");
    assert.equal(normalize(catalog.received_fk), "FOREIGN KEY (tenant_id, received_by) REFERENCES users(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT");
    assert.equal(normalize(catalog.yard_index), "CREATE INDEX authority_removal_requests_tenant_id_yard_id_idx ON public.authority_removal_requests USING btree (tenant_id, yard_id)");

    const sql = await readFile(migration, "utf8");
    assert.match(sql, /^BEGIN;/m);
    assert.match(sql, /COMMIT;\s*$/);
    assert.doesNotMatch(sql, /INSERT INTO (permissions|role_permissions)/i);
    assert.match(sql, /CHECK \("status" IN \('OPEN', 'RECEIVED', 'DISPATCHED', 'CANCELLED'\)\)/);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS "authority_removal_requests_tenant_id_status_requested_at_idx"/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS "yard_id" UUID/);
    assert.match(sql, /ADD CONSTRAINT "authority_removal_requests_tenant_id_yard_id_fkey" FOREIGN KEY \("tenant_id", "yard_id"\) REFERENCES "yards"\("tenant_id", "id"\) ON DELETE RESTRICT ON UPDATE CASCADE;/);
  });
}
