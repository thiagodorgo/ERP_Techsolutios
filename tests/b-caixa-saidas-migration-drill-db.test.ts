import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { reapplyOwnRows } from "./helpers/migration-own-rows.js";

// B-CAIXA-SAIDAS — ensaio por prefixo das duas migrações do bloco, numa base descartável só deste arquivo:
//   20261229113100_b_caixa_saidas              → tabela cash_out_requests e o vínculo em financial_entries;
//   20261229113500_grant_cash_out_permissions  → as duas chaves e as concessões delas.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TABLE_MIGRATION = "20261229113100_b_caixa_saidas";
const GRANT_MIGRATION = "20261229113500_grant_cash_out_permissions";
const KEYS = ["charging:cash_out", "charging:cash_out_approve"] as const;

const sqlOf = (name: string) => readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const statementsOf = (name: string): string[] =>
  sqlOf(name)
    .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));

// Volta: o vínculo do lançamento sai antes da tabela (as duas se referenciam). A coluna leva índice, CHECK e FK dela.
const TABLE_DOWN = ["ALTER TABLE financial_entries DROP COLUMN cash_out_request_id", "DROP TABLE cash_out_requests"];
const GRANT_DOWN = [
  `DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key IN ('${KEYS.join("','")}'))`,
  `DELETE FROM permissions WHERE key IN ('${KEYS.join("','")}')`,
];

/** Papéis globais que o catálogo do código manda receber a chave: a migração tem de dar os mesmos. */
const catalogRoles = (key: string): string[] =>
  Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => (permissions as readonly string[]).includes(key)).map(([role]) => role).sort();

test("as duas migrações das saídas do caixa são transacionais e só acrescentam", () => {
  for (const name of [TABLE_MIGRATION, GRANT_MIGRATION]) {
    const executable = sqlOf(name).split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(executable[0]?.trim(), "BEGIN;", name);
    assert.equal(executable.at(-1)?.trim(), "COMMIT;", name);
    assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM|UPDATE\s+")/i.test(executable.join("\n")), false, name);
  }
  assert.equal(statementsOf(TABLE_MIGRATION).length, 13, "o ensaio passa por cada sentença do arquivo real");
  assert.equal(statementsOf(GRANT_MIGRATION).length, 2);
});

