import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-05p · T-05P-05/06/07 — DRILL DA MIGRAÇÃO `20261215100000_m10_05p_legacy_import_write_permission`
// em base própria. Decisão do dono (decisoes-dono.md:1607-1610): `legacy_import:write` pertence a
// tenant_admin E platform_admin; super_admin e todos os demais ficam excluídos. Platform_admin é
// pseudo-papel (sem linha global persistida), então o grant de banco é SOMENTE tenant_admin.
//
// Molde: `tests/b-leg-m02-06b-permissions-migration-drill-db.test.ts` + `tests/ass-05-...drill-db.test.ts`.
// E-1 (E-CRIT-01): semear os papéis globais E por organização antes do corpo, para o grant não passar por
// vacuidade; exigir tenant_admin global + por organização COM vínculo, todos os demais SEM vínculo e zero
// platform_admin global. Sem essa semeadura, M-05P-01/M-05P-03 no SQL sobreviveriam a T-05P-06.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261215100000_m10_05p_legacy_import_write_permission";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const KEY = "legacy_import:write";
const SEED_ROLES = ["super_admin", "tenant_admin", "manager", "operator", "finance", "auditor", "field_technician"] as const;
const GRANTED_ROLE = "tenant_admin" as const;
const OTHER_ROLES = SEED_ROLES.filter((role) => role !== GRANTED_ROLE);

const migrationSql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

/** Sentenças executáveis (sem comentários), inclusive BEGIN/COMMIT. */
function executableStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

/** Corpo transacional (BEGIN/COMMIT ficam por conta da transação do teste). */
function bodyStatements(): string[] {
  return executableStatements().filter((s) => !/^(BEGIN|COMMIT)$/i.test(s));
}

// -----------------------------------------------------------------------------------------------
// T-05P-05 — texto do SQL. Roda sem banco: fixa o contrato multipasso da migração (E-05P-02).
// -----------------------------------------------------------------------------------------------
test("B-LEG-M10-05p T-05P-05: SQL começa em BEGIN, termina em COMMIT, é idempotente e só concede a tenant_admin", () => {
  assert.ok(existsSync(MIGRATION), `a migração ${MIGRATION_NAME} existe`);
  const statements = executableStatements();
  assert.equal(statements[0], "BEGIN", "a primeira instrução executável é BEGIN");
  assert.equal(statements[statements.length - 1], "COMMIT", "a última instrução executável é COMMIT");

  const body = bodyStatements();
  assert.equal(body.length, 2, "o corpo tem exatamente 2 sentenças: identidade + concessão");
  assert.match(body[0], /INSERT INTO permissions\s*\(key,\s*description\)/i, "a primeira sentença cria a identidade");
  assert.match(body[0], /ON CONFLICT \(key\) DO NOTHING/, "a identidade é idempotente");
  assert.match(body[1], /INSERT INTO role_permissions/i, "há a sentença de vínculos");

  const grant = body[1];
  assert.match(grant, /ON CONFLICT \(role_id,\s*permission_id\) DO NOTHING/, "o vínculo é idempotente");
  assert.match(grant, /r\.key = 'tenant_admin'/, "o predicado concede a tenant_admin");
  // O grant não filtra por tenant_id: concede tenant_admin global E por organização (E-1).
  assert.doesNotMatch(grant, /tenant_id/, "o grant não espreme o escopo a global (alcança global E por organização)");
  for (const role of OTHER_ROLES) {
    assert.doesNotMatch(grant, new RegExp(`r\\.key\\s*=\\s*'${role}'`), `o predicado não nomeia ${role}`);
  }
  assert.doesNotMatch(grant, /r\.key\s*=\s*'platform_admin'/, "o predicado não nomeia platform_admin");
});

