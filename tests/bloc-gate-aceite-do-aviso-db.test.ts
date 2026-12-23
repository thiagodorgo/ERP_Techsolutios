import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createBsan317AdminClient } from "./helpers/bsan317-db.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

const connectionString = process.env.DATABASE_URL;
const APP = buildApplicationName("bloc-gate-aviso-db");
const ACCEPT_ROUTE = "/api/v1/mobile/location-consent";
const REVOKE_ROUTE = "/api/v1/mobile/location-consent/revoke";
const NEW_TEXT_VERSION = "2026-12.b-loc-gate.v1";
const OLD_TEXT_VERSION = "2026-11.b-san3-17.v1";
const AUDIT_ENVELOPE = new Set([
  "actorType",
  "actorEmail",
  "outcome",
  "severity",
  "correlationId",
  "requestId",
  "ipAddress",
  "userAgent",
  "resourceType",
  "resourceId",
]);

if (!connectionString) {
  test("B-LOC-GATE-APP exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  type Actor = { readonly userId: string; readonly headers: Record<string, string> };
  type Scenario = {
    readonly tenantId: string;
    readonly technician: Actor;
    readonly profileId: string;
  };
  type AuditRow = {
    readonly action: string;
    readonly entity: string;
    readonly entity_id: string | null;
    readonly metadata: Record<string, unknown>;
  };

  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const taggedUrl = withApplicationName(connectionString!, APP);
    const admin = await createBsan317AdminClient(taggedUrl);
    const role: EphemeralRole = await createEphemeralRole(admin, taggedUrl);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] =
      await Promise.all([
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
        new repositories.TenantRepository(client),
        new repositories.UserRepository(client),
        new repositories.RoleRepository(client),
        new repositories.UserRoleRepository(client),
        new repositories.AuditLogRepository(client),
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

  function decision(textVersion: string, offsetMs: number): Record<string, unknown> {
    return {
      decided_at: new Date(Date.now() + offsetMs).toISOString(),
      client_action_id: randomUUID(),
      text_version: textVersion,
    };
  }

  async function createScenario(h: Harness, tag: string, consent: boolean): Promise<Scenario> {
    const slug = `loc-gate-${tag}-${randomUUID().slice(0, 8)}`;
    const modules = `ARRAY[${TODOS_OS_MODULOS.map((module) => `'${module}'`).join(", ")}]::text[]`;
    const tenantRows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ${modules}) RETURNING id`,
      slug,
    );
    const tenantId = tenantRows[0]!.id;
    h.tenants.push(tenantId);
    const userRows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Técnico ${tag}`,
      `loc-gate-${tag}-${randomUUID().slice(0, 8)}@example.com`,
    );
    const userId = userRows[0]!.id;
    const roleRows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'field_technician', $2, 'tenant') RETURNING id`,
      tenantId,
      `Papel ${tag}`,
    );
    const permissionRows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO permissions (key, description) VALUES ('field_location:send', 'field_location:send')
       ON CONFLICT (key) DO UPDATE SET key = EXCLUDED.key RETURNING id`,
    );
    await h.admin.$executeRawUnsafe(
      `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)`,
      roleRows[0]!.id,
      permissionRows[0]!.id,
    );
    await h.admin.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      tenantId,
      userId,
      roleRows[0]!.id,
    );
    const profileRows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO operator_profiles (tenant_id, user_id, full_name, tracking_consent, tracking_consent_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, CASE WHEN $4 THEN now() ELSE NULL END) RETURNING id`,
      tenantId,
      userId,
      `Técnico ${tag}`,
      consent,
    );
    const token = await h.signAccessToken({
      user_id: userId,
      tenant_id: tenantId,
      email: `loc-gate-${tag}@example.com`,
      roles: ["field_technician"],
    });
    return {
      tenantId,
      technician: { userId, headers: { authorization: `Bearer ${token}` } },
      profileId: profileRows[0]!.id,
    };
  }

  async function post(h: Harness, path: string, actor: Actor, body: Record<string, unknown>) {
    return requestJson(h.baseUrl, path, { method: "POST", headers: actor.headers, body });
  }

  async function auditRows(h: Harness, tenantId: string): Promise<AuditRow[]> {
    return h.admin.$queryRawUnsafe<AuditRow[]>(
      `SELECT action, entity, entity_id, metadata FROM audit_logs
       WHERE tenant_id = $1::uuid AND action LIKE 'field_location.consent_%' ORDER BY created_at`,
      tenantId,
    );
  }

  function assertAudit(row: AuditRow, expectedAction: string, expectedVersion: string, scenario: Scenario): void {
    assert.equal(row.action, expectedAction);
    assert.equal(row.entity, "operator_profile");
    assert.equal(row.entity_id, scenario.profileId);
    const metadata = row.metadata ?? {};
    const businessKeys = Object.keys(metadata)
      .filter((key) => !AUDIT_ENVELOPE.has(key))
      .sort();
    assert.deepEqual(businessKeys, ["decidedAt", "hasConsent", "status", "textVersion", "userId"]);
    assert.equal(metadata.userId, scenario.technician.userId);
    assert.equal(metadata.textVersion, expectedVersion);
    assert.equal(metadata.resourceType, "operator_profile");
    const raw = JSON.stringify(metadata);
    for (const forbidden of [scenario.tenantId, "tenant_id", "tenantId", "latitude", "longitude", "client_action_id", "clientActionId"]) {
      assert.equal(raw.includes(forbidden), false, `metadata não leva ${forbidden}`);
    }
  }

  test("TB1-db aceite do aviso novo grava consent_granted com allowlist exata", async () => {
    const h = await harness();
    const scenario = await createScenario(h, "tb1", false);

    const accepted = await post(h, ACCEPT_ROUTE, scenario.technician, decision(NEW_TEXT_VERSION, 1_000));
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.data.status, "applied");

    const rows = await auditRows(h, scenario.tenantId);
    assert.equal(rows.length, 1);
    assertAudit(rows[0]!, "field_location.consent_granted", NEW_TEXT_VERSION, scenario);
  });

  test("TB2-db perfil já ligado conserva as auditorias dos textos antigo e novo", async () => {
    const h = await harness();
    const scenario = await createScenario(h, "tb2", false);
    const first = await post(h, ACCEPT_ROUTE, scenario.technician, decision(OLD_TEXT_VERSION, 1_000));
    assert.equal(first.status, 200, JSON.stringify(first.body));

    const second = await post(h, ACCEPT_ROUTE, scenario.technician, decision(NEW_TEXT_VERSION, 2_000));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.data.status, "applied");

    const rows = await auditRows(h, scenario.tenantId);
    assert.equal(rows.length, 2);
    assertAudit(rows[0]!, "field_location.consent_granted", OLD_TEXT_VERSION, scenario);
    assertAudit(rows[1]!, "field_location.consent_granted", NEW_TEXT_VERSION, scenario);
  });

  test("TB4-db retirada com o texto novo grava consent_revoked", async () => {
    const h = await harness();
    const scenario = await createScenario(h, "tb4", false);
    assert.equal((await post(h, ACCEPT_ROUTE, scenario.technician, decision(NEW_TEXT_VERSION, 1_000))).status, 200);

    const revoked = await post(h, REVOKE_ROUTE, scenario.technician, decision(NEW_TEXT_VERSION, 2_000));
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));

    const rows = await auditRows(h, scenario.tenantId);
    assert.equal(rows.length, 2);
    assertAudit(rows[1]!, "field_location.consent_revoked", NEW_TEXT_VERSION, scenario);
  });

  async function teardownTenants(admin: Harness["admin"], tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      for (const sql of [
        "DELETE FROM field_operator_locations WHERE tenant_id = $1::uuid",
        "DELETE FROM operator_profiles WHERE tenant_id = $1::uuid",
        "DELETE FROM audit_logs WHERE tenant_id = $1::uuid",
        "DELETE FROM cloud_usage_events WHERE tenant_id = $1::uuid",
        "DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)",
        "DELETE FROM user_role_assignments WHERE tenant_id = $1::uuid",
        "DELETE FROM roles WHERE tenant_id = $1::uuid",
        "DELETE FROM users WHERE tenant_id = $1::uuid",
        "DELETE FROM tenants WHERE id = $1::uuid",
      ]) {
        await admin.$executeRawUnsafe(sql, tenantId);
      }
    }
  }
}
