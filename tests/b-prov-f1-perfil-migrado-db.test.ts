import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import express from "express";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { PROVISIONED_GLOBAL_ROLE_KEYS } from "./helpers/shared-global-roles.js";

const migration = "20261230160100_provider_permissions";
const path = "/api/v1/provider-connections";

test("T-F1-17 · F1 migração sem semente: auditor lista, escritas são recusadas e gestor e financeiro não leem", {
  timeout: 600_000,
}, async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "T-F1-17 exige o PostgreSQL do backend-postgres");
  const admin = createPrismaClient(connectionString);

  // O banco compartilhado do CI recebe seed, que pode preencher um grant ausente na migração.
  const database = "prov_f1_" + randomUUID().replaceAll("-", "");
  const target = new URL(connectionString);
  target.pathname = "/" + database;
  let createdDatabase = false;
  let disconnectAppDb: (() => Promise<void>) | undefined;
  let server: Server | undefined;
  t.after(async () => {
    try {
      if (server) await closeServer(server);
    } finally {
      try {
        await disconnectAppDb?.();
        if (createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE "${database}"`);
      } finally {
        await admin.$disconnect();
      }
    }
  });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
  createdDatabase = true;

  Object.assign(process.env, {
    DATABASE_URL: target.toString(),
    CORE_SAAS_PERSISTENCE: "prisma",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    BILLING_VAULT_KEY: randomBytes(32).toString("base64"),
    BILLING_VAULT_KEY_VERSION: "1",
    BILLING_VAULT_KEY_PREVIOUS: "",
  });
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [cli, "migrate", "deploy"], { timeout: 480_000 });

  const [{ prisma: db }, { attachAuthenticatedActor }, { signAccessToken }, { createProviderRouter }] =
    await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/provider-connections/provider.routes.js"),
    ]);
  disconnectAppDb = () => db.$disconnect();

  // Os perfis já existem em produção quando chega a migração. Nesta base nova, só o SQL da
  // migração grava as concessões. O pseudopapel de plataforma é apenas a linha do ensaio da E1.6.
  await provisionMigrationGrants(db, [...PROVISIONED_GLOBAL_ROLE_KEYS, "platform_admin"], grantStatements(migration));
  const { id: tenant_id } = await db.tenant.create({ data: { name: "F1", slug: "f1-perfil-migrado", status: "active" } });
  const sessionFor = async (key: string) => {
    const role = await db.role.findFirstOrThrow({ where: { tenant_id: null, key } });
    const user = await db.user.create({
      data: { tenant_id, name: key, email: key + "@example.invalid", status: "active" },
    });
    await db.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: role.id } });
    const session = await db.authSession.create({
      data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 600_000) },
    });
    // A sessão é válida. Sem papéis no token, a leitura depende do RBAC persistente.
    return signAccessToken({ tenant_id, user_id: user.id, email: user.email, session_id: session.id, roles: [] });
  };

  server = express().use(express.json()).use("/api/v1", attachAuthenticatedActor(), createProviderRouter())
    .listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);
  const request = (token: string, method = "GET", route = path, body?: Record<string, unknown>) =>
    requestJson(baseUrl, route, { method, body, headers: { authorization: `Bearer ${token}` } });

  const administrator = await sessionFor("tenant_admin");
  const auditor = await sessionFor("auditor");
  const draft = { label: "F1", provider: "stripe", kind: "payment", environment: "sandbox" };
  const created = await request(administrator, "POST", path, draft);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const connectionId = created.body.id;
  assert.equal(typeof connectionId, "string");
  const credentials = `${path}/${connectionId}/credentials`;
  const credential = { kind: "api_token", value: "sk_test_" + "a".repeat(24) };
  const saved = await request(administrator, "PUT", credentials, credential);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const listed = await request(auditor);
  assert.equal(listed.status, 200, `auditor GET: ${JSON.stringify(listed.body)}`);
  const [row] = listed.body as unknown as Array<Record<string, unknown>>;
  assert.ok(typeof row?.createdAt === "string" && typeof row.updatedAt === "string");
  const apiToken = { configured: true, last4: "aaaa", updatedAt: saved.body.updatedAt };
  const webhookSecret = { configured: false, last4: null, updatedAt: null };
  assert.deepEqual(listed.body, [{
    ...draft, id: connectionId, status: "draft", isDefault: false, adapterAvailable: true,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    credentials: { api_token: apiToken, webhook_secret: webhookSecret }, apiToken, webhookSecret,
  }]);

  const grants = await db.rolePermission.findMany({
    where: { permission: { key: { in: ["provider_connections:manage", "provider_connections:read"] } } },
    select: { role: { select: { key: true } }, permission: { select: { key: true } } },
  });
  assert.deepEqual(grants.map(({ role, permission }) => `${role.key} ${permission.key}`).sort(), [
    "auditor provider_connections:read",
    "platform_admin provider_connections:manage", "platform_admin provider_connections:read",
    "super_admin provider_connections:manage", "super_admin provider_connections:read",
    "tenant_admin provider_connections:manage", "tenant_admin provider_connections:read",
  ]);

  const where = { tenant_id };
  const snapshot = () => db.$transaction([
    db.providerConnection.findMany({ where, orderBy: { id: "asc" } }),
    db.providerConnectionCredential.findMany({ where, orderBy: { id: "asc" } }),
    db.auditLog.findMany({ where: { ...where, entity: "provider_connection" }, orderBy: { id: "asc" } }),
  ]);
  const before = await snapshot();
  assert.deepEqual(before.map(rows => rows.length), [1, 1, 2]);

  const assertRefused = async (label: string, response: Awaited<ReturnType<typeof request>>) => {
    assert.deepEqual(response, { status: 403, body: { error: "forbidden" } }, label);
    assert.deepEqual(await snapshot(), before, `${label}: registros após a recusa`);
  };

  for (const role of ["manager", "finance"]) {
    await assertRefused(`${role} GET`, await request(await sessionFor(role)));
  }
  await assertRefused("auditor POST", await request(auditor, "POST", path, { ...draft, label: "Nova conexão" }));
  await assertRefused("auditor PUT", await request(auditor, "PUT", credentials, { ...credential, value: credential.value + "1" }));
});