if (!connectionString) {
  test("ensaio das migrações das saídas do caixa exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no job com PostgreSQL." });
} else {
  type Db = ReturnType<typeof createPrismaClient>;
  const admin: Db = createPrismaClient(connectionString);
  const base = decodeURIComponent(new URL(connectionString).pathname.slice(1)) || "postgres";
  const database = `${base}_cxs_${randomUUID().slice(0, 8)}`.slice(0, 63);
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  let db: Db;

  before(async () => {
    assert.match(database, /^[a-z0-9_-]+$/i);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
  });
  after(async () => {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  });

  const run = (list: readonly string[]) =>
    db.$transaction(async (tx) => { for (const statement of list) await tx.$executeRawUnsafe(statement); }, { timeout: 60_000 });

  /** Tudo que a primeira migração cria: colunas, restrições, índices, política e as duas travas de linha. */
  const objects = async (): Promise<string[]> => {
    const rows = await db.$queryRawUnsafe<Array<{ x: string }>>(`
      SELECT 'coluna ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull AS x
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r'
         AND (c.relname = 'cash_out_requests' OR (c.relname = 'financial_entries' AND a.attname = 'cash_out_request_id'))
      UNION ALL
      SELECT 'restricao ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE contype <> 'n' AND conname LIKE '%cash_out%'
      UNION ALL
      SELECT 'indice ' || indexdef FROM pg_indexes WHERE indexname LIKE '%cash_out%'
      UNION ALL
      SELECT 'politica ' || policyname || ' ' || qual || ' ' || with_check FROM pg_policies WHERE tablename = 'cash_out_requests'
      UNION ALL
      SELECT 'rls ' || relrowsecurity || ' ' || relforcerowsecurity FROM pg_class WHERE relkind = 'r' AND relname = 'cash_out_requests'
      ORDER BY 1`);
    return rows.map((row) => row.x);
  };

  const grantsOf = async (key: string): Promise<string[]> =>
    (await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = $1 AND r.tenant_id IS NULL ORDER BY 1`, key)).map((row) => row.role);

  test(`${TABLE_MIGRATION}: desce, falha em cada prefixo sem deixar nada, sobe igual e preserva o lançamento antigo`, async () => {
    const complete = await objects();
    assert.ok(complete.includes("rls true true"), "isolamento por organização ligado e forçado");
    assert.ok(complete.some((x) => x.startsWith("politica cash_out_requests_tenant_isolation") && x.split("app.current_tenant_id").length === 3), "a política vale para ler e para gravar");

    await run(TABLE_DOWN);
    assert.deepEqual(await objects(), [], "a volta desfaz tudo");

    const slug = `cxs-${randomUUID()}`;
    const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text", slug);
    const [account] = await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO financial_accounts (tenant_id, name, kind, currency) VALUES ($1::uuid, 'Gaveta', 'cash', 'BRL') RETURNING id::text", tenant!.id);
    const [entry] = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO financial_entries (tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia) VALUES ($1::uuid, $2::uuid, 'in', 10, 'BRL', 'cash', now(), '2026-12') RETURNING id::text",
      tenant!.id, account!.id);

    const statements = statementsOf(TABLE_MIGRATION);
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(run([...statements.slice(0, prefix), "SELECT 1/0"]), /division by zero/);
      assert.deepEqual(await objects(), [], `prefixo ${prefix}`);
    }

    await run(statements);
    assert.deepEqual(await objects(), complete, "sobe com a mesma forma");
    const [old] = await db.$queryRawUnsafe<Array<{ amount: string; request: string | null }>>(
      "SELECT amount::text, cash_out_request_id::text AS request FROM financial_entries WHERE id = $1::uuid", entry!.id);
    assert.deepEqual(old, { amount: "10.00", request: null }, "o lançamento antigo fica igual, sem saída vinculada");

    // Saída vinculada a lançamento sem caixa é recusada pelo banco, e saída que não existe também.
    await assert.rejects(db.$executeRawUnsafe("UPDATE financial_entries SET cash_out_request_id = gen_random_uuid() WHERE id = $1::uuid", entry!.id), /financial_entries_cash_out_session_check/);
  });

  test(`${TABLE_MIGRATION}: mutação — sem a trava forçada, a comparação acusa`, async () => {
    const complete = await objects();
    await run(TABLE_DOWN);
    const statements = statementsOf(TABLE_MIGRATION);
    const weakened = statements.filter((statement) => !/FORCE ROW LEVEL SECURITY/.test(statement));
    assert.equal(weakened.length, statements.length - 1);
    await run(weakened);
    assert.notDeepEqual(await objects(), complete);
    await run(TABLE_DOWN);
    await run(statements);
    assert.deepEqual(await objects(), complete);
  });

  test(`${GRANT_MIGRATION}: desce, falha em cada prefixo sem deixar nada e concede o que o catálogo manda`, async () => {
    // A base só migrada não tem os papéis que nascem no provisionamento do deploy; os do sistema antigo já existem.
    for (const key of ["super_admin", "platform_admin", "tenant_admin", "manager", "finance", "operator"]) {
      await db.$executeRawUnsafe("INSERT INTO roles (key, name, scope) SELECT $1, $1, 'system' WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = $1 AND tenant_id IS NULL)", key);
    }
    await run(GRANT_DOWN);
    const statements = statementsOf(GRANT_MIGRATION);
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(run([...statements.slice(0, prefix), "SELECT 1/0"]), /division by zero/);
      const [left] = await db.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM permissions WHERE key = ANY($1::text[])", [...KEYS]);
      assert.equal(left!.n, 0, `prefixo ${prefix}`);
    }
    await run(statements);
    for (const key of KEYS) assert.deepEqual(await grantsOf(key), catalogRoles(key), key);
  });

  test(`${GRANT_MIGRATION}: reaplicar não muda linha nenhuma, e as mutações acendem o medidor`, async () => {
    const grants = Object.fromEntries(KEYS.map((key) => [key, catalogRoles(key)]));
    const reapply = (statements: readonly string[]) => reapplyOwnRows(db, { grants, scope: "global", statements });
    const statements = statementsOf(GRANT_MIGRATION);

    const report = await reapply(statements);
    assert.deepEqual([report.lost, report.unexpected], [[], []]);
    assert.equal(report.before.filter((row) => row.kind === "permission").length, 2);

    const removed = await reapply([...statements, `DELETE FROM role_permissions rp USING roles r, permissions p WHERE r.id = rp.role_id AND p.id = rp.permission_id AND r.key = 'manager' AND p.key = '${KEYS[0]}'`]);
    assert.equal(removed.lost.length, 1, "apagar uma concessão acende");

    const platform = await reapply(statements.map((statement) => statement.replace("('manager', 'charging:cash_out')", "('manager', 'charging:cash_out'), ('platform_admin', 'charging:cash_out')")));
    assert.equal(platform.unexpected.length, 1, "conceder à plataforma acende");
  });
}
