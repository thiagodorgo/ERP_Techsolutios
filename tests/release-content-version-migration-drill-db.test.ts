import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-LIBERACAO-VERSAO (F1, T-13) — drill por prefixo da 20261225220000_release_content_version:
// content_version INTEGER NOT NULL DEFAULT 1, field_versions JSONB NOT NULL DEFAULT '{}'::jsonb,
// 2 CHECKs nomeados e linha preexistente começando na versão 1.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261225220000_release_content_version";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const COLUMNS: Record<string, { type: string; notnull: boolean; def: string }> = {
  content_version: { type: "integer", notnull: true, def: "1" },
  field_versions: { type: "jsonb", notnull: true, def: "'{}'::jsonb" },
};
const CONSTRAINTS = {
  impound_releases_content_version_ck: "CHECK ((content_version >= 1))",
  impound_releases_field_versions_ck: "CHECK ((jsonb_typeof(field_versions) = 'object'::text))",
};
const EMPTY = { columns: {}, constraints: {} };

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function rollbackStatements(): string[] {
  const lines = sql.split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- Rollback:"));
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("--"));
  return lines.slice(start + 1, end).map((line) => line.replace(/^--\s*/, "")).join(" ").split(";").map((s) => s.trim()).filter(Boolean);
}

test("release content version migration file is explicitly transactional and additive", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM|UPDATE\s+")/i.test(executable.join("\n")), false);
  assert.equal(bodyStatements().length, 3, "o drill exercita cada prefixo do arquivo real");
});

if (!connectionString) {
  test("release content version migration drill requer DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  type Db = ReturnType<typeof createPrismaClient>;
  let admin: Db | undefined;
  let db: Db | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function objectState(client: Db) {
    const columns = await client.$queryRawUnsafe<Array<{ name: string; type: string; notnull: boolean; def: string | null }>>(
      `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
              pg_get_expr(ad.adbin, ad.adrelid) AS def
        FROM pg_attribute a
        LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
       WHERE a.attrelid = 'public.impound_releases'::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND a.attname::text = ANY($1::text[]) ORDER BY a.attname::text`, Object.keys(COLUMNS));
    const constraints = await client.$queryRawUnsafe<Array<{ name: string; def: string }>>(
      `SELECT conname::text AS name, pg_get_constraintdef(oid, true) AS def FROM pg_constraint
        WHERE conrelid = 'public.impound_releases'::regclass AND conname::text = ANY($1::text[]) AND convalidated ORDER BY conname::text`, Object.keys(CONSTRAINTS));
    return {
      columns: Object.fromEntries(columns.map((column) => [column.name, { type: column.type, notnull: column.notnull, def: column.def ?? "" }])),
      constraints: Object.fromEntries(constraints.map((constraint) => [constraint.name, constraint.def])),
    };
  }

  test("release content version migration is atomic and defaults preexisting rows to version 1", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_rel_ver_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
    assert.deepEqual(await objectState(db), { columns: COLUMNS, constraints: CONSTRAINTS });

    for (const statement of rollbackStatements()) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await objectState(db), EMPTY, "o rollback escrito no cabeçalho desfaz tudo");

    // Linha LEGADA, gravada antes das colunas existirem: começa na versão 1, com carimbos vazios.
    const [tenantId, profileId, processId, releaseId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil', 'PRIVATE')`, profileId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'RELEASED')`, processId, tenantId, profileId);
    await db.$executeRawUnsafe(`INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, recipient_name, released_at, settled_total) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STANDARD', 'COMPLETED', 'Quem Retirou', now(), 10)`, releaseId, tenantId, processId);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM release_content_version_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await objectState(db), EMPTY, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectState(db), { columns: COLUMNS, constraints: CONSTRAINTS });
    const [legacy] = await db.$queryRawUnsafe<Array<{ content_version: number; field_versions: unknown }>>(
      `SELECT content_version, field_versions FROM impound_releases WHERE id = $1::uuid`, releaseId);
    assert.equal(legacy.content_version, 1, "linha preexistente começa na versão 1");
    assert.deepEqual(legacy.field_versions, {}, "linha preexistente começa sem carimbos");
  });
}