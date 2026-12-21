import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
const migrationUrl = new URL("../prisma/migrations/20261211100000_m04_03b_financial_entries_reverse/migration.sql", import.meta.url);
const withdrawalUrl = new URL("../prisma/migrations/20261220010000_seg_perm_reverse_platform_admins/migration.sql", import.meta.url);

if (!connectionString) {
  test("T7 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("T7: migração é transacional, idempotente e preserva todos os indexdef de financial_entries", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { ensurePermission } = await import("./helpers/db-permissions.js");
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const db = createPrismaClient(connectionString);
    let restrictedRole: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    try {
      await ensurePermission(db, "financial_entries:update");
      const sql = await readFile(migrationUrl, "utf8");
      assert.match(sql, /^BEGIN;/m);
      assert.match(sql, /SET LOCAL row_security = off;/);
      assert.match(sql, /COMMIT;/);
      assert.doesNotMatch(sql, /DROP\s+INDEX/i);
      const tenantId = randomUUID();
      const roleId = randomUUID();
      const actorIds = Array.from({ length: 5 }, () => randomUUID());
      // P-FLAKY-T7-LEG-M04-03B (causa: poluição commitada entre suítes): o fixture abaixo era COMMITADO via
      // Prisma antes do drill. Nessa janela commitada, o T6 (leg-m04-03b-reverse-key-db), que roda em
      // paralelo no mesmo banco no job backend-postgres, re-executa a 03b + retirada COM COMMIT, e as
      // varreduras GLOBAIS (4)/(5) da migração copiavam as linhas deste tenant para
      // financial_entries:reverse entre o setup e a checagem de resíduo — resíduo de 1 role_permission
      // + 3 grants (atores allow-ativo, deny-ativo e futuro) = o `4 !== 0` intermitente. O fixture agora
      // entra DENTRO da transação BEGIN…ROLLBACK do replay (setupSql abaixo): nunca é commitado, logo
      // nunca fica visível a nenhuma sessão concorrente, e o resíduo volta a ser determinístico.
      const setupSql = `
        INSERT INTO tenants (id,name,slug) VALUES ('${tenantId}','T7','t7-${tenantId}');
        INSERT INTO users (id,tenant_id,name,email) VALUES
          ('${actorIds[0]}','${tenantId}','Ativo allow','a-${tenantId}@example.invalid'),
          ('${actorIds[1]}','${tenantId}','Ativo deny','d-${tenantId}@example.invalid'),
          ('${actorIds[2]}','${tenantId}','Revogado','r-${tenantId}@example.invalid'),
          ('${actorIds[3]}','${tenantId}','Expirado','e-${tenantId}@example.invalid'),
          ('${actorIds[4]}','${tenantId}','Futuro','f-${tenantId}@example.invalid');
        INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${roleId}','${tenantId}','t7-${roleId}','T7 próprio','tenant');
        INSERT INTO role_permissions (role_id,permission_id)
          SELECT '${roleId}',id FROM permissions WHERE key='financial_entries:update';
        INSERT INTO user_permission_grants
          (tenant_id,user_id,permission_id,effect,starts_at,expires_at,revoked_at,reason,created_by,updated_by)
        SELECT '${tenantId}'::uuid,'${actorIds[0]}'::uuid,id,'allow',now()-interval '1 day',now()+interval '1 day',NULL::timestamptz,'ativo allow','${actorIds[0]}'::uuid,'${actorIds[0]}'::uuid FROM permissions WHERE key='financial_entries:update'
        UNION ALL SELECT '${tenantId}','${actorIds[1]}',id,'deny',now()-interval '1 day',now()+interval '1 day',NULL::timestamptz,'ativo deny','${actorIds[1]}','${actorIds[1]}' FROM permissions WHERE key='financial_entries:update'
        UNION ALL SELECT '${tenantId}','${actorIds[2]}',id,'allow',now()-interval '2 day',now()+interval '1 day',now()-interval '1 day','revogado','${actorIds[2]}','${actorIds[2]}' FROM permissions WHERE key='financial_entries:update'
        UNION ALL SELECT '${tenantId}','${actorIds[3]}',id,'allow',now()-interval '2 day',now()-interval '1 day',NULL::timestamptz,'expirado','${actorIds[3]}','${actorIds[3]}' FROM permissions WHERE key='financial_entries:update'
        UNION ALL SELECT '${tenantId}','${actorIds[4]}',id,'allow',now()+interval '1 day',now()+interval '2 day',NULL::timestamptz,'futuro','${actorIds[4]}','${actorIds[4]}' FROM permissions WHERE key='financial_entries:update';
      `;
      const before = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
        "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='financial_entries' ORDER BY indexname",
      );
      // Trem 20/12 (união #993 × #979): o replay do B-J4 (BEGIN/ROLLBACK, sem resíduo) leva junto, em ordem, a
      // retirada posterior do B-SEG-PERM (20261220010000), como no histórico. Nada é confirmado no banco compartilhado.
      const withdrawalSql = await readFile(withdrawalUrl, "utf8");
      const withdrawalBody = withdrawalSql.slice(withdrawalSql.indexOf("BEGIN;") + "BEGIN;".length, withdrawalSql.lastIndexOf("COMMIT;"));
      const commitAt = sql.lastIndexOf("COMMIT;");
      assert.ok(commitAt > 0 && withdrawalBody.includes("DELETE FROM role_permissions"), "replay em ordem: 03b + retirada numa transação");
      const orderedSql = `${sql.slice(0, commitAt)}${withdrawalBody}\n${sql.slice(commitAt)}`;
      const replaySql = orderedSql
        .split("\n")
        .filter((line) => {
          const trimmed = line.trim();
          return trimmed !== "" && trimmed.toLowerCase() !== "begin;" && trimmed.toLowerCase() !== "commit;";
        })
        .join("\n");
      const raw = new Client({ connectionString });
      await raw.connect();
      const attemptReplay = async () => {
        await raw.query("BEGIN");
        try {
          // Fixture DENTRO da transação do drill (nunca commitado) — ver comentário no setupSql.
          // No retry pós-ROLLBACK as linhas da tentativa anterior já não existem: sem conflito de PK.
          await raw.query(setupSql);
          await raw.query(replaySql);
          const roleCopies = await raw.query<{ permission_key: string }>(`
            SELECT p.key AS permission_key FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
            WHERE rp.role_id='${roleId}' ORDER BY p.key`);
          assert.deepEqual(roleCopies.rows.map((row) => row.permission_key).filter((key) => key.startsWith("financial_entries:")), ["financial_entries:reverse", "financial_entries:update"]);
          const copied = await raw.query<{ user_id: string; effect: string; reason: string }>(`
            SELECT g.user_id::text,g.effect,g.reason FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id
            WHERE g.tenant_id='${tenantId}' AND p.key='financial_entries:reverse' ORDER BY g.user_id::text`);
          assert.deepEqual(new Set(copied.rows.map((row) => row.user_id)), new Set([actorIds[0], actorIds[1], actorIds[4]]));
          assert.equal(copied.rows.find((row) => row.user_id === actorIds[0])?.effect, "allow");
          assert.equal(copied.rows.find((row) => row.user_id === actorIds[1])?.effect, "deny");
          assert.equal(copied.rows.every((row) => row.reason.startsWith("[B-LEG-M04-03b: copiada de financial_entries:update] ")), true);
          const countsBeforeReplay = { roles: roleCopies.rows.length, grants: copied.rows.length };
          await raw.query(replaySql);
          const countsAfterReplay = await raw.query<{ roles: number; grants: number }>(`
            SELECT
              (SELECT count(*)::int FROM role_permissions WHERE role_id='${roleId}') AS roles,
              (SELECT count(*)::int FROM user_permission_grants WHERE tenant_id='${tenantId}' AND permission_id=(SELECT id FROM permissions WHERE key='financial_entries:reverse')) AS grants`);
          assert.deepEqual(countsAfterReplay.rows[0], countsBeforeReplay);
        } finally {
          await raw.query("ROLLBACK").catch(() => {});
        }
      };
      const sqlstate = (err: unknown): string => {
        if (typeof err === "object" && err !== null && "code" in err) {
          return String((err as { code?: unknown }).code ?? "");
        }
        return "";
      };
      // Mesma exposição de FK do T6: as declarações (4)/(5) da migração legada são varreduras GLOBAIS
      // e podem perder a corrida (23503) com a limpeza de outro teste concorrente.
      try {
        for (let attempt = 1; ; attempt++) {
          try {
            await attemptReplay();
            break;
          } catch (err) {
            const code = sqlstate(err);
            if ((code === "23503" || code === "40001") && attempt < 3) {
              await new Promise((resolve) => setTimeout(resolve, 125 * attempt));
              continue;
            }
            throw err;
          }
        }
      } finally {
        await raw.end();
      }
      const residue = await db.$queryRawUnsafe<{ n: number }>(`
        SELECT
          (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id='${tenantId}' AND p.key='financial_entries:reverse')
          + (SELECT count(*)::int FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE g.tenant_id='${tenantId}' AND p.key='financial_entries:reverse') AS n`);
      assert.equal(residue[0]?.n, 0, "ROLLBACK não pode deixar resíduo de reverse do tenant do drill");
      const after = await db.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
        "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='financial_entries' ORDER BY indexname",
      );
      assert.deepEqual(after, before);

      restrictedRole = await createEphemeralRole(db, connectionString);
      const applicationRole = await db.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        `SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname='${restrictedRole.roleName}'`,
      );
      assert.deepEqual(applicationRole, [{ rolsuper: false, rolbypassrls: false }]);
      const probeKey = `financial_entries:reverse_probe_${tenantId.replaceAll("-", "")}`;
      const probeSql = sql.replaceAll("financial_entries:reverse", probeKey);
      const restricted = new Client({ connectionString });
      await restricted.connect();
      try {
        await restricted.query(`SET ROLE "${restrictedRole.roleName}"`);
        await assert.rejects(() => restricted.query(probeSql));
        await restricted.query("ROLLBACK");
        await restricted.query("RESET ROLE");
      } finally {
        await restricted.end();
      }
      const probe = await db.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::int AS count FROM permissions WHERE key='${probeKey}'`);
      assert.equal(probe[0]?.count, 0, "a resposta de erro precisa reverter a inserção inicial da transação");
    } finally {
      await restrictedRole?.drop();
      await db.$disconnect();
    }
  });
}
