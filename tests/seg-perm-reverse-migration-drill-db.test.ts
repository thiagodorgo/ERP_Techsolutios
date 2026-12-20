import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-SEG-PERM-NOVA-BLOQUEADA (F1, R7.5/R7.6) — drill da migração corretiva que retira
// `financial_entries:reverse` de super_admin e platform_admin (decisoes-dono.md:1206).
//   T-DB-2: só os pares super/platform somem (global e por organização); a 2ª execução remove 0;
//           o rollback pelos pares capturados restaura exatamente.
//   T-DB-1: migração + provisionamento duas vezes: as linhas de admin ficam iguais às de antes menos os
//           pares retirados; finance, legacy_finance e user_permission_grants ficam idênticos.
// Sem banco: a forma do arquivo (transacional, só o DELETE nomeado, declaração SEG-PERM).
const MIGRATION_NAME = "20261220010000_seg_perm_reverse_platform_admins";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WITHDRAWN_ROLES = ["platform_admin", "super_admin"];

const CAPTURE_SQL = `
  SELECT rp.role_id::text AS role_id, rp.permission_id::text AS permission_id
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.key = 'financial_entries:reverse' AND r.key IN ('super_admin','platform_admin')
   ORDER BY 1, 2`;

const OTHER_REVERSE_SQL = `
  SELECT r.id::text AS role_id, r.key, coalesce(r.tenant_id::text, '') AS tenant_id
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.key = 'financial_entries:reverse' AND r.key NOT IN ('super_admin','platform_admin')
   ORDER BY 1`;

const GRANTS_SQL = `
  SELECT g.id::text AS id, g.effect, p.key, coalesce(g.revoked_at::text, '') AS revoked_at
    FROM user_permission_grants g JOIN permissions p ON p.id = g.permission_id
   ORDER BY 1`;

const ADMIN_ROWS_SQL = `
  SELECT r.id::text AS role_id, p.key
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
   WHERE r.key IN ('super_admin','platform_admin','tenant_admin','finance','legacy_finance')
   ORDER BY 1, 2`;

