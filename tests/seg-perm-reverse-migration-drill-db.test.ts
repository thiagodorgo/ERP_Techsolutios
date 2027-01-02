import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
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
//   T-DB-1: migração + provisionamento duas vezes: as linhas do cenário ficam iguais às de antes menos os
//           pares retirados; finance, legacy_finance e user_permission_grants ficam idênticos.
// Sem banco: a forma do arquivo (transacional, só o DELETE nomeado, declaração SEG-PERM).
const MIGRATION_NAME = "20261220010000_seg_perm_reverse_platform_admins";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WITHDRAWN_ROLES = ["platform_admin", "super_admin"];

// Asserções de igualdade só sobre o CENÁRIO próprio (papéis por organização de um tenant descartável): a base
// da CI é compartilhada por suítes paralelas, e outras (ex.: leg-m04-03b-reverse-key-db, que reaplica a 03b)
// mexem nas linhas GLOBAIS ao mesmo tempo. O predicado da migração não filtra organização, então o cenário
// por organização exerce o mesmo DELETE que as linhas globais.
const CAPTURE_SQL = (tenantId: string) => `
  SELECT rp.role_id::text AS role_id, rp.permission_id::text AS permission_id
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
   WHERE p.key = 'financial_entries:reverse' AND r.key IN ('super_admin','platform_admin') AND r.tenant_id = '${tenantId}'
   ORDER BY 1, 2`;

const SCENARIO_ROWS_SQL = (tenantId: string) => `
  SELECT r.key, p.key AS permission
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
   WHERE r.tenant_id = '${tenantId}'
   ORDER BY 1, 2`;

