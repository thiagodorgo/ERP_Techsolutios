import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import type { FinancialEntryActorContext } from "../src/modules/financial-entries/financial-entry.types.js";

const connectionString = process.env.DATABASE_URL;
const migrationUrl = new URL(
  "../prisma/migrations/20261211100000_m04_03b_financial_entries_reverse/migration.sql",
  import.meta.url,
);

if (!connectionString) {
  test("T6 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para a prova persistente." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T6: a migração conserva perfis próprios e ajustes individuais vigentes", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa o modo prisma antes dos imports; em memory a baixa não acha a conta gravada no banco");
    const { ensurePermission } = await import("./helpers/db-permissions.js");
    const db = createPrismaClient(connectionString);
    try {
      await ensurePermission(db, "financial_entries:update");
      if (process.env.RBAC_DB_PARITY === "1") {
        const rows = await db.$queryRawUnsafe<Array<{ update_count: number; reverse_count: number; super_admin_reverse: number }>>(`
          SELECT
            (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id IS NULL AND p.key='financial_entries:update') AS update_count,
            (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id IS NULL AND p.key='financial_entries:reverse') AS reverse_count,
            (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id IS NULL AND r.key='super_admin' AND p.key='financial_entries:reverse') AS super_admin_reverse`);
        assert.equal(rows[0]?.super_admin_reverse, 0, "B-J4: super_admin global não pode ter reverse (born-block + migração DELETE)");
        assert.equal(rows[0]?.reverse_count, rows[0]!.update_count - 1, "B-J4: só a concessão global do super_admin é revogada");
      }
      const persistedTenant = randomUUID();
      const deniedUser = randomUUID();
      const allowedUser = randomUUID();
      const persistedRole = randomUUID();
      await db.$executeRawUnsafe(`
        INSERT INTO tenants (id,name,slug) VALUES ('${persistedTenant}','T6 persistente','t6-${persistedTenant}');
        INSERT INTO users (id,tenant_id,name,email) VALUES
          ('${deniedUser}','${persistedTenant}','T6 negado','t6-deny-${persistedTenant}@example.invalid'),
          ('${allowedUser}','${persistedTenant}','T6 permitido','t6-allow-${persistedTenant}@example.invalid');
        INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ('${persistedRole}','${persistedTenant}','t6-${persistedRole}','T6','tenant');
        INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ('${persistedTenant}','${deniedUser}','${persistedRole}');
        INSERT INTO role_permissions (role_id,permission_id)
          SELECT '${persistedRole}',id FROM permissions WHERE key='financial_entries:update';
        INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by)
          SELECT '${persistedTenant}'::uuid,'${deniedUser}'::uuid,id,'deny',NULL::timestamptz,'T6 negação vigente','${deniedUser}'::uuid,'${deniedUser}'::uuid
          FROM permissions WHERE key='financial_entries:update'
          UNION ALL
          SELECT '${persistedTenant}','${allowedUser}',id,'allow',now()+interval '1 day','T6 concessão vigente','${allowedUser}','${allowedUser}'
          FROM permissions WHERE key='financial_entries:update';
      `);
      const migrationSql = await readFile(migrationUrl, "utf8");
      const replaySql = migrationSql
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
          await raw.query(replaySql);
          const expected = await raw.query<{ n: number }>(`
            SELECT count(*)::int AS n FROM role_permissions rp
            JOIN roles r ON r.id=rp.role_id
            JOIN permissions p ON p.id=rp.permission_id
            WHERE r.id='${persistedRole}' AND p.key='financial_entries:reverse'`);
          assert.equal(expected.rows[0]?.n, 1, "a migração concede reverse ao papel próprio que já tinha update");
          const individual = await raw.query<{ missing: number }>(`
            SELECT count(*)::int AS missing FROM user_permission_grants old
            JOIN permissions op ON op.id=old.permission_id AND op.key='financial_entries:update'
            WHERE old.tenant_id='${persistedTenant}' AND old.revoked_at IS NULL
              AND (old.expires_at IS NULL OR old.expires_at > now())
              AND NOT EXISTS (SELECT 1 FROM user_permission_grants fresh JOIN permissions np ON np.id=fresh.permission_id
                WHERE fresh.tenant_id=old.tenant_id AND fresh.user_id=old.user_id AND fresh.effect=old.effect
                  AND np.key='financial_entries:reverse')`);
          assert.equal(individual.rows[0]?.missing, 0, "todo ajuste individual vigente de update ganha equivalente de reverse");
          const deny = await raw.query<{ n: number }>(`
            SELECT count(*)::int AS n FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id
            WHERE g.tenant_id='${persistedTenant}' AND g.user_id='${deniedUser}' AND g.effect='deny' AND p.key='financial_entries:reverse'`);
          assert.equal(deny.rows[0]?.n, 1, "negação individual é copiada para reverse");
          const allow = await raw.query<{ n: number }>(`
            SELECT count(*)::int AS n FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id
            WHERE g.tenant_id='${persistedTenant}' AND g.user_id='${allowedUser}' AND g.effect='allow' AND p.key='financial_entries:reverse'`);
          assert.equal(allow.rows[0]?.n, 1, "concessão individual é copiada para reverse");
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
      // Replay verbatim da SQL 03b dentro de BEGIN/ROLLBACK. As declarações (4)/(5) da migração
      // legada varrem role_permissions/user_permission_grants sem WHERE por papel/tenant, então podem
      // enxergar uma linha de OUTRO teste e perder a corrida de FK (23503) quando o teste que a criou
      // apaga a linha entre a varredura e a checagem de FK. Recupera-se com reexecução limitada.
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
          (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.tenant_id='${persistedTenant}' AND p.key='financial_entries:reverse')
          + (SELECT count(*)::int FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE g.tenant_id='${persistedTenant}' AND p.key='financial_entries:reverse') AS n`);
      assert.equal(residue[0]?.n, 0, "ROLLBACK não pode deixar resíduo de reverse do tenant persistido");

      const { createDefaultFinancialEntryService } = await import("../src/modules/financial-entries/financial-entry.service.js");
      const tenantA = randomUUID();
      const tenantB = randomUUID();
      const ownerUserId = randomUUID();
      const outsiderUserId = randomUUID();
      const owner: FinancialEntryActorContext = {
        tenantId: tenantA,
        userId: ownerUserId,
        roles: ["finance"],
        permissions: ["financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_titles:read", "financial_titles:create", "financial_receivables:read"],
      };
      const outsider: FinancialEntryActorContext = { ...owner, tenantId: tenantB, userId: outsiderUserId, deniedPermissions: ["financial_receivables:read"] };
      await db.tenant.createMany({ data: [
        { id: tenantA, name: "T6 tenant A", slug: `t6-a-${tenantA}` },
        { id: tenantB, name: "T6 tenant B", slug: `t6-b-${tenantB}` },
      ] });
      await db.user.createMany({ data: [
        { id: ownerUserId, tenant_id: tenantA, name: "T6 owner", email: `t6-owner-${tenantA}@example.invalid` },
        { id: outsiderUserId, tenant_id: tenantB, name: "T6 outsider", email: `t6-outsider-${tenantB}@example.invalid` },
      ] });
      const account = await db.financialAccount.create({ data: { tenant_id: tenantA, name: "T6", kind: "cash", currency: "BRL", is_active: true } });
      const outsiderAccount = await db.financialAccount.create({ data: { tenant_id: tenantB, name: "T6 outro tenant", kind: "cash", currency: "BRL", is_active: true } });
      const title = await db.financialTitle.create({ data: {
        tenant_id: tenantA,
        direction: "receivable",
        party_type: "customer",
        party_name: "T6",
        amount: 10,
        currency: "BRL",
        issue_date: new Date("2027-01-01T12:00:00.000Z"),
        due_date: new Date("2027-01-10T12:00:00.000Z"),
        paid_amount: 0,
        status: "open",
        competencia: "2027-01",
      } });
      const entries = await createDefaultFinancialEntryService();
      const payment = await entries.payTitle(owner, title.id, { amount: 10, account_id: account.id, payment_method: "pix", occurred_at: "2027-01-05T12:00:00.000Z" });
      for (const { label, operation } of [
        { label: "estorno", operation: () => entries.reverse(outsider, payment.id) },
        { label: "baixa", operation: () => entries.payTitle(outsider, title.id, { amount: 1, account_id: outsiderAccount.id, payment_method: "pix" }) },
      ]) {
        await assert.rejects(operation, (error: unknown) => {
          assert.equal((error as { statusCode?: number }).statusCode, 404, `${label}: 404 da organização precisa preceder o 403 de lado`);
          return true;
        });
      }
    } finally {
      await db.$disconnect();
    }
  });
}
