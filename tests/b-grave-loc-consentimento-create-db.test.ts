import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createBsan317AdminClient } from "./helpers/bsan317-db.js";
import { assertApplicationNamePropagated, buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// -----------------------------------------------------------------------------------------------
// B-GRAVE-LOC-CONSENTIMENTO (F1, prova -db) — a recusa da criação consentida na ROTA REAL, no Postgres,
// sob papel efêmero NOSUPERUSER sem BYPASSRLS (bootstrap de bsan317-consentimento-localizacao-db.test.ts).
//
//   T-06  gestor (não-titular) POST com tracking_consent:true → 422 tracking_consent_holder_only; 0 linha.
//   T-07  titular POST true → 422 tracking_consent_app_only; 0 linha. POST sem consentimento → 201,
//         trackingConsent false e trackingConsentAt null; 1 linha.
//
// A atomicidade é medida por contagem real no Postgres (SELECT count(*)), antes e depois de cada recusa.
// Sem DATABASE_URL o arquivo DECLARA o pulo (mesmo padrão das suítes -db).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const APP = buildApplicationName("b-grave-loc-db");
const ROUTE = "/api/v1/operator-profiles";

if (!connectionString) {
  test("B-GRAVE-LOC-CONSENTIMENTO (criação no Postgres) exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const taggedUrl = withApplicationName(connectionString!, APP);
    const admin = await createBsan317AdminClient(taggedUrl);
    const role: EphemeralRole = await createEphemeralRole(admin, taggedUrl);

    // O cliente GLOBAL do app passa a ser o do papel efêmero: a rota real roda sem bypass de RLS.
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o app roda sob papel NOSUPERUSER e sem BYPASSRLS");
    await assertApplicationNamePropagated(role.client, APP);

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const client = role.client;
    const core = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new repos.TenantRepository(client),
        new repos.UserRepository(client),
        new repos.RoleRepository(client),
        new repos.UserRoleRepository(client),
        new repos.AuditLogRepository(client),
      ),
    );
    const server: Server = createApp(core).listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    return { admin, role, server, baseUrl, signAccessToken, tenants: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await closeServer(h.server);
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      await teardownTenants(h.admin, h.tenants);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  type Actor = { readonly userId: string; readonly headers: Record<string, string> };

  async function newTenant(h: Harness, tag: string): Promise<string> {
    const slug = `b-grave-loc-${tag}-${randomUUID().slice(0, 8)}`;
    const moduleLiteral = `ARRAY[${TODOS_OS_MODULOS.map((module) => `'${module}'`).join(", ")}]::text[]`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ${moduleLiteral}) RETURNING id`,
      slug,
    );
    h.tenants.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function newUser(h: Harness, tenantId: string, tag: string): Promise<string> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Usuário ${tag}`,
      `b-grave-loc-${tag}-${randomUUID().slice(0, 8)}@example.com`,
    );
    // O cadastro do operador só atende quem alcança o alvo: aqui, a organização inteira.
    await h.admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantId,
      rows[0]!.id,
    );
    return rows[0]!.id;
  }

  async function grantRole(h: Harness, tenantId: string, userId: string, key: string, permissions: readonly string[]): Promise<void> {
    const roles = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id`,
      tenantId,
      key,
      `Papel ${key} ${randomUUID().slice(0, 6)}`,
    );
    for (const permission of permissions) {
      const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO UPDATE SET key = EXCLUDED.key RETURNING id`,
        permission,
      );
      await h.admin.$executeRawUnsafe(
        `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)`,
        roles[0]!.id,
        rows[0]!.id,
      );
    }
    await h.admin.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      tenantId,
      userId,
      roles[0]!.id,
    );
  }

  async function actorOf(h: Harness, tenantId: string, userId: string, role: string): Promise<Actor> {
    const token = await h.signAccessToken({ user_id: userId, tenant_id: tenantId, email: `${userId}@example.com`, roles: [role] });
    return { userId, headers: { authorization: `Bearer ${token}` } };
  }

  async function countProfiles(admin: Harness["admin"], tenantId: string, userId: string): Promise<number> {
    const rows = await admin.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count(*)::int AS count FROM operator_profiles WHERE tenant_id = $1::uuid AND user_id = $2::uuid`,
      tenantId,
      userId,
    );
    return rows[0]!.count;
  }

  test("rota POST true por gestor recusa 422 tracking_consent_holder_only e 0 linha no Postgres", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "t06");
    const techId = await newUser(h, tenantId, "t06-tec");
    const managerId = await newUser(h, tenantId, "t06-gestor");
    await grantRole(h, tenantId, managerId, "manager", ["operator_profiles:create", "operator_profiles:read"]);
    const manager = await actorOf(h, tenantId, managerId, "manager");

    assert.equal(await countProfiles(h.admin, tenantId, techId), 0);

    const refused = await requestJson(h.baseUrl, ROUTE, {
      method: "POST",
      headers: manager.headers,
      body: { user_id: techId, tracking_consent: true },
    });

    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.reason, "tracking_consent_holder_only");
    assert.equal(await countProfiles(h.admin, tenantId, techId), 0, "a recusa do gestor não grava nenhuma linha");
  });

  test("rota POST true pelo titular recusa 422 e 0 linha; sem consentimento nasce false/null", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "t07");
    const techId = await newUser(h, tenantId, "t07-tec");
    await grantRole(h, tenantId, techId, "field_technician", ["operator_profiles:create", "operator_profiles:read"]);
    const tech = await actorOf(h, tenantId, techId, "field_technician");

    assert.equal(await countProfiles(h.admin, tenantId, techId), 0);

    const refused = await requestJson(h.baseUrl, ROUTE, {
      method: "POST",
      headers: tech.headers,
      body: { user_id: techId, tracking_consent: true },
    });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.reason, "tracking_consent_app_only");
    assert.equal(await countProfiles(h.admin, tenantId, techId), 0, "a recusa do titular não grava nenhuma linha");

    const created = await requestJson(h.baseUrl, ROUTE, {
      method: "POST",
      headers: tech.headers,
      body: { user_id: techId, full_name: "Pessoa Operadora", phone: "11999990000" },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const data = created.body.data as Record<string, unknown>;
    assert.equal(data.trackingConsent, false);
    assert.equal(data.trackingConsentAt, null);
    assert.equal(await countProfiles(h.admin, tenantId, techId), 1, "sem consentimento o cadastro nasce desligado");
  });

  async function teardownTenants(admin: Harness["admin"], tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      for (const sql of [
        "DELETE FROM operator_profiles WHERE tenant_id = $1::uuid",
        "DELETE FROM audit_logs WHERE tenant_id = $1::uuid",
        "DELETE FROM cloud_usage_events WHERE tenant_id = $1::uuid",
        "DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)",
        "DELETE FROM user_role_assignments WHERE tenant_id = $1::uuid",
        "DELETE FROM roles WHERE tenant_id = $1::uuid",
        "DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid",
        "DELETE FROM users WHERE tenant_id = $1::uuid",
        "DELETE FROM tenants WHERE id = $1::uuid",
      ]) {
        await admin.$executeRawUnsafe(sql, tenantId);
      }
    }
  }
}