test("T-DB-2 (forma): migração transacional, DELETE único e nomeado, declaração SEG-PERM", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /\nBEGIN;\n/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  assert.match(sql, /\nSET LOCAL row_security = off;\n/);
  assert.match(sql, /-- SEG-PERM: admin revogado decisoes-dono\.md:1206\n/);
  const body = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  assert.equal((body.match(/\bDELETE\b/gi) ?? []).length, 1, "um DELETE só");
  assert.doesNotMatch(body, /\b(?:DROP|TRUNCATE|INSERT|UPDATE|ALTER|CREATE)\b/i);
  assert.match(body, /p\.key = 'financial_entries:reverse'/);
  const named = [...body.slice(body.indexOf("r.key IN (")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(named, WITHDRAWN_ROLES, "papéis nomeados no predicado");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-DB-1/T-DB-2 exigem DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("T-DB-2: só super/platform perdem reverse (global e por organização), 2ª execução remove 0, rollback exato", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const tenantId = randomUUID();
    const sql = await readFile(MIGRATION_URL, "utf8");
    try {
      // Cenário: papéis POR ORGANIZAÇÃO com as chaves admin e não-admin, todos com reverse e update;
      // e os globais super/platform com reverse (o estado anterior à migração).
      await db.$executeRawUnsafe(`INSERT INTO tenants (id,name,slug) VALUES ('${tenantId}','SEG-PERM drill','segperm-drill-${tenantId}')`);
      const roleIds: Record<string, string> = {};
      for (const key of ["super_admin", "platform_admin", "tenant_admin", "finance"]) {
        roleIds[key] = randomUUID();
        await db.$executeRawUnsafe(
          `INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${roleIds[key]}','${tenantId}','${key}','drill ${key}','tenant')`,
        );
        await db.$executeRawUnsafe(`
          INSERT INTO role_permissions (role_id, permission_id)
          SELECT '${roleIds[key]}', id FROM permissions WHERE key IN ('financial_entries:reverse','financial_entries:update')
          ON CONFLICT (role_id, permission_id) DO NOTHING`);
      }
      await db.$executeRawUnsafe(`
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = 'financial_entries:reverse'
         WHERE r.tenant_id IS NULL AND r.key IN ('super_admin','platform_admin')
        ON CONFLICT (role_id, permission_id) DO NOTHING`);

      const captured = await db.$queryRawUnsafe<Array<{ role_id: string; permission_id: string }>>(CAPTURE_SQL);
      assert.ok(captured.some((pair) => pair.role_id === roleIds.super_admin), "par por organização do super_admin capturado");
      assert.ok(captured.some((pair) => pair.role_id === roleIds.platform_admin), "par por organização do platform_admin capturado");
      const othersBefore = await db.$queryRawUnsafe(OTHER_REVERSE_SQL);
      const grantsBefore = await db.$queryRawUnsafe(GRANTS_SQL);
      const updateBefore = await db.$queryRawUnsafe(
        `SELECT rp.role_id::text AS role_id FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key='financial_entries:update' ORDER BY 1`,
      );

      await db.$executeRawUnsafe(sql);
      assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL), [], "nenhum super/platform com reverse depois da migração");
      assert.deepEqual(await db.$queryRawUnsafe(OTHER_REVERSE_SQL), othersBefore, "tenant_admin, finance e demais preservados");
      assert.deepEqual(await db.$queryRawUnsafe(GRANTS_SQL), grantsBefore, "user_permission_grants intocado");
      assert.deepEqual(
        await db.$queryRawUnsafe(
          `SELECT rp.role_id::text AS role_id FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.key='financial_entries:update' ORDER BY 1`,
        ),
        updateBefore,
        "update intocado em todo papel",
      );

      // 2ª execução: nada a remover.
      const secondCapture = await db.$queryRawUnsafe(CAPTURE_SQL);
      await db.$executeRawUnsafe(sql);
      assert.deepEqual(secondCapture, [], "a 2ª execução encontra 0 pares");
      assert.deepEqual(await db.$queryRawUnsafe(OTHER_REVERSE_SQL), othersBefore);

      // Rollback operacional: reinserir SOMENTE os pares capturados restaura exatamente.
      for (const pair of captured) {
        await db.$executeRawUnsafe(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES ('${pair.role_id}','${pair.permission_id}') ON CONFLICT (role_id, permission_id) DO NOTHING`,
        );
      }
      assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL), captured, "rollback restaura os pares capturados, nem mais nem menos");
      assert.deepEqual(await db.$queryRawUnsafe(OTHER_REVERSE_SQL), othersBefore);
    } finally {
      // Deixa o banco no estado-alvo e remove o cenário.
      await db.$executeRawUnsafe(sql);
      await db.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id='${tenantId}')`);
      await db.$executeRawUnsafe(`DELETE FROM roles WHERE tenant_id='${tenantId}'`);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id='${tenantId}'`);
      await db.$disconnect();
    }
  });

  test("T-DB-1: migração + provisionamento duas vezes = admin antes menos os pares retirados; demais idênticos", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const sql = await readFile(MIGRATION_URL, "utf8");
    try {
      // Estado anterior à migração nos globais: super/platform com reverse.
      await db.$executeRawUnsafe(`
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = 'financial_entries:reverse'
         WHERE r.tenant_id IS NULL AND r.key IN ('super_admin','platform_admin')
        ON CONFLICT (role_id, permission_id) DO NOTHING`);
      const adminBefore = await db.$queryRawUnsafe<Array<{ role_id: string; key: string }>>(ADMIN_ROWS_SQL);
      const captured = await db.$queryRawUnsafe<Array<{ role_id: string; permission_id: string }>>(CAPTURE_SQL);
      const capturedRoles = new Set(captured.map((pair) => pair.role_id));
      const grantsBefore = await db.$queryRawUnsafe(GRANTS_SQL);

      await db.$executeRawUnsafe(sql);
      for (let run = 1; run <= 2; run += 1) {
        const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
          cwd: REPO_ROOT,
          env: { ...process.env, DATABASE_URL: connectionString, LOG_LEVEL: "silent" },
          encoding: "utf8",
          timeout: 300_000,
        });
        assert.equal(result.status, 0, `provision-rbac execução ${run}: ${result.stderr?.slice(-2000)}`);
      }

      const adminAfter = await db.$queryRawUnsafe<Array<{ role_id: string; key: string }>>(ADMIN_ROWS_SQL);
      const expected = adminBefore.filter((row) => !(row.key === "financial_entries:reverse" && capturedRoles.has(row.role_id)));
      // O provisionamento é aditivo: pode completar chaves do catálogo que faltavam; nunca recoloca reverse.
      const afterSet = new Set(adminAfter.map((row) => `${row.role_id}|${row.key}`));
      for (const row of expected) assert.ok(afterSet.has(`${row.role_id}|${row.key}`), `linha preservada ${row.key}`);
      assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL), [], "o provisionamento não recoloca reverse em super/platform");
      const reverseAfter = adminAfter.filter((row) => row.key === "financial_entries:reverse").map((row) => row.role_id).sort();
      const reverseExpected = expected.filter((row) => row.key === "financial_entries:reverse").map((row) => row.role_id).sort();
      assert.deepEqual(reverseAfter, reverseExpected, "tenant_admin, finance e legacy_finance seguem com reverse");
      assert.deepEqual(await db.$queryRawUnsafe(GRANTS_SQL), grantsBefore, "user_permission_grants idêntico");
    } finally {
      await db.$disconnect();
    }
  });
}
