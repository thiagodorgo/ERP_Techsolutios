import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261204130000_grant_gestor_personal_and_narrow_address";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const GRANTS = [
  ["super_admin", "parties:update_address"], ["platform_admin", "parties:update_address"],
  ["tenant_admin", "parties:update_address"], ["legacy_yard_supervisor", "parties:update_address"],
  ["legacy_unit_manager", "parties:update_address"], ["legacy_unit_authority_manager", "parties:update_address"],
  ["legacy_complement_notify_presentations", "parties:update_address"], ["manager", "parties:read"],
  ["manager", "parties:read_personal"], ["manager", "screen:registry.parties"],
] as const;
const REVOKED = ["legacy_complement_notify_presentations", "parties:update"] as const;
const CONTROLS = [
  ["legacy_yard_supervisor", "parties:update"], ["legacy_unit_manager", "parties:update"],
  ["legacy_unit_authority_manager", "parties:update"], ["tenant_admin", "parties:update"],
  ["super_admin", "parties:update"],
] as const;
const ROLES = [...new Set([...GRANTS.map(([role]) => role), REVOKED[0]])];

if (!connectionString) {
  test("B-LEG-M08-05P drill exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let url = "";
  const sql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
  const prismaCli = () => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function bodyStatements(): string[] {
    return sql().split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
      .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
      .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
  }

  function rollbackStatements(): string[] {
    const lines = sql().split("\n");
    const start = lines.findIndex((line) => line.startsWith("-- Volta autorizada:"));
    assert.ok(start >= 0, "runbook de volta presente");
    return lines.slice(start + 1).map((line) => line.replace(/^--\s?/, "")).join("\n")
      .split(/;\s*\n?/).map((statement) => statement.trim()).filter(Boolean);
  }

  async function pairs(): Promise<string[]> {
    const keys = [...new Set([...GRANTS.map(([, permission]) => permission), REVOKED[1]])];
    const rows = await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
       WHERE r.key = ANY($1::text[]) AND p.key = ANY($2::text[]) ORDER BY 1,2`, ROLES, keys,
    ) as Array<{ role: string; permission: string }>;
    return rows.map((row) => `${row.role}|${row.permission}`);
  }

  async function allPairs(): Promise<string[]> {
    const rows = await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
       WHERE r.tenant_id IS NULL ORDER BY 1,2`,
    ) as Array<{ role: string; permission: string }>;
    return rows.map((row) => `${row.role}|${row.permission}`);
  }

  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement) => db.$executeRawUnsafe(statement)));
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-D1: deploy real e corpo produzem exatamente dez concessões e uma retirada", async () => {
    const declaredRows = sql().match(/JOIN \(VALUES([\s\S]*?)\) AS grants\(role_key, permission_key\)/)?.[1];
    assert.ok(declaredRows, "migração declara a matriz grants");
    const declared = [...declaredRows.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)].map((match) => `${match[1]}|${match[2]}`).sort();
    assert.deepEqual(declared, GRANTS.map(([role, permission]) => `${role}|${permission}`).sort());
    assert.match(sql(), /r\.key = 'legacy_complement_notify_presentations'[\s\S]*p\.key = 'parties:update';/);
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${base}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!); target.pathname = `/${createdDatabase}`; url = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    db = createPrismaClient(url);
    const applied = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL`, MIGRATION_NAME) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1);
    for (const role of ROLES) await db.$executeRawUnsafe(
      `INSERT INTO roles (key,name,scope) SELECT $1,$1,'system'
       WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key=$1 AND tenant_id IS NULL)`, role,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
       WHERE r.key=$1 AND r.tenant_id IS NULL AND p.key=$2 ON CONFLICT DO NOTHING`, ...REVOKED,
    );
    for (const control of CONTROLS) await db.$executeRawUnsafe(
      `INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
       WHERE r.key=$1 AND r.tenant_id IS NULL AND p.key=$2 ON CONFLICT DO NOTHING`, ...control,
    );
    await db.$executeRawUnsafe(
      `DELETE FROM role_permissions rp USING roles r, permissions p
        WHERE rp.role_id = r.id AND rp.permission_id = p.id AND r.tenant_id IS NULL
          AND (r.key, p.key) IN (${GRANTS.map(([role, permission]) => `('${role}','${permission}')`).join(",")})`,
    );
    const antes = await allPairs();
    assert.ok(antes.includes(`${REVOKED[0]}|${REVOKED[1]}`), "o par revogado está semeado antes do bloco");
    for (const [role, permission] of CONTROLS) assert.ok(antes.includes(`${role}|${permission}`), `o controle ${role}|${permission} está presente antes do bloco`);
    for (const [role, permission] of GRANTS) assert.equal(antes.includes(`${role}|${permission}`), false, `${role}|${permission} já existe antes do bloco`);
    await applyBody();
    const final = await pairs();
    for (const [role, permission] of GRANTS) assert.ok(final.includes(`${role}|${permission}`), `${role}|${permission}`);
    assert.equal(final.includes(`${REVOKED[0]}|${REVOKED[1]}`), false);
    const depois = await allPairs();
    const paresAntes = new Set(antes);
    const paresDepois = new Set(depois);
    assert.deepEqual(
      depois.filter((pair) => !paresAntes.has(pair)).sort(),
      GRANTS.map(([role, permission]) => `${role}|${permission}`).sort(),
      "concessões exatas",
    );
    assert.deepEqual(
      antes.filter((pair) => !paresDepois.has(pair)).sort(),
      [`${REVOKED[0]}|${REVOKED[1]}`],
      "retirada exata",
    );
  });

  test("T-D2: corpo e provisionamento são idempotentes e reaplicam a revogação deliberada", async () => {
    const expected = await pairs();
    await applyBody(); await applyBody();
    assert.deepEqual(await pairs(), expected);
    await db.$executeRawUnsafe(
      `INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
       WHERE r.key=$1 AND r.tenant_id IS NULL AND p.key=$2 ON CONFLICT DO NOTHING`, ...REVOKED,
    );
    const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
    const provisionar = () => execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
      cwd: ROOT, env: { ...inherited, DATABASE_URL: url, CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent" }, stdio: "pipe",
    });
    provisionar();
    assert.equal((await pairs()).includes(`${REVOKED[0]}|${REVOKED[1]}`), false);
    const depoisDaPrimeira = await allPairs();
    assert.equal(depoisDaPrimeira.includes(`${REVOKED[0]}|${REVOKED[1]}`), false, "a 1ª execução do provisionamento retira o par reposto à mão");
    provisionar();
    assert.deepEqual(await allPairs(), depoisDaPrimeira, "a 2ª execução do provisionamento não remove nem cria par global");
  });

  test("T-D3: volta autorizada restaura o update amplo; reapply reconverge", async () => {
    const expected = await pairs();
    const rollback = rollbackStatements();
    assert.equal(rollback.length, 2);
    await db.$transaction(rollback.map((statement) => db.$executeRawUnsafe(statement)));
    const rolledBack = await pairs();
    assert.ok(rolledBack.includes(`${REVOKED[0]}|${REVOKED[1]}`));
    for (const [role, permission] of GRANTS) assert.equal(rolledBack.includes(`${role}|${permission}`), false);
    await applyBody();
    assert.deepEqual(await pairs(), expected);
  });
}
