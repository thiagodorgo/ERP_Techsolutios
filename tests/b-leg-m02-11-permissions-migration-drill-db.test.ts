// B-LEG-M02-11 (R4.6 T-11A-16) — drill -db da liberação do tenant_admin nas apresentações, no banco PROVISIONADO
// pelo provisionador oficial (scripts/provision-rbac.ts). Prova pelo CONJUNTO LITERAL escrito à mão (E-R3-2): as
// quatro chaves para tenant_admin (decisoes-dono.md:1393, M05-08 = A), zero tupla para super_admin e platform_admin,
// e para os demais papéis a matriz de RBAC_MATRIX.md (10/5/3/10). A comparação catálogo×banco continua, mas não é a
// prova única — M11-14 mata o literal (o banco perde manage/void do tenant_admin) e também a comparação.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261213120000_complete_impound_presentations";
const KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const satisfies readonly Permission[];

// Matriz da lei (PLANO/M05.md:330-352; RBAC_MATRIX.md "Veículos a apresentar") SEM os administradores, mais
// `tenant_admin` nas quatro chaves (decisao do dono M05-08 = A): 11/6/4/11 → 32 pares ao todo.
const LITERAL: Record<(typeof KEYS)[number], readonly string[]> = {
  "presentation:read": ["manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations", "tenant_admin"],
  "presentation:manage": ["manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations", "tenant_admin"],
  "presentation:void": ["manager", "legacy_unit_manager", "legacy_unit_authority_manager", "tenant_admin"],
  "screen:patios.presentations": ["manager", "operator", "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_notify_presentations", "tenant_admin"],
};

if (!connectionString) {
  test("B-LEG-M02-11 drill -db exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let url = "";
  const prismaCli = () => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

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

  test("banco provisionado dá as quatro chaves ao tenant_admin e nenhuma aos admins de plataforma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${base}_m0211t16_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!); target.pathname = `/${createdDatabase}`; url = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    db = createPrismaClient(url);

    // Migração histórica intacta: a 20261213120000_complete_impound_presentations aplicada, as 4 chaves existem.
    const applied = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL`, MIGRATION_NAME) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "migração 20261213120000_complete_impound_presentations aplicada");
    const keys = await db.$queryRawUnsafe(`SELECT key FROM permissions WHERE key = ANY($1::text[]) ORDER BY 1`, [...KEYS]) as Array<{ key: string }>;
    assert.deepEqual(keys.map((row) => row.key), [...KEYS].sort(), "as 4 chaves existem");

    // Banco provisionado pelo provisionador oficial (o mesmo do deploy: deploy-production.yml e prisma/seed.ts).
    const provisionar = () => {
      const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
      execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, "scripts", "provision-rbac.ts")], {
        cwd: ROOT, env: { ...inherited, DATABASE_URL: url, CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent" }, stdio: "pipe",
      });
    };
    provisionar();

    const pairs = await dbPairs();

    // CONJUNTO LITERAL (E-R3-2): a prova única do estado provisionado.
    for (const key of KEYS) {
      const dbSet = roleSetFromDb(pairs, key);
      assert.deepEqual(dbSet, [...LITERAL[key]].sort(), `${key}: conjunto literal do banco provisionado`);
      assert.ok(dbSet.includes("tenant_admin"), `${key}: tenant_admin presente no conjunto`);
    }
    assert.equal(pairs.filter(([role]) => role === "tenant_admin").length, 4, "tenant_admin tem exatamente as 4 chaves");
    assert.equal(pairs.filter(([role]) => role === "super_admin").length, 0, "super_admin sem tupla das 4 chaves");
    assert.equal(pairs.filter(([role]) => role === "platform_admin").length, 0, "platform_admin sem tupla das 4 chaves");
    assert.equal((await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM roles WHERE key='platform_admin' AND tenant_id IS NULL`) as Array<{ n: number }>)[0].n, 0, "platform_admin não é semeado");
    assert.equal(pairs.length, 32, "32 pares globais (28 não-admins + tenant_admin nas 4)");

    // Comparação catálogo×banco: continua, mas não é a prova única — o banco provisionado reflete ROLE_PERMISSIONS.
    for (const key of KEYS) {
      const runtime = (Object.entries(ROLE_PERMISSIONS) as Array<[Role, readonly string[]]>)
        .filter(([, permissions]) => permissions.includes(key as Permission))
        .map(([role]) => role).sort();
      assert.deepEqual(roleSetFromDb(pairs, key), runtime, `${key}: banco == ROLE_PERMISSIONS`);
    }

    // Replay idempotente: segunda aplicação sem delta.
    const before = JSON.stringify(pairs);
    provisionar(); provisionar();
    assert.equal(JSON.stringify(await dbPairs()), before, "provisionador idempotente (segunda aplicação sem delta)");
  });
}