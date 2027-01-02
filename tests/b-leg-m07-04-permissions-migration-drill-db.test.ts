import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;
const MIGRATION = path.resolve("prisma/migrations/20261218160000_fiscal_action_permissions/migration.sql");
const ROLES = ["super_admin", "platform_admin", "tenant_admin", "legacy_complement_manage_fiscal_documents"] as const;
const KEYS = ["fiscal_documents:refresh", "fiscal_documents:cancel", "fiscal_documents:archive_rejected"] as const;

function sql(): string { return readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n"); }
function bodyStatements(): string[] {
  return sql().split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test("T-28 drill de permissões fiscais exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-28 migração cria duas identidades, revoga quatro pares e preserva grants pessoais", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const db = createPrismaClient(connectionString);
    const rollback = Symbol("rollback");
    try {
      await assert.rejects(db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        assert.match(sql(), /^BEGIN;/m);
        assert.match(sql(), /^COMMIT;/m);
        assert.deepEqual([...sql().split("COMMIT;")[0]!.matchAll(/\('fiscal_documents:(refresh|archive_rejected)'/g)].map((match) => match[1]).sort(),
          ["archive_rejected", "refresh"]);
        assert.match(sql(), /r\.key IN \([\s\S]*'super_admin'[\s\S]*'platform_admin'[\s\S]*'tenant_admin'[\s\S]*'legacy_complement_manage_fiscal_documents'[\s\S]*\)/);
        assert.match(sql(), /p\.key = 'fiscal_documents:cancel'/);
        assert.doesNotMatch(sql(), /DELETE FROM\s+(user_permission_grants|audit_logs|fiscal_documents)/i);

        for (const role of ROLES) {
          await tx.$executeRawUnsafe(`INSERT INTO roles (key,name,scope) SELECT $1,$1,'system'
            WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key=$1 AND tenant_id IS NULL)`, role);
        }
        for (const key of KEYS) {
          await tx.$executeRawUnsafe(`INSERT INTO permissions(key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING`, key);
        }
        await tx.$executeRawUnsafe(`INSERT INTO role_permissions(role_id,permission_id)
          SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
          WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key='fiscal_documents:cancel'
          ON CONFLICT DO NOTHING`, [...ROLES]);

        const tenant = await tx.tenant.create({ data: { name: "Fiscal action drill", slug: `fiscal-action-${randomUUID()}` } });
        const user = await tx.user.create({ data: { tenant_id: tenant.id, name: "Grant pessoal", email: `${randomUUID()}@example.invalid`, status: "active" } });
        const cancel = await tx.permission.findUniqueOrThrow({ where: { key: "fiscal_documents:cancel" } });
        const personal = await tx.userPermissionGrant.create({ data: { tenant_id: tenant.id, user_id: user.id,
          permission_id: cancel.id, effect: "allow", reason: "T-28 preserva concessão pessoal",
          expires_at: new Date(Date.now() + 3_600_000),
          created_by: user.id, updated_by: user.id } });

        const pairs = async () => (await tx.$queryRawUnsafe<Array<{ role: string }>>(`SELECT r.key AS role
          FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
          WHERE r.tenant_id IS NULL AND r.key = ANY($1::text[]) AND p.key='fiscal_documents:cancel' ORDER BY r.key`, [...ROLES]))
          .map((row) => row.role);
        assert.deepEqual(await pairs(), [...ROLES].sort());
        const beforeDocuments = await tx.fiscalDocument.count({ where: { tenant_id: tenant.id } });

        for (const statement of bodyStatements()) await tx.$executeRawUnsafe(statement);
        assert.deepEqual(await pairs(), []);
        assert.deepEqual((await tx.permission.findMany({ where: { key: { in: [...KEYS] } }, orderBy: { key: "asc" } })).map((row) => row.key), [...KEYS].sort());
        assert.equal((await tx.userPermissionGrant.findUnique({ where: { id: personal.id } }))?.id, personal.id);
        assert.equal(await tx.fiscalDocument.count({ where: { tenant_id: tenant.id } }), beforeDocuments);

        for (const statement of bodyStatements()) await tx.$executeRawUnsafe(statement);
        assert.deepEqual(await pairs(), [], "segunda aplicação é idempotente");
        throw rollback;
      }), (error: unknown) => error === rollback);
    } finally {
      await db.$disconnect();
    }
  });
}
