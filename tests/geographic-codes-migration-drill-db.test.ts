import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261202000000_add_geographic_codes";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);

test("B-LEG-M12-01 G1: migração é transacional, cria a tabela e concede catálogo geográfico e tela aos papéis", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.equal(sql.includes('CREATE TABLE "geographic_codes"'), true);
  assert.equal(sql.includes("'geographic:read'"), true);
  assert.equal(sql.includes("'geographic:manage'"), true);
  assert.equal(sql.includes("'screen:registry.cities'"), true);
  assert.match(sql, /p\.key = 'screen:registry\.cities'/);
  assert.match(sql, /'legacy_unit_authority_manager'/);
  assert.match(sql, /r\.key = 'tenant_admin'/);
  // Catálogo global NUNCA é "atendido": CHECK is_attended exige tenant_id.
  assert.equal(sql.includes('"is_attended" = false OR "tenant_id" IS NOT NULL'), true);
  // RLS: globais legíveis por todos; escrita só do próprio tenant.
  assert.equal(sql.includes("tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid"), true);
  assert.match(sql, /"kind" = 'MUNICIPIO' AND "code" ~ '\^\[0-9\]\{7\}\$'/);
  assert.match(sql, /"kind" = 'UF' AND "code" ~ '\^\[0-9\]\{2\}\$'/);
  assert.match(sql, /WITH CHECK \(tenant_id IS NULL OR tenant_id = NULLIF\(current_setting\('app\.current_tenant_id', true\), ''\)::uuid\)/);
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M12-01 G2: catálogo PostgreSQL aplicado tem a tabela e os grants", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  // Banco só migrado não tem os papéis de sistema: o próprio teste os provisiona, sem depender de vizinho na mesma fatia.
  execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: process.env, stdio: "pipe" });
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const roles = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = 'geographic:read' AND r.tenant_id IS NULL ORDER BY 1`,
    );
    assert.ok(roles.some((row) => row.role === "tenant_admin"));
    assert.ok(roles.some((row) => row.role === "manager"));
    assert.ok(roles.some((row) => row.role === "support"));
    const manage = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = 'geographic:manage' AND r.tenant_id IS NULL ORDER BY 1`,
    );
    // O provisionamento dá o catálogo integral a super_admin (provision-rbac.ts exclui só platform_admin);
    // a migração concede geographic:manage a tenant_admin. Logo o banco aplicado tem exatamente estes dois.
    assert.deepEqual(manage.map((row) => row.role), ["super_admin", "tenant_admin"]);
  } finally {
    await db.$disconnect();
  }
});

test("T-DB-05 índices e políticas geográficas têm nome e definição integral", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const indexes = await db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      `SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname=current_schema() AND tablename='geographic_codes' ORDER BY indexname`,
    );
    assert.deepEqual(indexes, [
      { name: "geographic_codes_global_catalog_key", definition: 'CREATE UNIQUE INDEX geographic_codes_global_catalog_key ON public.geographic_codes USING btree (kind, code, version) WHERE (tenant_id IS NULL)' },
      { name: "geographic_codes_kind_uf_name_idx", definition: 'CREATE INDEX geographic_codes_kind_uf_name_idx ON public.geographic_codes USING btree (kind, uf, name)' },
      { name: "geographic_codes_pkey", definition: 'CREATE UNIQUE INDEX geographic_codes_pkey ON public.geographic_codes USING btree (id)' },
      { name: "geographic_codes_tenant_id_kind_idx", definition: 'CREATE INDEX geographic_codes_tenant_id_kind_idx ON public.geographic_codes USING btree (tenant_id, kind)' },
      { name: "geographic_codes_tenant_kind_code_version_key", definition: 'CREATE UNIQUE INDEX geographic_codes_tenant_kind_code_version_key ON public.geographic_codes USING btree (tenant_id, kind, code, version)' },
    ]);
    const policies = await db.$queryRawUnsafe<Array<{ name: string; command: string; roles: string[]; using: string | null; check: string | null }>>(
      `SELECT policyname AS name, cmd AS command, roles::text[] AS roles, qual AS using, with_check AS check FROM pg_policies WHERE schemaname=current_schema() AND tablename='geographic_codes' ORDER BY policyname`,
    );
    assert.deepEqual(policies, [
      { name: "geographic_codes_read", command: "SELECT", roles: ["public"], using: "((tenant_id IS NULL) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))", check: null },
      { name: "geographic_codes_tenant_insert", command: "INSERT", roles: ["public"], using: null, check: "(((tenant_id IS NULL) AND (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text) IS NULL)) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))" },
      { name: "geographic_codes_tenant_update", command: "UPDATE", roles: ["public"], using: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)", check: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)" },
    ]);
  } finally {
    await db.$disconnect();
  }
});
