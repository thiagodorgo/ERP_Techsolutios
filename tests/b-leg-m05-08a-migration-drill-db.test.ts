import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import {
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M05-08a — drill de migração por prefixo da 20261213120000_complete_impound_presentations (permissões novas).
// T-M03: a MIGRAÇÃO concede as 4 chaves aos papéis não administradores do catálogo runtime (28 pares globais);
// super_admin e platform_admin NUNCA aparecem em role_permissions (born-block, R-1866 / decisoes-dono ideia 5).
// tenant_admin recebe as 4 chaves pelo PROVISIONADOR (decisao do dono M05-08 = A, decisoes-dono.md:1393), não pela
// migração, e a segunda aplicação não muda nada. PROIBIDO semear a linha de platform_admin em roles (escalada
// documentada em scripts/provision-rbac.ts).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261213120000_complete_impound_presentations";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const satisfies readonly Permission[];
const ADMINS = ["super_admin", "platform_admin"] as const;
const EXPECTED_COUNTS = { "presentation:read": 10, "presentation:manage": 5, "presentation:void": 3, "screen:patios.presentations": 10 } as const;

// Fonte INDEPENDENTE do catálogo: a matriz da lei (PLANO/M05.md:330-352) menos super_admin e platform_admin, escrita à
// mão (tenant_admin é provisionado, não migrado, então não entra nesta matriz da migração).
const MATRIZ: Record<(typeof KEYS)[number], readonly string[]> = {
  "presentation:read": ["manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
  "presentation:manage": ["manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
  "presentation:void": ["manager", "legacy_unit_manager", "legacy_unit_authority_manager"],
  "screen:patios.presentations": ["manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations"],
};

if (!connectionString) {
  test("B-LEG-M05-08a drill exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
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
  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement) => db.$executeRawUnsafe(statement)));
  }
  // Pares lidos do JOIN real do banco (nunca do texto da migração).
  async function dbPairs(): Promise<Array<[string, string]>> {
    const rows = await db.$queryRawUnsafe(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id AND r.tenant_id IS NULL
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[]) ORDER BY 2, 1`, [...KEYS],
    ) as Array<{ role: string; permission: string }>;
    return rows.map((row) => [row.role, row.permission]);
  }
  const roleSetFromDb = (pairs: Array<[string, string]>, key: string) => pairs.filter(([, permission]) => permission === key).map(([role]) => role).sort();

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("M05-08a T-M03: cada permissão nova recebe exatamente os papéis não administradores do catálogo; admins ficam de fora", async () => {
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
    const keys = await db.$queryRawUnsafe(`SELECT key FROM permissions WHERE key = ANY($1::text[]) ORDER BY 1`, [...KEYS]) as Array<{ key: string }>;
    assert.deepEqual(keys.map((row) => row.key), [...KEYS].sort(), "as 4 chaves existem");

    // Base de ensaio só com os legados: monta os papéis globais que a instalação nova provisiona ANTES do fragmento.
    // NUNCA platform_admin (R-1866): o provisionador o exclui por documentação.
    const needed = [...new Set(Object.values(MATRIZ).flat())];
    for (const role of needed) await db.$executeRawUnsafe(
      `INSERT INTO roles (key,name,scope) SELECT $1,$1,'system'
        WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key=$1 AND tenant_id IS NULL)`, role,
    );
    for (const role of ["super_admin", "tenant_admin"]) await db.$executeRawUnsafe(
      `INSERT INTO roles (key,name,scope) SELECT $1,$1,'system'
        WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key=$1 AND tenant_id IS NULL)`, role,
    );
    assert.equal((await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM roles WHERE key='platform_admin' AND tenant_id IS NULL`) as Array<{ n: number }>)[0].n, 0, "platform_admin não é semeado");
    await applyBody();

    const pairs = await dbPairs();
    for (const key of KEYS) {
      assert.deepEqual(roleSetFromDb(pairs, key), [...MATRIZ[key]].sort(), `${key}: conjunto do banco == matriz da lei sem admins`);
      assert.equal(roleSetFromDb(pairs, key).length, EXPECTED_COUNTS[key]);
      const runtime = Object.entries(ROLE_PERMISSIONS)
        .filter(([role, permissions]) => !ADMINS.includes(role as (typeof ADMINS)[number]) && role !== "tenant_admin" && (permissions as readonly string[]).includes(key))
        .map(([role]) => role).sort();
      assert.deepEqual(roleSetFromDb(pairs, key), runtime, `${key}: banco == ROLE_PERMISSIONS dos papéis não administradores`);
    }
    assert.equal(pairs.length, 28, "28 pares globais distintos");
    // Fail-closed: super_admin e platform_admin não têm nenhuma das 4 chaves no banco nem no catálogo de papel.
    for (const adminRole of ADMINS) {
      assert.equal(pairs.filter(([role]) => role === adminRole).length, 0, `${adminRole} sem par no banco`);
      for (const key of KEYS) assert.equal((ROLE_PERMISSIONS[adminRole as Role] as readonly string[]).includes(key), false, `${adminRole} sem ${key} no catálogo`);
    }
    assert.deepEqual([...PRESENTATION_ADMIN_BORN_BLOCKED].sort(), [...KEYS, "mobile:tow:intake"].sort());

    // Replay sem delta e sem alteração de papel local.
    const before = JSON.stringify(pairs);
    await applyBody(); await applyBody();
    assert.equal(JSON.stringify(await dbPairs()), before, "segunda aplicação sem delta");
    const local = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id IS NOT NULL AND p.key = ANY($1::text[])`, [...KEYS]) as Array<{ n: number }>;
    assert.equal(local[0].n, 0, "0 alteração de papel local");
  });

  test("M05-08a T-M03b: o provisionador oficial concede os 28 pares mais o tenant_admin em instalação nova (sem mascarar a migração)", async () => {
    const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
    execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
      cwd: ROOT, env: { ...inherited, DATABASE_URL: url, CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent" }, stdio: "pipe",
    });
    const pairs = await dbPairs();
    for (const key of KEYS) assert.deepEqual(roleSetFromDb(pairs, key), [...MATRIZ[key], "tenant_admin"].sort(), `${key} após db:provision-rbac`);
    for (const adminRole of ADMINS) assert.equal(pairs.filter(([role]) => role === adminRole).length, 0, `${adminRole} segue sem par após o provisionamento`);
  });
}
