import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const MIGRATION = "20270118190000_provider_change_requests_confirmer_designation";

test("migração do confirmador: transação explícita, só acrescenta e mantém o isolamento forçado", () => {
  const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
  const lines = sql.split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(lines[0]?.trim(), "BEGIN;");
  assert.equal(lines.at(-1)?.trim(), "COMMIT;");
  assert.doesNotMatch(sql, /\b(DROP|DELETE\s+FROM|UPDATE\s+"|TRUNCATE)\b/i);
});

test("migração do confirmador aplicada: coluna opcional, vínculo da mesma organização e RLS forçado", { skip: !process.env.DATABASE_URL }, async (t) => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(process.env.DATABASE_URL!);
  t.after(() => db.$disconnect());

  assert.deepEqual(await db.$queryRaw<unknown[]>`
    SELECT data_type, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'provider_change_requests' AND column_name = 'confirmer_designation_id'
  `, [{ data_type: "uuid", is_nullable: "YES" }]);

  const constraints = await db.$queryRaw<Array<{ name: string; validated: boolean; definition: string }>>`
    SELECT conname::text AS name, convalidated AS validated, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'provider_change_requests'::regclass
      AND conname IN ('provider_change_requests_confirmer_designation_fkey', 'provider_change_requests_designation_ck')
    ORDER BY conname
  `;
  assert.deepEqual(constraints.map(({ name, validated }) => [name, validated]), [
    ["provider_change_requests_confirmer_designation_fkey", true],
    ["provider_change_requests_designation_ck", true],
  ]);
  assert.match(constraints[0]!.definition,
    /^FOREIGN KEY \(tenant_id, confirmer_designation_id\) REFERENCES provider_change_confirmers\(tenant_id, id\) ON DELETE RESTRICT/);

  assert.deepEqual(await db.$queryRaw<unknown[]>`
    SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'provider_change_requests'::regclass
  `, [{ relrowsecurity: true, relforcerowsecurity: true }]);
});
