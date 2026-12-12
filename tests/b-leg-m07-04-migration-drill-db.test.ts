import assert from "node:assert/strict";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("T-10 índice fiscal único cobre exatamente as situações vivas", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória para o drill PostgreSQL");
  const admin = new PrismaClient({ adapter: createPgAdapter(process.env.DATABASE_URL) });
  const role = await createEphemeralRole(admin, process.env.DATABASE_URL);
  try {
    const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }], "prova usa papel de aplicação sem bypass");
    const indexes = await role.client.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'fiscal_documents' ORDER BY indexname",
    );
    const actual = indexes.find((row) => row.indexname === "fiscal_documents_live_charge_type_key");
    assert.equal(
      actual?.indexdef.replace(/\s+/g, " ").trim(),
      "CREATE UNIQUE INDEX fiscal_documents_live_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type) WHERE (status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'CANCELLING'::text]))",
    );
    assert.equal(indexes.some((row) => row.indexname === "fiscal_documents_tenant_charge_type_key"), false);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
