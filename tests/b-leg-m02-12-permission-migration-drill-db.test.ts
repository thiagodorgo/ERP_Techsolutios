import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261216093000_add_terms_print_permission";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:patios:termos:imprimir";
const PERMISSION_GRANT_TEST_LOCK = 21212;

test("B-LEG-M02-12a drill SQL: transactional, uma identidade, zero vínculos e reaplicação segura", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.equal(sql.includes(`('${PERMISSION}'`), true);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING;/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  // Bloqueada por padrão: NENHUM vínculo de papel ou grant individual nasce com a chave.
  assert.equal(sql.includes("role_permissions"), false);
  assert.equal(sql.includes("user_permission_grants"), false);
  // A chave aparece EXATAMENTE uma vez (só no INSERT de identidade); sem UPDATE/DELETE/DROP.
  const occurrences = sql.split(`'${PERMISSION}'`).length - 1;
  assert.equal(occurrences, 1, "a chave deve aparecer exatamente uma vez");
  assert.match(sql, /-- SEG-PERM:/);
});

test("B-LEG-M02-12a drill DB: uma identidade, zero role_permissions e zero grants, idempotente", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { Client } = await import("pg");
  const db = createPrismaClient(databaseUrl);
  const lockClient = new Client({ connectionString: databaseUrl });
  try {
    await lockClient.connect();
    await lockClient.query("SELECT pg_advisory_lock($1)", [PERMISSION_GRANT_TEST_LOCK]);
    const before = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM permissions WHERE key = $1`,
      PERMISSION,
    );
    assert.equal(before.length, 1, "exatamente UMA identidade de permissão");

    const binds = await db.$queryRawUnsafe<Array<{ count: number }>>(
      // Só papéis GLOBAIS: organização criada por outra suíte pode dar a chave a um papel próprio.
      `SELECT count(*)::int AS count FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.key = $1 AND r.tenant_id IS NULL`,
      PERMISSION,
    );
    assert.equal(binds[0].count, 0, "zero vínculos role_permissions");

    const grants = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM user_permission_grants g JOIN permissions p ON p.id = g.permission_id WHERE p.key = $1`,
      PERMISSION,
    );
    assert.equal(grants[0].count, 0, "zero grants individuais");

    await db.$executeRawUnsafe(
      `INSERT INTO permissions (key, description) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      PERMISSION,
      "Emitir e imprimir os termos do ato do processo de pátio (termo de liberação, termo do arrematante, termo de apresentação para reparo e termo de liberação judicial).",
    );
    const after = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM permissions WHERE key = $1`,
      PERMISSION,
    );
    assert.equal(after.length, 1, "reaplicação não duplica a identidade");
    assert.equal(after[0].id, before[0].id, "reaplicação preserva a identidade existente");
  } finally {
    if (lockClient.readyForQuery) {
      await lockClient.query("SELECT pg_advisory_unlock($1)", [PERMISSION_GRANT_TEST_LOCK]);
    }
    await lockClient.end();
    await db.$disconnect();
  }
});

// T-12A-13 — a rota consulta o RBAC persistente: release:process é a chave do ato (TS-1).
test("T-12A-13: release:process basta; a chave delegada sozinha recebe 403", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
  const { ensurePermission } = await import("./helpers/db-permissions.js");
  const admin = createPrismaClient(databaseUrl);
  const ephemeral = await createEphemeralRole(admin, databaseUrl);
  const { Client } = await import("pg");
  const lockClient = new Client({ connectionString: databaseUrl });
  const tenantId = randomUUID();
  const userId = randomUUID();
  try {
    await lockClient.connect();
    await lockClient.query("SELECT pg_advisory_lock($1)", [PERMISSION_GRANT_TEST_LOCK]);
    const posture = (await ephemeral.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    ))[0];
    assert.equal(posture?.rolsuper, false, "papel efêmero NOSUPERUSER");
    assert.equal(posture?.rolbypassrls, false, "papel efêmero NOBYPASSRLS");

    // Troca do prisma global ANTES de importar qualquer módulo de src que o carregue.
    (globalThis as { prisma?: unknown }).prisma = ephemeral.client;
    const [{ default: express }, { createImpoundRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/impound/impound.routes.js"),
    ]);

    // O papel sintético começa com apenas release:process.
    const permDomain = await ensurePermission(admin, "release:process");
    const permScreen = await ensurePermission(admin, PERMISSION);
    await admin.$executeRawUnsafe(
      `INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)`,
      tenantId,
      `m0212a-rota-${tenantId.slice(0, 8)}`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO roles (id, tenant_id, key, name, scope) VALUES (gen_random_uuid(), $1::uuid, 'tenant_admin', 'tenant_admin', 'tenant')`,
      tenantId,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT id, $2::uuid FROM roles WHERE tenant_id = $1::uuid AND key = 'tenant_admin'`,
      tenantId,
      permDomain.id,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, 'Operador Sintético 12A', $3, 'active')`,
      userId,
      tenantId,
      `m0212a-rota-${tenantId.slice(0, 8)}@example.invalid`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id)
       SELECT $1::uuid, $2::uuid, id FROM roles WHERE tenant_id = $1::uuid AND key = 'tenant_admin'`,
      tenantId,
      userId,
    );

    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      (request as any).actor = {
        tenantId,
        userId,
        email: `m0212a-rota-${tenantId.slice(0, 8)}@example.invalid`,
        authType: "jwt",
        roles: [],
        permissions: [],
      };
      next();
    });
    app.use("/api/v1", createImpoundRouter());
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as any).port;
    const url = `http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}/documents/RELEASE_RECEIPT/issue-and-print`;
    const post = async () => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      return { status: response.status, body: (await response.json().catch(() => ({}))) as any };
    };

    try {
      const allowed = await post();
      assert.equal(allowed.status, 404, "release:process chegou à consulta do processo inexistente");

      await admin.$executeRawUnsafe(
        `DELETE FROM role_permissions WHERE permission_id = $2::uuid
         AND role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)`,
        tenantId,
        permDomain.id,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() + interval '30 days', 'Concessão sintética de teste', $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        permScreen.id,
      );
      const denied = await post();
      assert.equal(denied.status, 403);
      assert.equal(denied.body?.error?.reason, "permission_required");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    (globalThis as { prisma?: unknown }).prisma = undefined;
    try {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM user_permission_grants WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM user_role_assignments WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM roles WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      });
    } finally {
      await lockClient.end();
      await ephemeral.drop();
      await admin.$disconnect();
    }
  }
});
