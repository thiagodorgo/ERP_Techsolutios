import assert from "node:assert/strict";
import test from "node:test";

const MIGRATION = "20261203120000_add_branch_cnpj_email_logo";
const EXPECTED_COLUMNS = ["cnpj", "company_email", "logo_attachment_id"] as const;

test("B-LEG-M12-11b migration drill: colunas cnpj/company_email/logo_attachment_id existem em branches e a tabela mantém FORCE RLS", { skip: !process.env.DATABASE_URL }, async () => {
  const { prisma } = await import("../src/database/prisma.js");
  const columns = await prisma.$queryRaw<Array<{ column_name: string; data_type: string }>>`
    SELECT column_name, data_type
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'branches'
  `;
  const byName = new Map(columns.map((row) => [row.column_name, row.data_type]));
  for (const column of EXPECTED_COLUMNS) {
    assert.equal(byName.has(column), true, `${MIGRATION}: coluna ${column} ausente em branches`);
  }
  assert.equal(byName.get("logo_attachment_id"), "uuid", `${MIGRATION}: logo_attachment_id deve ser uuid`);

  const [table] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
    SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class
     WHERE oid = 'public.branches'::regclass
  `;
  assert.deepEqual(table, { relrowsecurity: true, relforcerowsecurity: true });
});
