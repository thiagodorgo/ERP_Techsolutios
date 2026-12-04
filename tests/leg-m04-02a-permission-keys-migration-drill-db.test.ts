import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M04-02a (T-A8) — drill da migração de chaves em BASE PRÓPRIA. Molde:
// tests/b-san3-12a-permissions-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho, aplica o corpo e o rollback do RODAPÉ do próprio
// arquivo e derruba a base no teardown). O que se prova: as 9 chaves nascem; os vínculos são exatamente
// os do §3.1 (o complemento NÃO recebe excluir); reaplicar não duplica; a descida devolve o estado anterior.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261204230000_m04_02a_financial_title_permission_keys";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");

const SIDE_KEYS = [
  "financial_receivables:read",
  "financial_receivables:create",
  "financial_receivables:update",
  "financial_receivables:delete",
  "financial_payables:read",
  "financial_payables:create",
  "financial_payables:update",
  "financial_payables:delete",
] as const;
const KEYS = ["financial_titles:delete", ...SIDE_KEYS] as const;
const ADMINS = ["super_admin", "platform_admin", "tenant_admin"] as const;
const EXPECTED_GRANTS: Record<string, readonly string[]> = {
  "financial_titles:delete": [...ADMINS, "finance", "legacy_finance"],
  ...Object.fromEntries(SIDE_KEYS.map((key) => [key, [...ADMINS]])),
};
const NEVER_GRANTED = ["legacy_complement_manage_financial_titles", "manager", "auditor", "viewer", "operator"];

const migrationSql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

test("T-A8 (estático): a migração é atômica, aditiva e concede exatamente os papéis do catálogo runtime", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  assert.match(sql, /INSERT INTO permissions/);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  // Aditiva: nenhuma sentença executável é DDL nem mutação de dado. Olha o INÍCIO de cada sentença —
  // procurar a palavra solta no arquivo casaria com o nome das próprias chaves (`...:delete`).
  const statements = sql
    .replace(/^--.*$/gm, "")
    .split(/;\s*\n/)
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) {
    assert.match(statement, /^(BEGIN|COMMIT|INSERT|WITH)\b/i, `sentença não aditiva: ${statement.slice(0, 60)}`);
  }

  for (const key of KEYS) {
    const runtimeRoles = Object.entries(ROLE_PERMISSIONS)
      .filter(([, permissions]) => (permissions as readonly string[]).includes(key))
      .map(([role]) => role)
      .sort();
    assert.deepEqual(runtimeRoles, [...EXPECTED_GRANTS[key]].sort(), `${key} divergiu do catálogo`);
    assert.ok(sql.includes(`'${key}'`), `a migração nomeia ${key}`);
  }
  for (const role of NEVER_GRANTED) {
    assert.ok(!(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes("financial_titles:delete"), `${role} não exclui`);
  }
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-A8 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function bodyStatements(): string[] {
    return migrationSql()
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(/;\s*\n/)
      .map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
  }

  function rollbackStatements(): string[] {
    const lines = migrationSql().split("\n");
    const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
    assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith("--")) break;
      body.push(line.replace(/^--\s?/, ""));
    }
    return body.join("\n").split(/;\s*\n?/).map((statement) => statement.trim()).filter(Boolean);
  }

  async function grants(): Promise<Record<string, string[]>> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL ORDER BY 1, 2`,
      [...KEYS],
    )) as Array<{ role: string; permission: string }>;
    const out: Record<string, string[]> = {};
    for (const row of rows) (out[row.permission] ??= []).push(row.role);
    return out;
  }

  async function keyCount(): Promise<number> {
    const rows = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM permissions WHERE key = ANY($1::text[])`, [...KEYS])) as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  }

  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)));
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-A8 (a): deploy real em base própria → as 9 chaves existem e os vínculos são exatamente os do plano", async () => {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString() }) });

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    assert.equal(await keyCount(), KEYS.length, "as nove chaves existem depois do deploy");

    // Os papéis de sistema já existem quando a migração roda em produção; aqui nascem como o
    // provisionamento os cria (globais, tenant_id NULL) e o corpo é reaplicado como o deploy aplicaria.
    for (const role of [...ADMINS, "finance", "legacy_finance", ...NEVER_GRANTED]) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope) SELECT $1, $1, 'tenant'
          WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.key = $1 AND r.tenant_id IS NULL)`,
        role,
      );
    }
    await applyBody();

    const actual = await grants();
    for (const key of KEYS) {
      assert.deepEqual(actual[key]?.sort(), [...EXPECTED_GRANTS[key]].sort(), `vínculos de ${key}`);
    }
    for (const role of NEVER_GRANTED) {
      assert.ok(!(actual["financial_titles:delete"] ?? []).includes(role), `${role} não recebe a chave de excluir`);
    }
  });

  test("T-A8 (b): reaplicar o corpo não duplica nenhuma linha", async () => {
    assert.ok(db, "depende do (a)");
    const counts = () =>
      db.$queryRawUnsafe(`SELECT (SELECT count(*) FROM permissions)::int AS p, (SELECT count(*) FROM role_permissions)::int AS rp`);
    const before = await counts();
    await applyBody();
    await applyBody();
    assert.deepEqual(await counts(), before);
  });

  test("T-A8 (c): a descida do runbook tira as concessões e as chaves; o re-apply converge", async () => {
    assert.ok(db, "depende do (a)");
    const statements = rollbackStatements();
    assert.ok(statements.length >= 2, `o runbook tem a descida escrita: ${JSON.stringify(statements)}`);
    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.equal(await keyCount(), 0);
    assert.deepEqual(await grants(), {});
    await applyBody();
    assert.equal(await keyCount(), KEYS.length);
    assert.deepEqual(Object.keys(await grants()).sort(), [...KEYS].sort());
  });
}
