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
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-01b (B.2) - drill da migracao de grants `20261212000000_m01_01b_exit_queue_grants`
// em BASE PROPRIA E DESCARTAVEL. Molde: tests/leg-m01-01a-process-exits-migration-drill-db.test.ts
// (CREATE DATABASE ... TEMPLATE template0 + `prisma migrate deploy` em processo filho, catalogo
// pos-deploy, falha por prefixo e papel efemero NOSUPERUSER NOBYPASSRLS pelo arnes compartilhado).
// A migracao e aditiva (INSERT ... ON CONFLICT DO NOTHING em permissions/role_permissions), sem
// escrita de catalogo de cluster; o drill prova distribuicao, atomicidade por prefixo e idempotencia.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261212000000_m01_01b_exit_queue_grants";

const OP_KEYS = ["impound:read_other_destinations", "impound:read_judicial_removals"] as const;
const SCREEN_KEYS = ["screen:patios.otherDestinations", "screen:patios.judicialRemovals"] as const;
const ALL_KEYS = [...OP_KEYS, ...SCREEN_KEYS];

const OP_ROLES = [
  "super_admin", "platform_admin", "tenant_admin", "manager",
  "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
  "legacy_unit_manager", "legacy_unit_authority_manager",
];
const SCREEN_ROLES = [
  "super_admin", "platform_admin", "tenant_admin",
  "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator",
  "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager",
  "legacy_unit_authority_manager", "legacy_finance",
];
const BASE_ROLES = ["super_admin", "platform_admin", "tenant_admin", "manager"];
const SENTENCAS_DO_CORPO = 3;

const migrationSql = (): string =>
  readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

async function keysPresent(db: any): Promise<string[]> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT key FROM permissions WHERE key = ANY($1::text[]) ORDER BY key`,
    ALL_KEYS,
  )) as Array<{ key: string }>;
  return rows.map((row) => row.key);
}

async function grantCount(db: any): Promise<number> {
  const [row] = (await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = ANY($1::text[])`,
    ALL_KEYS,
  )) as Array<{ n: number }>;
  return row!.n;
}

