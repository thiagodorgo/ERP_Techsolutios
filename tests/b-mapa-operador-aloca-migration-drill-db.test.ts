import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// B-MAPA-OPERADOR-ALOCA (T-02) — drill da migração que concede `field_dispatch:create` ao papel `operator`.
// Molde: `tests/ass-04-billing-permissions-migration-drill-db.test.ts` — deriva `<db>_drill_<aleatório>` da DATABASE_URL,
// cria a base pelo cliente admin, roda `prisma migrate deploy` REAL num processo filho e derruba a base no teardown. O
// corpo e o rollback vêm do PRÓPRIO arquivo da migração (mutar o arquivo muda o drill).
//   (a) com papéis `operator` global E de organização presentes (o caso de produção), o corpo concede a chave a TODOS
//       os `operator` e a mais nenhum papel — é o que pega a mutação `r.key = 'operator'` → `'manager'` (M-02);
//   (b) aplicar o corpo de novo não duplica linha (idempotente);
//   (c) atômico: o corpo dentro de uma transação que falha depois dele não deixa concessão parcial;
//   (d) o rollback do runbook (rodapé) tira só o par operator × chave; a chave fica (é de outros papéis).
const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261220212217_grant_operator_field_dispatch_create";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const PERMISSION = "field_dispatch:create";
const TODOS_OS_OPERATOR = ["operator:global", "operator:org", "operator:org"];

const migrationSql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

/** Sentenças executáveis do corpo (sem comentários; BEGIN/COMMIT ficam por conta da transação do teste). */
function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

/** O rollback do runbook vem do cabeçalho da migração (linhas `--   …` depois de `-- ROLLBACK`). */
function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    body.push(line.replace(/^--\s?/, ""));
  }
  return body.join("\n").split(/;\s*\n?/).map((s) => s.trim()).filter(Boolean);
}

test("B-MAPA-OPERADOR-ALOCA: migração do grant é transacional, aditiva e idempotente", () => {
  const sql = migrationSql();
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  const corpo = bodyStatements().join("\n");
  assert.match(corpo, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(corpo, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(corpo, /(?:DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s)/i);
  // O grant é para o papel `operator` e só ele, sem filtro de tenant_id: vale para o global e para os de organização.
  assert.match(corpo, /r\.key = 'operator'/);
  assert.doesNotMatch(corpo, /tenant_id/i);
});

if (!connectionString) {
  test("B-MAPA-OPERADOR-ALOCA migration (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  /** Concessões da chave, por papel e origem (global × organização). */
  async function grants(): Promise<string[]> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.key || ':' || CASE WHEN r.tenant_id IS NULL THEN 'global' ELSE 'org' END AS g
         FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = $1 ORDER BY 1`,
      PERMISSION,
    )) as Array<{ g: string }>;
    return rows.map((row) => row.g);
  }

  async function totals(): Promise<{ p: number; rp: number }> {
    const [row] = (await db.$queryRawUnsafe(
      `SELECT (SELECT count(*) FROM permissions)::int AS p, (SELECT count(*) FROM role_permissions)::int AS rp`,
    )) as Array<{ p: number; rp: number }>;
    return row;
  }

  async function revokeAll(): Promise<void> {
    await db.$executeRawUnsafe("DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = $1)", PERMISSION);
  }

  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)));
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-MAPA-OPERADOR-ALOCA migration: grant global e tenant-specific é exato, idempotente e atômico", async () => {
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
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString() }) });
    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");

    // Produção: os papéis já existem quando a migração roda. Aqui nascem o `operator` global, um `operator` de cada uma
    // de duas organizações, e papéis que NÃO recebem nada deste bloco (`manager` e `auditor` globais, `manager` de org).
    const tenants: string[] = [];
    for (const tag of ["a", "b"]) {
      const [{ id }] = (await db.$queryRawUnsafe(
        "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text",
        `opaloca-drill-${tag}-${randomUUID().slice(0, 8)}`,
      )) as Array<{ id: string }>;
      tenants.push(id);
    }
    for (const key of ["operator", "manager", "auditor"]) {
      await db.$executeRawUnsafe(
        "INSERT INTO roles (key, name, scope) SELECT $1, $1, 'system' WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = $1 AND tenant_id IS NULL)",
        key,
      );
    }
    for (const tenant of tenants) {
      await db.$executeRawUnsafe("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'operator', 'operator', 'tenant')", tenant);
    }
    await db.$executeRawUnsafe("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'manager', 'manager', 'tenant')", tenants[0]);
    await revokeAll();
    assert.deepEqual(await grants(), [], "o ponto de partida não tem concessão da chave");

    // (a) exato: todos os `operator` (o global e os 2 de organização), nenhum outro papel.
    await applyBody();
    assert.deepEqual(await grants(), TODOS_OS_OPERATOR);

    // (b) idempotente.
    const before = await totals();
    await applyBody();
    await applyBody();
    assert.deepEqual(await totals(), before, "reaplicar o corpo duplicou linha");

    // (c) atômico: sem concessões, o corpo roda numa transação que falha logo depois — nada fica.
    await revokeAll();
    await assert.rejects(
      db.$transaction([...bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)), db.$executeRawUnsafe("SELECT 1/0")]),
    );
    assert.deepEqual(await grants(), [], "a transação que falhou deixou concessão parcial");
    await applyBody();
    assert.deepEqual(await grants(), TODOS_OS_OPERATOR);

    // (d) o rollback do runbook tira só o par operator × chave; a chave continua existindo.
    await db.$executeRawUnsafe(
      "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.key = 'manager' AND r.tenant_id IS NULL AND p.key = $1",
      PERMISSION,
    );
    const rollback = rollbackStatements();
    assert.equal(rollback.length, 1, `o runbook tem 1 sentença: ${JSON.stringify(rollback)}`);
    await db.$transaction(rollback.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await grants(), ["manager:global"], "o rollback tirou concessão de outro papel (ou não tirou a do operator)");
    const keys = (await db.$queryRawUnsafe("SELECT count(*)::int AS n FROM permissions WHERE key = $1", PERMISSION)) as Array<{ n: number }>;
    assert.equal(keys[0]?.n, 1, "o rollback não pode apagar a chave, que é compartilhada com outros papéis");
    await applyBody();
    assert.deepEqual(await grants(), ["manager:global", ...TODOS_OS_OPERATOR], "o re-apply converge");
  });
}
