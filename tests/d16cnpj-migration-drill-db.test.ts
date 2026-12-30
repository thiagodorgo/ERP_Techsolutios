// B-LEG-M12-11R · d16cnpj — drill das migrações F1 (branch_receita_lookups/monthly_usage) e F2
// (colunas de situação em branches). T-R12 e T-R23. A parte estática sempre roda (lê o arquivo da
// migração); a parte de banco roda no job backend-postgres (DATABASE_URL).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const F1 = "prisma/migrations/20270110150001_add_branch_receita_lookup/migration.sql";
const F2 = "prisma/migrations/20270110150002_add_branch_receita_status/migration.sql";

function migrationSql(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), "utf8");
}

const FORBIDDEN_DDL = /\b(DROP|TRUNCATE|(?<!\bON\s)(?:UPDATE|DELETE))\b/i;

test("T-R12 estático: migração F1 é aditiva, BEGIN/COMMIT, RLS FORCE e índice por nome", () => {
  const sql = migrationSql(F1);
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
  assert.doesNotMatch(sql, FORBIDDEN_DDL);
  assert.match(sql, /ALTER TABLE branch_receita_lookups\s+FORCE ROW LEVEL SECURITY/i);
  assert.match(sql, /CREATE POLICY branch_receita_tenant ON branch_receita_lookups/i);
  assert.match(sql, /CREATE INDEX branch_receita_cache ON branch_receita_lookups\(tenant_id,cnpj,created_at DESC\)/i);
  assert.match(sql, /CREATE TABLE branch_receita_monthly_usage/i);
});

test("T-R23 estático: migração F2 é aditiva e anulável em branches", () => {
  const sql = migrationSql(F2);
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
  assert.doesNotMatch(sql, FORBIDDEN_DDL);
  for (const column of ["receita_status text", "receita_status_date date", "receita_checked_at timestamptz(6)", "receita_lookup_id uuid"]) {
    assert.ok(sql.includes(`ADD COLUMN ${column}`), column);
  }
  assert.match(sql, /ADD CONSTRAINT branches_receita_lookup_fk FOREIGN KEY \(tenant_id,receita_lookup_id\)/i);
});

test("T-R12/T-R23 banco: tabelas, RLS FORCE, política, FK tenant-first, índice e colunas", { skip: !process.env.DATABASE_URL }, async () => {
  const { prisma } = await import("../src/database/prisma.js");

  const [lookup] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; relname: string }>>`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
     WHERE c.oid = 'public.branch_receita_lookups'::regclass
  `;
  assert.ok(lookup, "branch_receita_lookups deve existir");
  assert.deepEqual({ relrowsecurity: lookup.relrowsecurity, relforcerowsecurity: lookup.relforcerowsecurity }, { relrowsecurity: true, relforcerowsecurity: true });

  const [monthly] = await prisma.$queryRaw<Array<{ relname: string }>>`
    SELECT c.relname FROM pg_class c WHERE c.oid = 'public.branch_receita_monthly_usage'::regclass
  `;
  assert.ok(monthly, "branch_receita_monthly_usage deve existir");

  const policies = await prisma.$queryRaw<Array<{ policyname: string; cmd: string }>>`
    SELECT policyname, cmd FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'branch_receita_lookups'
  `;
  const tenantPolicy = policies.find((p) => p.policyname === "branch_receita_tenant");
  assert.ok(tenantPolicy, "política branch_receita_tenant deve existir");
  assert.ok(tenantPolicy!.cmd.includes("ALL") || tenantPolicy!.cmd === "*", "política cobre ALL");

  const [fk] = await prisma.$queryRaw<Array<{ confdeltype: string }>>`
    SELECT confdeltype::text FROM pg_constraint
     WHERE conname = 'branch_receita_lookups_tenant_id_fkey'
  `;
  assert.equal(fk?.confdeltype, "r", "FK tenant-first RESTRICT");

  const [idx] = await prisma.$queryRaw<Array<{ indexdef: string }>>`
    SELECT indexdef FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'branch_receita_lookups' AND indexname = 'branch_receita_cache'
  `;
  assert.ok(idx, "índice branch_receita_cache por nome");
  assert.equal(idx!.indexdef.replace(/\s+/g, " "),
    "CREATE INDEX branch_receita_cache ON public.branch_receita_lookups USING btree (tenant_id, cnpj, created_at DESC)");

  const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string; data_type: string }>>`
    SELECT column_name, is_nullable, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'branches'
       AND column_name IN ('receita_status','receita_status_date','receita_checked_at','receita_lookup_id')
  `;
  const byName = new Map(columns.map((c) => [c.column_name, c]));
  assert.equal(byName.get("receita_status")?.is_nullable, "YES");
  assert.equal(byName.get("receita_status_date")?.is_nullable, "YES");
  assert.equal(byName.get("receita_checked_at")?.is_nullable, "YES");
  assert.equal(byName.get("receita_lookup_id")?.is_nullable, "YES");

  const [branchFk] = await prisma.$queryRaw<Array<{ conname: string }>>`
    SELECT conname FROM pg_constraint WHERE conname = 'branches_receita_lookup_fk'
  `;
  assert.ok(branchFk, "FK composta branches_receita_lookup_fk deve existir");
});
test("T-R12/T-R23: cada prefixo das migrações volta inteiro quando uma sentença falha", {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const { randomUUID } = await import("node:crypto");
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    const schema = `receita_drill_${randomUUID().replaceAll("-", "")}`;
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await client.query("CREATE TABLE users (tenant_id uuid NOT NULL, id uuid NOT NULL, PRIMARY KEY (tenant_id, id))");
    await client.query("CREATE TABLE branches (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)");
    const sentinel = { id: randomUUID(), tenant_id: randomUUID() };
    await client.query("INSERT INTO branches (id, tenant_id) VALUES ($1, $2)", [sentinel.id, sentinel.tenant_id]);

    const statements = (file: string) => migrationSql(file).split(";").map((part) => part.trim())
      .filter((part) => part && part !== "BEGIN" && part !== "COMMIT");
    const checkRollback = async (prefix: string[]) => {
      await client.query("SAVEPOINT antes_da_migracao");
      for (const statement of prefix) await client.query(statement);
      await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
      await client.query("ROLLBACK TO SAVEPOINT antes_da_migracao");
      await client.query("RELEASE SAVEPOINT antes_da_migracao");
      assert.deepEqual((await client.query("SELECT * FROM branches")).rows, [sentinel]);
    };

    const lookup = statements(F1);
    for (let count = 1; count <= lookup.length; count += 1) {
      await checkRollback(lookup.slice(0, count));
      assert.deepEqual((await client.query(`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name LIKE 'branch_receita_%'
      `)).rows, [], `F1 prefixo ${count}`);
    }

    for (const statement of lookup) await client.query(statement);
    const status = statements(F2);
    for (let count = 1; count <= status.length; count += 1) {
      await checkRollback(status.slice(0, count));
      assert.deepEqual((await client.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'branches' AND column_name LIKE 'receita_%'
      `)).rows, [], `F2 prefixo ${count}`);
    }
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  }
});
