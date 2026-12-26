import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";

test("migracao de saidas cria tabela e protege comprovante unico", () => {
  const sql = readFileSync(new URL("../prisma/migrations/20261229113100_b_caixa_saidas/migration.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE "cash_out_requests"/);
  assert.match(sql, /CREATE UNIQUE INDEX "cash_out_requests_receipt_key"/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
});

test("modelo Prisma declara pedido de saida e vinculo do lancamento", () => {
  const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.match(schema, /model CashOutRequest\s*\{/);
  assert.match(schema, /cash_out_request_id\s+String\?/);
});
