import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
test("F1 migração declara tabelas, isolamento e unicidade por ambiente", () => {
  const sql = readFileSync("prisma/migrations/20261212000000_provider_connections/migration.sql", "utf8");
  for (const text of ['CREATE TABLE "provider_connections"', 'CREATE TABLE "provider_connection_credentials"', 'ALTER TABLE "provider_connections" FORCE ROW LEVEL SECURITY', 'ALTER TABLE "provider_connection_credentials" FORCE ROW LEVEL SECURITY', 'ON "provider_connections"("tenant_id", "kind", "environment") WHERE "is_default"', 'FOREIGN KEY ("tenant_id", "connection_id")']) assert.ok(sql.includes(text), text);
});
test("F1 schema expõe as duas tabelas do cadastro", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  for (const table of ["provider_connections", "provider_connection_credentials"]) {
    assert.ok(schema.includes(`@@map("${table}")`), table);
  }
});