// Concessões individuais do cenário (a migração não toca user_permission_grants). Escopo da organização
// descartável: outras suítes -db apagam as próprias concessões em paralelo no banco da CI.
const GRANT_IDS_SQL = (tenantId: string) =>
  `SELECT g.id::text AS id FROM user_permission_grants g WHERE g.tenant_id = '${tenantId}' ORDER BY 1`;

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
  test("T-DB-2 e T-DB-1: só super/platform perdem reverse, 2ª execução remove 0, rollback exato, provisionamento não devolve", async (t) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const tenantId = randomUUID();
    const sql = await readFile(MIGRATION_URL, "utf8");
    try {
      // Cenário: papéis POR ORGANIZAÇÃO com as chaves admin e não-admin, todos com reverse e update
      // (o estado anterior à migração).
      // Cenário montado e capturado numa transação só: outra suíte que reaplica a retirada em paralelo não
      // apaga um par entre a inserção e a captura.
      const userId = randomUUID();
      const { scenarioBefore, captured } = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe(`INSERT INTO tenants (id,name,slug) VALUES ('${tenantId}','SEG-PERM drill','segperm-drill-${tenantId}')`);
        await tx.$executeRawUnsafe(
          `INSERT INTO users (id,tenant_id,name,email) VALUES ('${userId}','${tenantId}','SEG-PERM drill','segperm-drill-${tenantId}@example.invalid')`,
        );
        for (const key of ["super_admin", "platform_admin", "tenant_admin", "finance", "legacy_finance"]) {
          const roleId = randomUUID();
          await tx.$executeRawUnsafe(
            `INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${roleId}','${tenantId}','${key}','drill ${key}','tenant')`,
          );
          await tx.$executeRawUnsafe(`
            INSERT INTO role_permissions (role_id, permission_id)
            SELECT '${roleId}', id FROM permissions WHERE key IN ('financial_entries:reverse','financial_entries:update','financial_entries:read')`);
        }
        await tx.$executeRawUnsafe(`
          INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by)
          SELECT '${tenantId}'::uuid,'${userId}'::uuid,id,'allow',now()+interval '1 day','SEG-PERM drill allow','${userId}'::uuid,'${userId}'::uuid
            FROM permissions WHERE key='financial_entries:reverse'
          UNION ALL
          SELECT '${tenantId}'::uuid,'${userId}'::uuid,id,'deny',NULL::timestamptz,'SEG-PERM drill deny','${userId}'::uuid,'${userId}'::uuid
            FROM permissions WHERE key='financial_entries:update'`);
        return {
          scenarioBefore: await tx.$queryRawUnsafe<Array<{ key: string; permission: string }>>(SCENARIO_ROWS_SQL(tenantId)),
          captured: await tx.$queryRawUnsafe<Array<{ role_id: string; permission_id: string }>>(CAPTURE_SQL(tenantId)),
        };
      });
      assert.equal(captured.length, 2, "um par por organização para super_admin e um para platform_admin");
      const grantIdsBefore = (await db.$queryRawUnsafe<Array<{ id: string }>>(GRANT_IDS_SQL(tenantId))).map((row) => row.id);
      assert.equal(grantIdsBefore.length, 2, "as duas concessões individuais do cenário");
      const expectedAfter = scenarioBefore.filter(
        (row) => !(row.permission === "financial_entries:reverse" && WITHDRAWN_ROLES.includes(row.key)),
      );

      await t.test("T-DB-2: só os pares super/platform somem; o resto do cenário fica igual", async () => {
        await db.$executeRawUnsafe(sql);
        assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL(tenantId)), [], "nenhum super/platform com reverse");
        assert.deepEqual(await db.$queryRawUnsafe(SCENARIO_ROWS_SQL(tenantId)), expectedAfter, "tenant_admin, finance, legacy_finance e update preservados");
        const grantIdsAfter = new Set((await db.$queryRawUnsafe<Array<{ id: string }>>(GRANT_IDS_SQL(tenantId))).map((row) => row.id));
        assert.deepEqual(grantIdsBefore.filter((id) => !grantIdsAfter.has(id)), [], "nenhuma concessão individual apagada");
      });

      await t.test("T-DB-2: a 2ª execução remove 0", async () => {
        assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL(tenantId)), [], "nada a remover antes da 2ª execução");
        await db.$executeRawUnsafe(sql);
        assert.deepEqual(await db.$queryRawUnsafe(SCENARIO_ROWS_SQL(tenantId)), expectedAfter);
      });

      await t.test("T-DB-2: o rollback pelos pares capturados restaura exatamente", async () => {
        for (const pair of captured) {
          await db.$executeRawUnsafe(
            `INSERT INTO role_permissions (role_id, permission_id) VALUES ('${pair.role_id}','${pair.permission_id}') ON CONFLICT (role_id, permission_id) DO NOTHING`,
          );
        }
        assert.deepEqual(await db.$queryRawUnsafe(CAPTURE_SQL(tenantId)), captured, "nem mais nem menos que os pares capturados");
        assert.deepEqual(await db.$queryRawUnsafe(SCENARIO_ROWS_SQL(tenantId)), scenarioBefore);
      });

      await t.test("T-DB-1: migração + provisionamento duas vezes; o provisionamento não devolve nem apaga", async () => {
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
        assert.deepEqual(await db.$queryRawUnsafe(SCENARIO_ROWS_SQL(tenantId)), expectedAfter, "papéis por organização intocados pelo provisionamento");
        const globalReverse = await db.$queryRawUnsafe<Array<{ key: string }>>(`
          SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
           WHERE r.tenant_id IS NULL AND p.key = 'financial_entries:reverse' AND r.key IN ('tenant_admin','finance','legacy_finance')
           ORDER BY 1`);
        assert.deepEqual(globalReverse.map((row) => row.key), ["finance", "legacy_finance", "tenant_admin"], "globais não-retirados seguem com reverse");
        const grantIdsAfter = new Set((await db.$queryRawUnsafe<Array<{ id: string }>>(GRANT_IDS_SQL(tenantId))).map((row) => row.id));
        assert.deepEqual(grantIdsBefore.filter((id) => !grantIdsAfter.has(id)), [], "nenhuma concessão individual apagada");
      });
    } finally {
      await db.$executeRawUnsafe(`DELETE FROM user_permission_grants WHERE tenant_id='${tenantId}'`);
      await db.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id='${tenantId}')`);
      await db.$executeRawUnsafe(`DELETE FROM roles WHERE tenant_id='${tenantId}'`);
      await db.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id='${tenantId}'`);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id='${tenantId}'`);
      await db.$disconnect();
    }
  });
}
