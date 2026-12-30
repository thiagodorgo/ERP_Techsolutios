import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import express from "express";
import { Client } from "pg";
import type { PrismaClient } from "@prisma/client";
import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { PROVISIONED_GLOBAL_ROLE_KEYS } from "./helpers/shared-global-roles.js";

test("T-CDC banco: rota entrega, confirma e preserva a trilha por designação", { timeout: 900000 }, async t => {
  assert.ok(process.env.DATABASE_URL, "Exige PostgreSQL migrado do GitHub");
  Object.assign(process.env, { CORE_SAAS_PERSISTENCE: "prisma", NODE_ENV: "test" });
  const kit = await openPrismaKit(process.env.DATABASE_URL, "provcdc");
  const singleton = globalThis as { prisma?: unknown };
  const previous = singleton.prisma;
  let server: Server | undefined;
  let migrationClient: Client | undefined;
  t.after(async () => {
    if (server) await closeServer(server);
    await migrationClient?.end();
    singleton.prisma = previous;
    await kit.close();
  });
  singleton.prisma = kit.role.client;
  const [{ env }, { attachAuthenticatedActor }, { signAccessToken }, { createProviderRouter }] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/provider-connections/provider.routes.js"),
  ]);
  env.CORE_SAAS_PERSISTENCE = "prisma";
  const owner: PrismaClient = kit.owner;
  // A base própria nasce do prefixo migrado. A volta abaixo ocorre vazia, antes das linhas de produto.
  const definitionsSql = `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'provider_change_requests'::regclass AND conname IN
      ('provider_change_requests_confirmer_designation_fkey', 'provider_change_requests_designation_ck') ORDER BY conname`;
  const migratedDefinitions = await kit.rows(definitionsSql);
  assert.equal(migratedDefinitions.length, 2);
  const targetUrl = new URL(process.env.DATABASE_URL);
  targetUrl.pathname = "/" + (await kit.one("SELECT current_database() AS name")).name;
  migrationClient = new Client({ connectionString: targetUrl.toString() });
  await migrationClient.connect();
  await migrationClient.query("BEGIN; ALTER TABLE provider_change_requests DROP COLUMN confirmer_designation_id; COMMIT;");
  assert.deepEqual(await kit.rows(definitionsSql), []);
  const sql = readFileSync(new URL("../prisma/migrations/20270118190000_provider_change_requests_confirmer_designation/migration.sql", import.meta.url), "utf8");
  await migrationClient.query(sql);
  assert.deepEqual(await kit.rows(definitionsSql), migratedDefinitions);
  await provisionMigrationGrants(owner, PROVISIONED_GLOBAL_ROLE_KEYS, grantStatements("20261230160100_provider_permissions"));
  const tenantId = randomUUID();
  await owner.tenant.create({ data: { id: tenantId, name: "Organização CDC", slug: tenantId, status: "active" } });
  async function person(roleKey: string) {
    const id = randomUUID(), email = id + "@example.invalid";
    await owner.user.create({ data: { id, tenant_id: tenantId, email, name: "Usuário de teste", status: "active" } });
    const role = await owner.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey } });
    await owner.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: id, role_id: role.id } });
    const session = await owner.authSession.create({ data: {
      tenant_id: tenantId, user_id: id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 1800000),
    } });
    const token = await signAccessToken({ tenant_id: tenantId, user_id: id, email, session_id: session.id, roles: [] });
    return { id, token };
  }
  const proposer = await person("tenant_admin"), confirmer = await person("operator");
  const permission = await owner.permission.findUniqueOrThrow({ where: { key: "provider_connections:manage" } });
  const managementGrant = await owner.userPermissionGrant.create({ data: {
    tenant_id: tenantId, user_id: confirmer.id, permission_id: permission.id, effect: "allow",
    starts_at: new Date("2020-01-01"), reason: "Concessão para teste", created_by: proposer.id, updated_by: proposer.id,
  } });
  await owner.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: confirmer.id, scope_type: "ORGANIZATION", created_by: proposer.id, updated_by: proposer.id,
  } });
  const designation = await owner.providerChangeConfirmer.create({ data: {
    tenant_id: tenantId, user_id: confirmer.id, designated_basis: "platform", reason: "Designação para teste",
  } });
  const connectionId = randomUUID();
  await owner.providerConnection.create({ data: {
    id: connectionId, tenant_id: tenantId, kind: "payment", environment: "production", provider: "stripe",
    label: "Conta de teste", status: "active", created_by: proposer.id, activated_by: proposer.id, activated_at: new Date(),
  } });
  server = express().use(express.json()).use("/api/v1", attachAuthenticatedActor(), createProviderRouter()).listen(0, "127.0.0.1");
  const base = await getBaseUrl(server);
  const path = "/api/v1/provider-change-requests";
  const call = (who: { token: string }, suffix: string, body?: Record<string, unknown>) => requestJson(base, path + suffix, {
    method: body === undefined ? "GET" : "POST", body, headers: { authorization: "Bearer " + who.token },
  });
  const created = await call(proposer, "", { clientActionId: randomUUID(), reason: "Troca da conta de teste",
    operation: "set_default", connectionId,
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const request = created.body as { id: string; stateHash: string };
  const notices = await owner.notification.findMany({ where: { tenant_id: tenantId, source_id: request.id, type: "provider_change.requested" }, select: { recipient_user_id: true } });
  assert.deepEqual(notices, [{ recipient_user_id: confirmer.id }]);
  const before = await owner.providerChangeRequest.findFirstOrThrow({ where: { tenant_id: tenantId, id: request.id } });
  const own = await call(proposer, "/" + request.id + "/confirm", { reason: "Conferência de teste", stateHash: request.stateHash });
  assert.equal(own.status, 409);
  assert.deepEqual(own.body, { error: "same_actor" });
  assert.deepEqual(await owner.providerChangeRequest.findFirstOrThrow({ where: { tenant_id: tenantId, id: request.id } }), before);
  const result = await call(confirmer, "/" + request.id + "/confirm", { reason: "Conferência de teste", stateHash: request.stateHash });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const rows = await owner.$queryRaw<Array<{ status: string; approval_basis: string; confirmer_designation_id: string }>>`
    SELECT status, approval_basis, confirmer_designation_id FROM provider_change_requests
    WHERE tenant_id = ${tenantId}::uuid AND id = ${request.id}::uuid`;
  assert.deepEqual(rows, [{ status: "applied", approval_basis: "second_user", confirmer_designation_id: designation.id }]);
  const audit = await owner.auditLog.findFirstOrThrow({ where: { tenant_id: tenantId, entity_id: request.id, action: "provider_change.applied" } });
  assert.equal((audit.metadata as Record<string, unknown>).confirmedVia, "designated");
  assert.equal((audit.metadata as Record<string, unknown>).confirmerDesignationId, designation.id);
  await assert.rejects(() => owner.$executeRaw`
    UPDATE provider_change_requests SET approval_basis = 'group_manager', decided_by = proposed_by
    WHERE tenant_id = ${tenantId}::uuid AND id = ${request.id}::uuid`,
    (error: unknown) => error instanceof Error && error.message.includes("provider_change_requests_designation_ck"));
  const otherTenantId = randomUUID(), otherUserId = randomUUID();
  await owner.tenant.create({ data: { id: otherTenantId, name: "Outra organização de teste", slug: otherTenantId, status: "active" } });
  await owner.user.create({ data: { id: otherUserId, tenant_id: otherTenantId, name: "Outro usuário de teste", email: otherUserId + "@example.invalid", status: "active" } });
  const otherDesignation = await owner.providerChangeConfirmer.create({ data: {
    tenant_id: otherTenantId, user_id: otherUserId, designated_basis: "platform", reason: "Designação para teste da FK",
  } });
  await assert.rejects(() => owner.$executeRaw`
    UPDATE provider_change_requests SET confirmer_designation_id = ${otherDesignation.id}::uuid
    WHERE tenant_id = ${tenantId}::uuid AND id = ${request.id}::uuid`,
    (error: unknown) => error instanceof Error && error.message.includes("provider_change_requests_confirmer_designation_fkey"));

  // Revogar após a entrega impede outra confirmação com a mesma sessão JWT.
  const nextConnectionId = randomUUID();
  await owner.providerConnection.create({ data: {
    id: nextConnectionId, tenant_id: tenantId, kind: "payment", environment: "production", provider: "stripe",
    label: "Outra conta de teste", status: "active", created_by: proposer.id, activated_by: proposer.id, activated_at: new Date(),
  } });
  const pendingResponse = await call(proposer, "", { clientActionId: randomUUID(), reason: "Outra troca para teste",
    operation: "set_default", connectionId: nextConnectionId,
  });
  assert.equal(pendingResponse.status, 201);
  const pending = pendingResponse.body as { id: string; stateHash: string };
  const pendingNotices = await owner.notification.findMany({ where: {
    tenant_id: tenantId, source_id: pending.id, type: "provider_change.requested",
  }, select: { recipient_user_id: true } });
  assert.deepEqual(pendingNotices, [{ recipient_user_id: confirmer.id }]);
  const snapshot = async () => ({
    request: await owner.providerChangeRequest.findFirstOrThrow({ where: { tenant_id: tenantId, id: pending.id } }),
    target: await owner.providerConnection.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    audit: await owner.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    notices: await owner.notification.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
  });
  const beforePermissionRefusal = await snapshot();
  await owner.userPermissionGrant.updateMany({ where: { tenant_id: tenantId, id: managementGrant.id }, data: { revoked_at: new Date() } });
  const withoutPermission = await call(confirmer, "/" + pending.id + "/confirm", { reason: "Conferência de teste", stateHash: pending.stateHash });
  assert.equal(withoutPermission.status, 403);
  assert.deepEqual(withoutPermission.body, { error: "permission_required" });
  // Não basta a guarda HTTP: o serviço relê a permissão na própria transação, mesmo recebendo o contexto antigo.
  const { ProviderStore } = await import("../src/modules/provider-connections/provider-store.js");
  const staleStore = new ProviderStore(kit.role.client, { tenantId, userId: confirmer.id, roles: ["operator"], permissions: ["provider_connections:manage"] });
  await assert.rejects(() => staleStore.withChangeRequests(service => service.confirm(pending.id, {
    reason: "Conferência de teste", stateHash: pending.stateHash,
  })), { status: 403, message: "permission_required" });
  assert.deepEqual(await snapshot(), beforePermissionRefusal);
  await owner.userPermissionGrant.updateMany({ where: { tenant_id: tenantId, id: managementGrant.id }, data: { revoked_at: null } });
  await owner.providerChangeConfirmer.updateMany({ where: { tenant_id: tenantId, id: designation.id }, data: {
    revoked_at: new Date(), revoked_basis: "platform", revoke_reason: "Revogação de teste",
  } });
  const beforeRefusal = await snapshot();
  const denied = await call(confirmer, "/" + pending.id + "/confirm", { reason: "Conferência de teste", stateHash: pending.stateHash });
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.body, { error: "confirmer_not_independent" });
  assert.deepEqual(await snapshot(), beforeRefusal);
  const listing = await call(proposer, "");
  assert.equal(listing.status, 200);
  assert.ok(Array.isArray(listing.body));
  assert.equal(listing.body.find(row => row.id === pending.id)?.confirmationAvailability, "no_confirmer");
  // Revogação ganha a ordem: a confirmação espera a linha e relê o predicado vivo depois do commit.
  await owner.providerChangeConfirmer.updateMany({ where: { tenant_id: tenantId, id: designation.id }, data: {
    revoked_at: null, revoked_basis: null, revoke_reason: null,
  } });
  const beforeLockedRefusal = await snapshot();
  await migrationClient.query("BEGIN");
  await migrationClient.query(`UPDATE provider_change_confirmers SET revoked_at = clock_timestamp(),
    revoked_basis = 'platform', revoke_reason = 'Revogação antes da confirmação'
    WHERE tenant_id = $1::uuid AND id = $2::uuid`, [tenantId, designation.id]);
  const waitingConfirmation = call(confirmer, "/" + pending.id + "/confirm", { reason: "Conferência de teste", stateHash: pending.stateHash });
  let waitedForDesignation = false;
  try {
    waitedForDesignation = await kit.waitLockWaiters(1);
  } finally {
    await migrationClient.query("COMMIT");
  }
  const lockedRefusal = await waitingConfirmation;
  assert.equal(waitedForDesignation, true, "A confirmação precisa esperar a designação travada");
  assert.equal(lockedRefusal.status, 403);
  assert.deepEqual(lockedRefusal.body, { error: "confirmer_not_independent" });
  assert.deepEqual(await snapshot(), beforeLockedRefusal);
  assert.deepEqual(await owner.$queryRaw`SELECT status, approval_basis, confirmer_designation_id FROM provider_change_requests
    WHERE tenant_id = ${tenantId}::uuid AND id = ${request.id}::uuid`, rows);

  const definitions = await owner.$queryRaw<Array<{ name: string; definition: string; validated: boolean }>>`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS validated
    FROM pg_constraint WHERE conrelid = 'provider_change_requests'::regclass
      AND conname IN ('provider_change_requests_confirmer_designation_fkey', 'provider_change_requests_designation_ck')
    ORDER BY conname`;
  assert.deepEqual(definitions.map(row => ({ ...row, definition: row.definition.replace(/\s+/g, " ").trim() })), [
    { name: "provider_change_requests_confirmer_designation_fkey", validated: true,
      definition: "FOREIGN KEY (tenant_id, confirmer_designation_id) REFERENCES provider_change_confirmers(tenant_id, id) ON DELETE RESTRICT" },
    { name: "provider_change_requests_designation_ck", validated: true,
      definition: "CHECK (((confirmer_designation_id IS NULL) OR (approval_basis = 'second_user'::text)))" },
  ]);
  const security = await owner.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
    FROM pg_class WHERE oid = 'provider_change_requests'::regclass`;
  assert.deepEqual(security, [{ enabled: true, forced: true }]);
});
