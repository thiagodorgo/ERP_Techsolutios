import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";

test("migracao de saidas cria tabela e protege comprovante unico", () => {
  const sql = readFileSync(new URL("../prisma/migrations/20261227180000_b_caixa_saidas/migration.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE "cash_out_requests"/);
  assert.match(sql, /CREATE UNIQUE INDEX "cash_out_requests_receipt_key"/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
});
