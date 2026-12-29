import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("T-F4B-13-db vínculo fiscal migrado é validado por organização e tipo", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());

  const [fk] = await db.$queryRaw<Array<{ validated: boolean; definition: string }>>`
    SELECT convalidated AS validated, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'fiscal_documents'::regclass AND conname = 'fiscal_documents_provider_connection_fkey'
  `;
  assert.ok(fk);
  assert.equal(fk.validated, true);
  assert.equal(
    fk.definition.replace(/\s+/g, " ").trim(),
    "FOREIGN KEY (tenant_id, provider_connection_id, provider_connection_kind) REFERENCES provider_connections(tenant_id, id, kind) ON DELETE RESTRICT",
  );

  const [shape] = await db.$queryRaw<Array<{ validated: boolean; kind: string }>>`
    SELECT convalidated AS validated, contype::text AS kind
    FROM pg_constraint
    WHERE conrelid = 'fiscal_documents'::regclass AND conname = 'fiscal_documents_provider_stamp_check'
  `;
  assert.deepEqual(shape, { validated: true, kind: "c" });
});