// -----------------------------------------------------------------------------------------------
// T-05P-06 / T-05P-07 — drill real em base própria (job backend-postgres).
// -----------------------------------------------------------------------------------------------
if (!connectionString) {
  test("B-LEG-M10-05p drill exige DATABASE_URL e permissão de CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let url = "";
  let tenantId = "";

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)));
  }

  /** Vínculos reais do banco para a chave, separados por papel e por escopo (global × organização). */
  async function dbBindings(): Promise<Record<string, { global: number; org: number }>> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.key AS role, (r.tenant_id IS NULL) AS is_global, count(*)::int AS n
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = $1
        GROUP BY r.key, r.tenant_id IS NULL`,
      KEY,
    )) as Array<{ role: string; is_global: boolean; n: number }>;
    const out: Record<string, { global: number; org: number }> = {};
    for (const row of rows) {
      const bucket = (out[row.role] ??= { global: 0, org: 0 });
      if (row.is_global) bucket.global += row.n;
      else bucket.org += row.n;
    }
    return out;
  }

  async function permissionCount(): Promise<number> {
    const rows = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM permissions WHERE key = $1`, KEY)) as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M10-05p T-05P-06: deploy real → 1 permissão; só tenant_admin global E por organização recebe; reaplicação não duplica", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${createdDatabase}`;
    url = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    db = createPrismaClient(url);

    const applied = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`, MIGRATION_NAME)) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    assert.equal(await permissionCount(), 1, "a permissão existe depois do deploy");

    // E-1: semear os papéis globais E por organização ANTES de aplicar o corpo (o deploy roda contra `roles` vazio;
    // replante aqui o corpo como produção aplicaria, para o grant não passar por vacuidade).
    tenantId = randomUUID();
    await db.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", tenantId, `m1005p-${tenantId.slice(0, 8)}`);
    for (const role of SEED_ROLES) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope)
         SELECT $1, $1, 'system'
          WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id IS NULL AND key = $1)`,
        role,
      );
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, tenant_id, name, scope)
         SELECT $1, $2::uuid, $1, 'tenant'
          WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id = $2::uuid AND key = $1)`,
        role, tenantId,
      );
    }
    // A semeadura NÃO é vazia: cada papel tem exatamente uma linha global e uma por organização.
    const seeded = (await db.$queryRawUnsafe(
      `SELECT key, (tenant_id IS NULL) AS is_global, count(*)::int AS n
         FROM roles WHERE key = ANY($1::text[])
        GROUP BY key, tenant_id IS NULL ORDER BY key`,
      [...SEED_ROLES],
    )) as Array<{ key: string; is_global: boolean; n: number }>;
    for (const role of SEED_ROLES) {
      assert.equal(seeded.filter((row) => row.key === role && row.is_global)[0]?.n, 1, `${role}: 1 linha global semeada`);
      assert.equal(seeded.filter((row) => row.key === role && !row.is_global)[0]?.n, 1, `${role}: 1 linha por organização semeada`);
    }

    await applyBody();

    let bindings = await dbBindings();
    assert.equal(bindings[GRANTED_ROLE]?.global, 1, "tenant_admin global recebe o vínculo");
    assert.equal(bindings[GRANTED_ROLE]?.org, 1, "tenant_admin da organização recebe o vínculo");
    for (const role of OTHER_ROLES) {
      assert.equal(bindings[role]?.global ?? 0, 0, `${role} global fica sem vínculo`);
      assert.equal(bindings[role]?.org ?? 0, 0, `${role} da organização fica sem vínculo`);
    }
    const platformGlobal = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM roles WHERE key = 'platform_admin' AND tenant_id IS NULL`)) as Array<{ n: number }>;
    assert.equal(platformGlobal[0]?.n, 0, "zero platform_admin global");
    assert.equal(Object.values(bindings).reduce((sum, bucket) => sum + bucket.global + bucket.org, 0), 2, "exatamente 2 vínculos no total");

    // Reaplicação preserva identidade e não duplica (idempotente).
    const before = JSON.stringify(await dbBindings());
    await applyBody();
    await applyBody();
    assert.equal(await permissionCount(), 1, "a permissão não duplica");
    assert.equal(JSON.stringify(await dbBindings()), before, "a reaplicação não duplica vínculo");
  });

  test("B-LEG-M10-05p T-05P-07: cada prefixo quebrado reverte identidade e vínculos; o corpo íntegro reaplica", async () => {
    assert.ok(db, "depende do T-05P-06");
    // Partida limpa: remove a identidade e os vínculos para testar a atomicidade do corpo.
    await db.$executeRawUnsafe(`DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE key = $1)`, KEY);
    await db.$executeRawUnsafe(`DELETE FROM permissions WHERE key = $1`, KEY);
    assert.equal(await permissionCount(), 0, "partida sem a permissão");

    const statements = bodyStatements();
    for (let count = 1; count <= statements.length; count += 1) {
      const broken = [...statements.slice(0, count), `SELECT * FROM b_leg_m10_05p_prefix_failure_${count}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))));
      assert.equal(await permissionCount(), 0, `o prefixo ${count} não deixa permissão parcial`);
      const residue = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE p.key = $1`,
        KEY,
      )) as Array<{ n: number }>;
      assert.equal(residue[0]?.n, 0, `o prefixo ${count} não deixa vínculo parcial`);
    }

    // Corpo íntegro reaplica e converge ao estado esperado.
    await applyBody();
    assert.equal(await permissionCount(), 1, "o corpo íntegro recria a identidade");
    const bindings = await dbBindings();
    assert.equal(bindings[GRANTED_ROLE]?.global, 1, "tenant_admin global reconcedido");
    assert.equal(bindings[GRANTED_ROLE]?.org, 1, "tenant_admin da organização reconcedido");
    for (const role of OTHER_ROLES) {
      assert.equal(bindings[role]?.global ?? 0, 0, `${role} global segue sem vínculo`);
      assert.equal(bindings[role]?.org ?? 0, 0, `${role} da organização segue sem vínculo`);
    }
  });
}