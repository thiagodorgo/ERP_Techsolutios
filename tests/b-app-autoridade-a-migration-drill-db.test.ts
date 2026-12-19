import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-APP-AUTORIDADE-a (C-11) — drill estrutural da migração da sessão móvel revogável da Autoridade.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261219000000_app_authority_mobile_sessions";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
const code = executable.join("\n");

test("B-APP-AUTORIDADE-a: migração aditiva, transacional, tenant-first e com RLS ENABLE+FORCE+POLICY", () => {
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.match(code, /CREATE TABLE "authority_mobile_sessions"/);
  assert.match(code, /CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_jti_key" ON "authority_mobile_sessions"\("tenant_id", "jti"\)/);
  assert.match(code, /CREATE UNIQUE INDEX "authority_mobile_sessions_tenant_id_id_key" ON "authority_mobile_sessions"\("tenant_id", "id"\)/);
  assert.match(code, /FOREIGN KEY \("tenant_id"\) REFERENCES "tenants"\("id"\) ON DELETE RESTRICT/);
  assert.match(code, /ALTER TABLE "authority_mobile_sessions" ENABLE ROW LEVEL SECURITY;/);
  assert.match(code, /ALTER TABLE "authority_mobile_sessions" FORCE ROW LEVEL SECURITY;/);
  assert.match(code, /CREATE POLICY "authority_mobile_sessions_tenant_isolation"[\s\S]*USING \(tenant_id = NULLIF\(current_setting\('app.current_tenant_id', true\), ''\)::uuid\)[\s\S]*WITH CHECK/);
  assert.doesNotMatch(code, /\bDROP\b/i);
  assert.doesNotMatch(code, /\bALTER TABLE "(?!authority_mobile_sessions")/);
});
