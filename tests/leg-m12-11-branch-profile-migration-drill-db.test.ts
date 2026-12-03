import assert from "node:assert/strict";
import test from "node:test";

const MIGRATION = "20261130000000_add_branch_company_profile";
const EXPECTED_COLUMNS = [
  "trade_name",
  "state_registration",
  "phone",
  "postal_code",
  "street",
  "number",
  "complement",
  "district",
  "city",
  "city_ibge",
  "state",
  "contact_name",
  "contact_email",
  "contact_phone",
  "accountant_name",
  "accountant_email",
  "accountant_phone",
] as const;

test("B-LEG-M12-11 migration drill: colunas cadastrais existem em branches e a tabela mantém FORCE RLS", { skip: !process.env.DATABASE_URL }, async () => {
  const { prisma } = await import("../src/database/prisma.js");
  const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'branches'
  `;
  const names = new Set(columns.map((row) => row.column_name));
  for (const column of EXPECTED_COLUMNS) assert.equal(names.has(column), true, `${MIGRATION}: coluna ${column}`);

  const [table] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
    SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class
     WHERE oid = 'public.branches'::regclass
  `;
  assert.deepEqual(table, { relrowsecurity: true, relforcerowsecurity: true });
});