async function grantsByKey(db: any): Promise<Record<string, string[]>> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT p.key AS pkey, r.key AS rkey
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       JOIN roles r ON r.id = rp.role_id
      WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL
      ORDER BY p.key, r.key`,
    ALL_KEYS,
  )) as Array<{ pkey: string; rkey: string }>;
  const out: Record<string, string[]> = {};
  for (const key of ALL_KEYS) out[key] = [];
  for (const row of rows) out[row.pkey]!.push(row.rkey);
  return out;
}

async function seedBaseRoles(db: any): Promise<void> {
  for (const key of BASE_ROLES) {
    await db.$executeRawUnsafe(
      `INSERT INTO roles (key, name, scope)
       SELECT $1, $2, 'tenant'
       WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.key = $1 AND r.tenant_id IS NULL)`,
      key,
      key,
    );
  }
}

async function applyBody(db: any): Promise<void> {
  const statements = bodyStatements();
  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
}

async function reset(db: any): Promise<void> {
  await db.$executeRawUnsafe(
    `DELETE FROM role_permissions rp USING permissions p
      WHERE rp.permission_id = p.id AND p.key = ANY($1::text[])`,
    ALL_KEYS,
  );
  await db.$executeRawUnsafe(`DELETE FROM permissions WHERE key = ANY($1::text[])`, ALL_KEYS);
}

const EXPECTED_DISTRIBUTION: Record<string, string[]> = {};
for (const key of OP_KEYS) EXPECTED_DISTRIBUTION[key] = [...OP_ROLES].sort();
for (const key of SCREEN_KEYS) EXPECTED_DISTRIBUTION[key] = [...SCREEN_ROLES].sort();

if (!connectionString) {
  test("B-LEG-M01-01b (drill grants) exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migracao 20261212000000_m01_01b_exit_queue_grants.",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let drillUrl: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("[G1] texto da migracao de grants: BEGIN; COMMIT; 3 INSERT aditivos idempotentes, sem GRANT", () => {
    const sql = migrationSql();
    const sentencas = bodyStatements();
    assert.equal(sentencas.length, SENTENCAS_DO_CORPO, `o corpo tem ${SENTENCAS_DO_CORPO} sentencas`);
    const linhas = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(linhas[0]?.trim(), "BEGIN;", "a 1a sentenca e BEGIN;");
    assert.equal(linhas.at(-1)?.trim(), "COMMIT;", "a ultima sentenca e COMMIT;");
    assert.equal(/\bgrant\b/i.test(sql), false, "a migracao concede privilegio de cluster");
    assert.ok(sentencas.every((s) => /^INSERT\b/i.test(s)), "todas as sentencas do corpo sao INSERT");
    assert.ok(sentencas.every((s) => /ON CONFLICT[\s\S]*DO NOTHING/i.test(s)), "todos os INSERT sao idempotentes");
    const destrutivas = sentencas.filter((s) => /^(DELETE|UPDATE|TRUNCATE|DROP)\b/i.test(s));
    assert.deepEqual(destrutivas, [], `nao ha sentenca destrutiva: ${JSON.stringify(destrutivas)}`);
  });

  test("[G2] migrate deploy provisiona as 4 chaves e distribui os grants pelos papeis", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_grants_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
    const [{ n }] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(n, 1, `a migracao ${MIGRATION} nao foi aplicada`);
    assert.deepEqual(await keysPresent(db), [...ALL_KEYS].sort(), "as 4 chaves nascem no deploy");

    // Em producao o provision-rbac semeia os papeis de sistema; o drill os semeia para provar a
    // distribuicao completa da migracao (o deploy sozinho so tem os papeis do legado).
    await seedBaseRoles(db);
    await applyBody(db);
    assert.deepEqual(await grantsByKey(db), EXPECTED_DISTRIBUTION, "distribuicao dos grants por papel");

    const complementos = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles r ON r.id = rp.role_id
        WHERE p.key = ANY($1::text[]) AND r.key LIKE 'legacy_complement_%'`,
      ALL_KEYS,
    )) as Array<{ n: number }>;
    assert.equal(complementos[0]!.n, 0, "perfis complementares nao recebem as chaves das filas");
  });

  test("[G3] falha por prefixo: nada fica aplicado sem a migracao inteira", async () => {
    assert.ok(db, "depende do deploy do G2");
    const statements = bodyStatements();
    await reset(db);
    assert.deepEqual(await keysPresent(db), [], "reset limpa as 4 chaves");
    assert.equal(await grantCount(db), 0, "reset limpa os grants");

    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_m01_01b_prefixo_${k}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await keysPresent(db), [], `prefixo k=${k} deixou chave residua`);
      assert.equal(await grantCount(db), 0, `prefixo k=${k} deixou grant residuo`);
    }

    await applyBody(db);
    assert.deepEqual(await keysPresent(db), [...ALL_KEYS].sort(), "reaplicacao integra restaura as chaves");
    assert.deepEqual(await grantsByKey(db), EXPECTED_DISTRIBUTION, "reaplicacao integra restaura os grants");
  });

  test("[G4] idempotente; papel de aplicacao NOSUPERUSER NOBYPASSRLS le as chaves", async () => {
    assert.ok(db && drillUrl, "depende do deploy do G2");
    const antes = await grantCount(db);
    await applyBody(db);
    await applyBody(db);
    assert.equal(await grantCount(db), antes, "reaplicar a migracao nao duplica grants");
    assert.deepEqual(await grantsByKey(db), EXPECTED_DISTRIBUTION, "distribuicao estavel apos reaplicacao");

    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const [posture] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel efemero e NOSUPERUSER NOBYPASSRLS");
      const [privilegio] = (await role.client.$queryRawUnsafe(
        `SELECT has_table_privilege(current_user, 'public.permissions', 'SELECT') AS le`,
      )) as Array<{ le: boolean }>;
      assert.equal(privilegio!.le, true, "o papel de execucao le o catalogo de permissoes");
    } finally {
      await role.drop();
    }
  });
}
