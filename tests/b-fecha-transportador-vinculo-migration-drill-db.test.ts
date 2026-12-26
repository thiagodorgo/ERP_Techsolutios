import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const MIGRATION = "20261227170000_add_provider_vehicle_transporter_party";

test("T-09 · migração aditiva e transacional", () => {
  const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
  const statements = sql.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("--"));
  assert.equal(statements[0], "BEGIN;");
  assert.equal(statements.at(-1), "COMMIT;");
  assert.doesNotMatch(statements.join("\n"), /\b(?:DROP|TRUNCATE|DELETE\s+FROM)\b/i);
});

// T-09: catálogo migrado; a prova de exclusão com registros reais ainda deve ser acrescentada.
test("T-09 · CA-08: índice e chave composta do transportador no catálogo", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária para este teste de banco");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const rows = await db.$queryRawUnsafe<Array<{ indexdef: string; definition: string; confdeltype: string; confupdtype: string }>>(
      `SELECT (SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'provider_vehicles_tenant_id_transporter_party_id_idx') AS indexdef,
              pg_get_constraintdef(c.oid) AS definition, c.confdeltype::text, c.confupdtype::text
         FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        WHERE c.conname = 'provider_vehicles_transporter_party_fkey' AND t.relname = 'provider_vehicles'`,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.indexdef, "CREATE INDEX provider_vehicles_tenant_id_transporter_party_id_idx ON public.provider_vehicles USING btree (tenant_id, transporter_party_id)");
    assert.equal(rows[0]?.definition, "FOREIGN KEY (tenant_id, transporter_party_id) REFERENCES parties(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT");
    assert.equal(rows[0]?.confdeltype, "r");
    assert.equal(rows[0]?.confupdtype, "c");
  } finally {
    await db.$disconnect();
  }
});
