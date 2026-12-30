import "dotenv/config";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import express from "express";
import { Client } from "pg";
import { openPrismaKit, type PrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { PROVISIONED_GLOBAL_ROLE_KEYS } from "./helpers/shared-global-roles.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// Banco próprio, só migrado, sem semente. A API roda com um papel sem BYPASSRLS; o dono da base só semeia, lê e
// provoca as corridas segurando a linha do pedido.

const path = "/api/v1/provider-change-requests";
const reason = "Troca da conta combinada";
const decision = "Conferi os dados da conta";
const production = { kind: "payment", environment: "production" } as const;
const liveKey = () => ["sk", "live", randomBytes(16).toString("hex")].join("_");
const refused = (status: number, error: string) => ({ status, body: { error } });
const confirmerConflict = (reason: string) => ({
  status: 409, body: { error: { code: "CONFLICT", reason, message: "Conflict." } },
});

type Row = Record<string, any>;

test("F3b pedidos de mudança da conta de pagamento em banco migrado sem semente", { timeout: 900_000 }, async t => {
  assert.ok(process.env.DATABASE_URL, "O arquivo exige o PostgreSQL de backend-postgres");
  Object.assign(process.env, { CORE_SAAS_PERSISTENCE: "prisma", NODE_ENV: "test", LOG_LEVEL: "silent" });
  const singleton = globalThis as { prisma?: unknown };
  const previousClient = singleton.prisma;
  let kit: PrismaKit | undefined;
  let checks: Client | undefined;
  const servers: Server[] = [];
  t.after(async () => {
    await Promise.all(servers.map(closeServer));
    await checks?.end();
    singleton.prisma = previousClient;
    await kit?.close();
  });
  kit = await openPrismaKit(process.env.DATABASE_URL, "f3b");
  const { owner, one, rows, hold, waitLockWaiters, role } = kit;
  singleton.prisma = role.client;

  const [{ env }, { withTenantRls }, { attachAuthenticatedActor }, { signAccessToken }, { createProviderRouter }, vault, { EnvVaultKeyProvider }] =
    await Promise.all([
      import("../src/config/env.js"),
      import("../src/database/rls.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/provider-connections/provider.routes.js"),
      import("../src/modules/provider-connections/provider-connections.vault.js"),
      import("../src/modules/subscription-billing/vault/vault-keys.js"),
    ]);
  Object.assign(env, { CORE_SAAS_PERSISTENCE: "prisma", BILLING_VAULT_KEY: randomBytes(32).toString("base64"), BILLING_VAULT_KEY_VERSION: 1 });
  const vaultKey = new EnvVaultKeyProvider(env).current()!;
  await provisionMigrationGrants(owner, PROVISIONED_GLOBAL_ROLE_KEYS, grantStatements("20261230160100_provider_permissions"));
  await provisionMigrationGrants(owner, ["super_admin"], grantStatements("20260905000000_plat_permissoes_de_organizacao"));
  const platform = await owner.tenant.upsert({ where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" } });

  const databaseUrl = new URL(process.env.DATABASE_URL);
  databaseUrl.pathname = "/" + (await one("SELECT current_database() AS name")).name;
  checks = new Client({ connectionString: databaseUrl.toString() });
  await checks.connect();
  const db = checks;

  const createGroup = async () => (await owner.economicGroup.create({ data: { name: "Grupo " + randomUUID() } })).id as string;

  async function organization({ inGroup = true, hasDefault = true } = {}) {
    const tenant_id = randomUUID();
    const groupId = await createGroup();
    const yardIds = [randomUUID(), randomUUID()].sort();
    await owner.tenant.create({ data: { id: tenant_id, name: "Organização F3b", slug: tenant_id, status: "active" } });
    const branchId = await insertFilialSql(owner, tenant_id);
    await owner.yard.createMany({ data: yardIds.map(id => ({ id, tenant_id, branch_id: branchId, name: "Pátio F3b", address: "Rua de teste", active: true })) });
    if (inGroup) await owner.economicGroupMember.create({ data: { tenant_id, group_id: groupId, valid_from: new Date("2020-01-01T00:00:00Z") } });

    async function person(name: string, roleKey: string | null, options: { group?: string; status?: string; identityId?: string } = {}) {
      const id = randomUUID();
      const email = id + "@example.invalid";
      await owner.user.create({ data: { id, tenant_id, name, email, status: options.status ?? "active" } });
      if (roleKey) {
        const globalRole = await owner.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey } });
        await owner.userRoleAssignment.create({ data: { tenant_id, user_id: id, role_id: globalRole.id } });
      }
      const identity = options.identityId ?? randomUUID();
      if (options.group || options.identityId) {
        if (!options.identityId) await owner.$executeRaw`INSERT INTO auth_identities (id) VALUES (${identity}::uuid)`;
        await owner.$executeRaw`INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
          VALUES (${identity}::uuid, ${tenant_id}::uuid, ${id}::uuid, 'backfill')`;
      }
      if (options.group) {
        await owner.$executeRaw`INSERT INTO economic_group_managers (tenant_id, group_id, identity_id)
          VALUES (${platform.id}::uuid, ${options.group}::uuid, ${identity}::uuid)`;
      }
      const session = await owner.authSession.create({ data: {
        tenant_id, user_id: id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 1_800_000),
      } });
      return { id, identity, token: await signAccessToken({ tenant_id, user_id: id, email, session_id: session.id, roles: [] }) };
    }
    const admin = await person("admin", "tenant_admin");
    const otherAdmin = await person("outro admin", "tenant_admin");
    const manager = await person("gestor", "operator", { group: groupId });
    const secondManager = await person("segundo gestor", "operator", { group: groupId });

    async function connection(status: "draft" | "active", isDefault = false) {
      const id = randomUUID();
      await owner.providerConnection.create({ data: {
        id, tenant_id, label: "Conta F3b", ...production, provider: "stripe", status, is_default: isDefault, created_by: admin.id,
        ...(status === "active" ? { activated_by: admin.id, activated_at: new Date() } : {}),
      } });
      const rowId = randomUUID();
      const sealed = vault.sealProviderCredential(liveKey(), vaultKey, { tenantId: tenant_id, connectionId: id, kind: "api_token", rowId });
      await owner.providerConnectionCredential.create({ data: {
        id: rowId, tenant_id, connection_id: id, kind: "api_token", ciphertext: sealed.ciphertext, iv: sealed.iv,
        auth_tag: sealed.authTag, key_version: sealed.keyVersion, last4: sealed.last4, created_by: admin.id,
      } });
      return id;
    }
    const current = await connection("active", hasDefault);
    const next = await connection("active");
    const draft = await connection("draft");
    const assignCurrent = () => owner.yardProviderAssignment.create({ data: {
      tenant_id, yard_id: yardIds[0], ...production, connection_id: current, assigned_by: admin.id,
    } });

    let baseUrl: Promise<string> | undefined;
    async function call(who: { token: string }, suffix = "", body?: Row, headers: Row = {}, collection = path) {
      if (!baseUrl) {
        const server = express().use(express.json())
          .use("/api/v1", attachAuthenticatedActor(), createProviderRouter()).listen(0, "127.0.0.1");
        servers.push(server);
        baseUrl = getBaseUrl(server);
      }
      return requestJson(await baseUrl, collection + suffix, {
        method: body === undefined ? "GET" : "POST", body, headers: { ...headers, authorization: "Bearer " + who.token },
      }) as Promise<{ status: number; body: any }>;
    }
    const create = (who: { token: string }, change: Row, headers?: Row) =>
      call(who, "", { clientActionId: randomUUID(), reason, ...change }, headers);
    const confirm = (who: { token: string }, request: Row) =>
      call(who, `/${request.id}/confirm`, { reason: decision, stateHash: request.stateHash });
    const pending = async (change: Row, who = admin) => {
      const created = await create(who, change);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.status, "pending");
      return created.body as Row;
    };
    const request = (id: string) => one("SELECT * FROM provider_change_requests WHERE id = $1::uuid", id);
    const target = async () => ({
      connections: await rows("SELECT id, status, is_default, updated_at FROM provider_connections WHERE tenant_id = $1::uuid ORDER BY id", tenant_id),
      credentials: await rows("SELECT id, connection_id, revoked_at FROM provider_connection_credentials WHERE tenant_id = $1::uuid ORDER BY id", tenant_id),
      assignments: await rows("SELECT id, yard_id, connection_id, ended_at FROM yard_provider_assignments WHERE tenant_id = $1::uuid ORDER BY id", tenant_id),
    });
    const audits = async (action?: string) => (await rows(
      "SELECT action, actor_user_id, entity, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND entity LIKE 'provider%' ORDER BY created_at, id", tenant_id))
      .filter(row => !action || row.action === action);
    const notices = () => rows(
      "SELECT recipient_user_id, type, severity, metadata FROM notifications WHERE tenant_id = $1::uuid ORDER BY recipient_user_id", tenant_id);
    const changes = {
      activate: { operation: "activate_connection", connectionId: draft },
      setDefault: { operation: "set_default", connectionId: next },
      rotate: { operation: "rotate_credential", connectionId: current, credentialKind: "api_token", value: liveKey() },
      assign: { operation: "assign_yards", connectionId: next, yardIds },
      end: { operation: "end_assignments", yardIds: [yardIds[0]] },
    };
    async function assertApplied(name: keyof typeof changes) {
      const state = await target();
      const byId = (id: string) => state.connections.find(row => row.id === id)!;
      const live = state.assignments.filter(row => row.ended_at === null).map(row => [row.yard_id, row.connection_id]).sort();
      if (name === "activate") assert.equal(byId(draft).status, "active");
      if (name === "setDefault") assert.deepEqual([byId(current).is_default, byId(next).is_default], [false, true]);
      if (name === "assign") assert.deepEqual(live, yardIds.map(id => [id, next]));
      if (name === "end") assert.deepEqual(live, []);
      if (name === "rotate") {
        const [row, ...others] = await rows(`SELECT * FROM provider_connection_credentials
          WHERE connection_id = $1::uuid AND revoked_at IS NULL`, current);
        assert.equal(others.length, 0);
        const opened = vault.openProviderCredential({
          ciphertext: Buffer.from(row.ciphertext), iv: Buffer.from(row.iv), authTag: Buffer.from(row.auth_tag), keyVersion: row.key_version,
        }, vaultKey, { tenantId: tenant_id, connectionId: current, kind: "api_token", rowId: row.id });
        assert.equal(opened.reveal(), changes.rotate.value);
        assert.equal(state.credentials.filter(item => item.connection_id === current).length, 2);
      }
    }
    return {
      tenant_id, groupId, yardIds, admin, otherAdmin, manager, secondManager, current, next, draft, changes,
      person, assignCurrent, call, create, confirm, pending, request, target, audits, notices, assertApplied,
    };
  }

  const revokeMark = (userId: string) => owner.$executeRaw`UPDATE economic_group_managers SET revoked_at = now()
    WHERE identity_id = (SELECT identity_id FROM auth_identity_links WHERE user_id = ${userId}::uuid)`;
  const age = (id: string) => owner.$executeRaw`UPDATE provider_change_requests
    SET proposed_at = proposed_at - interval '25 hours', expires_at = expires_at - interval '25 hours' WHERE id = ${id}::uuid`;
  const secretColumns = (row: Row) => [row.pending_ciphertext, row.pending_iv, row.pending_auth_tag, row.pending_key_version];
  const noSecret = [null, null, null, null];

  await t.test("T-FDC-03/04: nada muda no pedido; o gestor do grupo confirma e a mudança entra uma vez, nas cinco operações", async () => {
    for (const name of ["activate", "setDefault", "rotate", "assign", "end"] as const) {
      const org = await organization();
      await org.assignCurrent();
      const before = await org.target();
      const created = await org.pending(org.changes[name]);
      assert.deepEqual(await org.target(), before, name);
      const row = await org.request(created.id);
      assert.equal(row.expires_at.getTime() - row.proposed_at.getTime(), 86_400_000);
      assert.equal(secretColumns(row).every(value => value !== null), name === "rotate");

      assert.deepEqual(await org.confirm(org.manager, created), { status: 200, body: { id: created.id, status: "applied" } }, name);
      await org.assertApplied(name);
      const applied = await org.request(created.id);
      assert.deepEqual([applied.status, applied.approval_basis, applied.proposed_by, applied.decided_by, applied.decision_reason, ...secretColumns(applied)],
        ["applied", "second_user", org.admin.id, org.manager.id, decision, ...noSecret]);
      const acts = (await org.audits()).filter(item => item.action !== "provider_change.requested");
      assert.equal(acts.length, name === "assign" ? 3 : 2, name);
      for (const { actor_user_id, metadata } of acts) {
        assert.deepEqual([actor_user_id, metadata.changeRequestId, metadata.proposedBy, metadata.decidedBy, metadata.approvalBasis],
          [org.manager.id, created.id, org.admin.id, org.manager.id, "second_user"]);
      }
      const after = await org.target();
      assert.deepEqual(await org.confirm(org.secondManager, created), refused(409, "request_not_pending"));
      assert.deepEqual(await org.target(), after);
    }
  });

  await t.test("T-FDC-02: sob papel sem BYPASSRLS, a organização B não vê, não altera e não grava pedido de A", async () => {
    const [a, b] = [await organization(), await organization()];
    const created = await a.pending(a.changes.setDefault);
    const count = (tenantId: string) => withTenantRls(role.client, tenantId, tx => tx.providerChangeRequest.count({ where: { id: created.id } }));
    assert.equal(await count(a.tenant_id), 1);
    assert.equal(await count(b.tenant_id), 0);
    assert.equal(await role.client.providerChangeRequest.count(), 0, "sem organização no contexto não há linha");
    const changed = await withTenantRls(role.client, b.tenant_id, tx =>
      tx.$executeRaw`UPDATE provider_change_requests SET status = 'cancelled' WHERE id = ${created.id}::uuid`);
    assert.equal(changed, 0);
    await assert.rejects(withTenantRls(role.client, b.tenant_id, tx => tx.$executeRaw`
      INSERT INTO provider_change_requests (tenant_id, operation, kind, environment, connection_id, expected_state, state_hash,
        request_digest, client_action_id, reason, proposed_by, expires_at)
      SELECT ${a.tenant_id}::uuid, 'set_default', 'payment', 'production', ${a.current}::uuid, '{}'::jsonb, repeat('a', 64),
        repeat('b', 64), gen_random_uuid(), 'Motivo de teste', ${a.admin.id}::uuid, now() + interval '24 hours'`), /row-level security/);

    assert.deepEqual(await b.call(b.admin), { status: 200, body: [] });
    assert.deepEqual(await b.confirm(b.manager, created), refused(404, "change_request_not_found"));
    assert.deepEqual(await b.call(b.admin, `/${created.id}/cancel`, { reason: decision }), refused(404, "change_request_not_found"));
    assert.equal((await a.request(created.id)).status, "pending");
  });

  await t.test("T-FDC-05/14: quem pediu e o usuário comum não confirmam, e o alvo fica igual", async () => {
    const org = await organization();
    const olderAdmin = await org.person("admin criado antes do pedido", "tenant_admin");
    const delegate = await org.person("delegado", "operator");
    const permission = await owner.permission.findUniqueOrThrow({ where: { key: "provider_connections:manage" } });
    await owner.userPermissionGrant.create({ data: {
      tenant_id: org.tenant_id, user_id: delegate.id, permission_id: permission.id, effect: "allow", starts_at: new Date(),
      reason, created_by: org.admin.id, updated_by: org.admin.id,
    } });
    await owner.userAccessScope.createMany({ data: org.yardIds.map(yard_id => ({
      tenant_id: org.tenant_id, user_id: delegate.id, scope_type: "YARD", yard_id, created_by: org.admin.id, updated_by: org.admin.id,
    })) });
    const before = await org.target();
    const created = await org.pending(org.changes.assign);
    assert.deepEqual(await org.confirm(org.admin, created), refused(409, "same_actor"));
    for (const common of [org.otherAdmin, olderAdmin, delegate]) {
        assert.deepEqual(await org.confirm(common, created), refused(403, "confirmer_not_independent"));
    }
    assert.equal((await org.request(created.id)).status, "pending");
    assert.deepEqual(await org.target(), before);
  });

  await t.test("F3b a sessão do delegado só repete proposta dentro do recorte vigente", async () => {
    const org = await organization();
    const delegate = await org.person("delegado", "operator");
    const permission = await owner.permission.findUniqueOrThrow({ where: { key: "provider_connections:manage" } });
    await owner.userPermissionGrant.create({ data: {
      tenant_id: org.tenant_id, user_id: delegate.id, permission_id: permission.id, effect: "allow", starts_at: new Date(),
      reason, created_by: org.admin.id, updated_by: org.admin.id,
    } });
    const scope = await owner.userAccessScope.create({ data: {
      tenant_id: org.tenant_id, user_id: delegate.id, scope_type: "YARD", yard_id: org.yardIds[0],
      created_by: org.admin.id, updated_by: org.admin.id,
    } });
    const proposal = { ...org.changes.assign, yardIds: [org.yardIds[0]], clientActionId: randomUUID() };
    const created = await org.create(delegate, proposal);
    assert.equal(created.status, 201);
    assert.deepEqual(await org.create(delegate, proposal), { status: 200, body: created.body });

    await owner.userAccessScope.update({ where: { id: scope.id }, data: { yard_id: org.yardIds[1] } });
    const before = { request: await org.request(created.body.id), audits: await org.audits(), notices: await org.notices() };
    assert.deepEqual(await org.create(delegate, proposal), refused(404, "change_request_not_found"));
    assert.deepEqual({ request: await org.request(created.body.id), audits: await org.audits(), notices: await org.notices() }, before);
  });

  await t.test("G-03: a marca exige papel na organização do pedido, inclusive na confirmação", async () => {
    const org = await organization();
    const withoutRole = await org.person("gestor sem papel", null, { group: org.groupId });
    const pending = await org.pending(org.changes.rotate);
    const before = await org.target();
    const audits = await org.audits();
    const notices = await org.notices();
    const original = await org.request(pending.id);
    const checkDenied = async () => {
      const responses = [
        await org.create(withoutRole, org.changes.activate),
        await org.call(withoutRole),
        await org.confirm(withoutRole, pending),
        await org.call(withoutRole, `/${pending.id}/cancel`, { reason: decision }),
      ];
      assert.deepEqual(responses, [refused(403, "forbidden"), refused(403, "forbidden"),
        refused(403, "permission_required"), refused(403, "forbidden")]);
    };
    await checkDenied();
    const other = await organization();
    await other.person("mesma identidade", "operator", { identityId: withoutRole.identity });
    await checkDenied();
    const removed = await owner.userRoleAssignment.deleteMany({
      where: { tenant_id: org.tenant_id, user_id: org.manager.id },
    });
    assert.equal(removed.count, 1);
    assert.deepEqual(await org.confirm(org.manager, pending), refused(403, "permission_required"));
    const after = await org.request(pending.id);
    assert.deepEqual([after.status, after.decided_by], ["pending", null]);
    assert.ok(isDeepStrictEqual(secretColumns(after), secretColumns(original)),
      "os campos protegidos do pedido pendente devem permanecer iguais");
    assert.deepEqual(await org.target(), before);
    assert.deepEqual(await org.audits(), audits);
    assert.deepEqual(await org.notices(), notices);
    assert.equal((await org.confirm(org.secondManager, pending)).status, 200);
    await org.assertApplied("rotate");
  });

  await t.test("T-FDC-06: a marca retirada durante a espera pela trava derruba a confirmação com 403", async () => {
    const org = await organization();
    const before = await org.target();
    const created = await org.pending(org.changes.setDefault);
    const lock = await hold("provider_change_requests", [created.id], "FOR UPDATE");
    const answer = org.confirm(org.manager, created);
    try {
      assert.equal(await waitLockWaiters(1), true, "a confirmação deveria esperar a linha do pedido");
      await revokeMark(org.manager.id);
    } finally {
      lock.release();
      await lock.done;
    }
    assert.deepEqual(await answer, refused(403, "permission_required"));
    assert.equal((await org.request(created.id)).status, "pending");
    assert.deepEqual(await org.target(), before);
  });

  await t.test("T-FDC-07: pedido vencido responde request_expired, vira expirado, apaga o segredo e nada muda", async () => {
    const org = await organization();
    const before = await org.target();
    const created = await org.pending(org.changes.rotate);
    await age(created.id);
    assert.deepEqual(await org.confirm(org.manager, created), refused(409, "request_expired"));
    const row = await org.request(created.id);
    assert.deepEqual([row.status, row.decided_by, ...secretColumns(row)], ["expired", null, ...noSecret]);
    assert.equal((await org.audits("provider_change.expired")).length, 1);
    assert.deepEqual(await org.target(), before);

    const listed = await org.pending(org.changes.setDefault);
    await age(listed.id);
    const { body } = await org.call(org.admin, "?status=pending");
    assert.deepEqual(body, []);
    assert.equal((await org.request(listed.id)).status, "expired");
  });

  await t.test("T-FDC-07: prazo cruzado enquanto a confirmação espera a linha do pedido", async () => {
    const org = await organization();
    const before = await org.target();
    const created = await org.pending(org.changes.rotate);
    await db.query("BEGIN");
    let answer: ReturnType<typeof org.confirm> | undefined;
    try {
      await db.query("SELECT id FROM provider_change_requests WHERE id = $1::uuid FOR UPDATE", [created.id]);
      answer = org.confirm(org.manager, created);
      assert.equal(await waitLockWaiters(1), true, "a confirmação deve ter começado antes da nova data-limite");
      // Reposiciona a janela exatamente no instante atual do banco enquanto a rota está na trava.
      await db.query(`
        WITH cutoff AS MATERIALIZED (SELECT clock_timestamp() AS at_time)
        UPDATE provider_change_requests
        SET proposed_at = cutoff.at_time - interval '24 hours', expires_at = cutoff.at_time
        FROM cutoff WHERE id = $1::uuid
      `, [created.id]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      if (answer) await answer;
      throw error;
    }
    assert.deepEqual(await answer, refused(409, "request_expired"));
    const row = await org.request(created.id);
    assert.deepEqual([row.status, ...secretColumns(row)], ["expired", ...noSecret]);
    assert.deepEqual(await org.target(), before);
    assert.deepEqual(await org.notices(), []);
  });

  await t.test("T-FDC-08: dois gestores confirmam ao mesmo tempo; um aplica, o outro recebe request_not_pending", async () => {
    const org = await organization();
    const created = await org.pending(org.changes.setDefault);
    const lock = await hold("provider_change_requests", [created.id], "FOR UPDATE");
    const answers = [org.manager, org.secondManager].map(who => org.confirm(who, created));
    try {
      assert.equal(await waitLockWaiters(2), true, "as duas confirmações deveriam esperar a mesma linha");
    } finally {
      lock.release();
      await lock.done;
    }
    const results = (await Promise.all(answers)).sort((a, b) => a.status - b.status);
    assert.deepEqual(results, [{ status: 200, body: { id: created.id, status: "applied" } }, refused(409, "request_not_pending")]);
    assert.equal((await org.audits("provider_change.applied")).length, 1);
    assert.equal((await org.audits("provider_connection.default_changed")).length, 1);
    await org.assertApplied("setDefault");
  });

  await t.test("G-01: dois pedidos para padrões distintos com retrato vazio aplicam uma única vez", async () => {
    const org = await organization({ hasDefault: false });
    const before = await org.target();
    const firstRequest = await org.pending(org.changes.setDefault);
    const secondRequest = await org.pending({ operation: "set_default", connectionId: org.current });
    const { changeRequestTransaction, withProviderChangeTransaction } =
      await import("../src/modules/provider-connections/provider-change-requests-prisma.repository.js");
    const { CommittedRefusal, ProviderChangeRequestsService } =
      await import("../src/modules/provider-connections/provider-change-requests.service.js");

    let firstReady!: () => void;
    const atFirstWrite = new Promise<void>(resolve => { firstReady = resolve; });
    let secondReady!: () => void;
    const secondReachedBarrier = new Promise<void>(resolve => { secondReady = resolve; });

    const confirm = (userId: string, request: Row, beforeWrite: () => Promise<void>, onSelectionLock?: () => void) =>
      withProviderChangeTransaction(role.client, org.tenant_id, tx => {
        const actor = { tenantId: org.tenant_id, userId, roles: ["operator"] };
        const repository = changeRequestTransaction(tx, actor, new EnvVaultKeyProvider(env));
        const instrumented = new Proxy(repository, {
          get(target, property, receiver) {
            const method = Reflect.get(target, property, receiver);
            if (property === "lockDefaultSelection" && onSelectionLock) {
              return () => {
                const locking = method();
                onSelectionLock();
                return locking;
              };
            }
            if (property === "setDefault") {
              return async (...args: Parameters<typeof repository.setDefault>) => {
                await beforeWrite();
                await repository.setDefault(...args);
              };
            }
            return method;
          },
        });
        return new ProviderChangeRequestsService(instrumented, actor, new EnvVaultKeyProvider(env), {
          authorize: async () => "organization",
          recognizeGroupManager: async () => true,
        }).confirm(request.id, { reason: decision, stateHash: request.stateHash });
      });

    // Segura o primeiro após validar o retrato. Com a trava, o segundo sinaliza ao pedi-la.
    // Sem a trava, ele só sinaliza depois de validar o próprio retrato vazio e aguarda o commit antes de escrever.
    const first = confirm(org.manager.id, firstRequest, async () => {
      firstReady();
      await secondReachedBarrier;
    });
    await Promise.race([atFirstWrite, first]);
    const second = confirm(org.secondManager.id, secondRequest, async () => {
      secondReady();
      await first;
    }, secondReady).finally(secondReady);

    const [applied, stale] = await Promise.all([first, second]);
    assert.deepEqual(applied, { id: firstRequest.id, status: "applied" });
    assert.deepEqual(stale, new CommittedRefusal(409, "state_changed"));
    assert.deepEqual(
      [(await org.request(firstRequest.id)).status, (await org.request(secondRequest.id)).status], ["applied", "stale"],
    );
    const after = await org.target();
    assert.deepEqual(after.connections.filter(row => row.is_default).map(row => row.id), [org.next]);
    assert.deepEqual(after.connections.find(row => row.id === org.current), before.connections.find(row => row.id === org.current));
    assert.equal((await org.audits("provider_connection.default_changed")).length, 1);
    assert.equal((await org.audits("provider_change.applied")).length, 1);
    assert.equal((await org.audits("provider_change.stale")).length, 1);
  });

  await t.test("T-FDC-09: alvo alterado depois do pedido responde state_changed, o pedido fica velho e nada é aplicado", async () => {
    const alterations = {
      activate: (org: Row) => owner.$executeRaw`UPDATE provider_connections SET updated_at = now() WHERE id = ${org.draft}::uuid`,
      rotate: (org: Row) => owner.$executeRaw`UPDATE provider_connection_credentials SET revoked_at = now() WHERE connection_id = ${org.current}::uuid`,
      setDefault: (org: Row) => owner.$executeRaw`UPDATE provider_connections SET is_default = false WHERE id = ${org.current}::uuid`,
      assign: (org: Row) => org.assignCurrent(),
    };
    for (const name of ["activate", "rotate", "setDefault", "assign"] as const) {
      const org = await organization();
      const created = await org.pending(org.changes[name]);
      await alterations[name](org);
      const before = await org.target();
      assert.deepEqual(await org.confirm(org.manager, created), refused(409, "state_changed"), name);
      const row = await org.request(created.id);
      assert.deepEqual([row.status, row.decided_by, row.approval_basis, ...secretColumns(row)], ["stale", org.manager.id, null, ...noSecret]);
      assert.deepEqual(await org.target(), before);
      assert.equal((await org.audits("provider_change.applied")).length, 0);
      assert.equal((await org.audits("provider_change.stale")).length, 1);
    }
  });

  await t.test("T-FDC-10: falha ao gravar o aviso desfaz alvo, trilha e encerramento", async () => {
    const org = await organization();
    const before = await org.target();
    const created = await org.pending(org.changes.setDefault);
    await owner.$executeRawUnsafe("ALTER TABLE notifications ADD CONSTRAINT f3b_injected CHECK (type <> 'provider_change.applied') NOT VALID");
    try {
      assert.deepEqual(await org.confirm(org.manager, created), refused(500, "provider_storage_error"));
    } finally {
      await owner.$executeRawUnsafe("ALTER TABLE notifications DROP CONSTRAINT f3b_injected");
    }
    assert.deepEqual(await org.target(), before);
    assert.deepEqual((await org.audits()).map(row => row.action), ["provider_change.requested"]);
    assert.deepEqual(await org.notices(), []);
    assert.equal((await org.request(created.id)).status, "pending");
    assert.equal((await org.confirm(org.manager, created)).status, 200);
  });

  await t.test("T-FDC-12: o segredo só existe cifrado e some ao aplicar, cancelar, expirar e ficar velho", async () => {
    const org = await organization();
    const secret = org.changes.rotate.value;
    const answers: unknown[] = [];
    const macs: Buffer[] = [];
    for (const end of ["cancel", "expire", "stale", "apply"] as const) {
      const created = await org.pending(org.changes.rotate);
      const open = await org.request(created.id);
      assert.ok(secretColumns(open).every(value => value !== null));
      macs.push(Buffer.from(open.value_mac));
      answers.push(created, (await org.call(org.admin)).body);
      if (end === "cancel") answers.push((await org.call(org.admin, `/${created.id}/cancel`, { reason: decision })).body);
      if (end === "expire") await age(created.id);
      if (end === "stale") await owner.$executeRaw`UPDATE provider_connections SET updated_at = now() WHERE id = ${org.current}::uuid`;
      if (end !== "cancel") answers.push((await org.confirm(org.manager, created)).body);
      const closed = await org.request(created.id);
      assert.deepEqual([closed.status, ...secretColumns(closed)],
        [{ cancel: "cancelled", expire: "expired", stale: "stale", apply: "applied" }[end], ...noSecret]);
    }
    answers.push((await org.call(org.admin)).body);
    const stored = await rows(`
      SELECT to_jsonb(r) - 'value_mac' AS content FROM provider_change_requests r WHERE tenant_id = $1::uuid
      UNION ALL SELECT to_jsonb(a) FROM audit_logs a WHERE tenant_id = $1::uuid
      UNION ALL SELECT to_jsonb(n) FROM notifications n WHERE tenant_id = $1::uuid`, org.tenant_id);
    assert.ok(stored.length > 8);
    const text = JSON.stringify([answers, stored]);
    for (const value of [Buffer.from(secret), ...macs]) {
      assert.ok(!text.includes(value.toString("hex")) && !text.includes(value.toString("base64")));
    }
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes("last4"), "os quatro últimos ficam só na credencial");
    const digests = await rows("SELECT request_digest FROM provider_change_requests WHERE tenant_id = $1::uuid", org.tenant_id);
    for (const { request_digest } of digests) assert.ok(!JSON.stringify(answers).includes(request_digest));
  });

  await t.test("T-FDC-15/17: o gestor do grupo aplica na criação; cada outro administrador ativo recebe um aviso", async () => {
    const org = await organization();
    await org.person("admin inativo", "tenant_admin", { status: "inactive" });
    const created = await org.create(org.manager, org.changes.setDefault);
    assert.deepEqual([created.status, created.body.status], [201, "applied"]);
    await org.assertApplied("setDefault");
    const row = await org.request(created.body.id);
    assert.deepEqual([row.approval_basis, row.proposed_by, row.decided_by], ["group_manager", org.manager.id, org.manager.id]);
    const metadata = { requestId: row.id, operation: "set_default", ...production, approvalBasis: "group_manager" };
    assert.deepEqual(await org.notices(), [org.admin.id, org.otherAdmin.id].sort().map(id =>
      ({ recipient_user_id: id, type: "provider_change.applied_by_group_manager", severity: "warning", metadata })));

    const markedAdmin = await org.person("admin gestor", "tenant_admin", { group: org.groupId });
    assert.equal((await org.create(markedAdmin, org.changes.activate)).body.status, "applied");
    const second = (await org.notices()).filter(item => item.metadata.operation === "activate_connection");
    assert.deepEqual(second.map(item => item.recipient_user_id), [org.admin.id, org.otherAdmin.id].sort(), "quem decidiu não recebe");
  });

  await t.test("T-FDC-16: marca retirada, de outro grupo, organização fora do grupo e afirmação do cliente: o pedido nasce pendente", async () => {
    const org = await organization();
    const revoked = await org.person("marca retirada", "tenant_admin", { group: org.groupId });
    await revokeMark(revoked.id);
    const foreignMark = await org.person("marca de outro grupo", "tenant_admin", { group: await createGroup() });
    const outside = await organization({ inGroup: false });
    const loneMark = await outside.person("organização fora do grupo", "tenant_admin", { group: outside.groupId });
    const claims = { groupManager: true, approvalBasis: "group_manager", status: "applied", roles: ["group_manager"], proposedBy: randomUUID() };
    const before = [await org.target(), await outside.target()];

    await org.pending(org.changes.setDefault, revoked);
    await org.pending(org.changes.activate, foreignMark);
    await outside.pending(outside.changes.setDefault, loneMark);
    const claimed = await org.create(org.admin, { ...org.changes.assign, ...claims }, { "x-user-role": "group_manager", "x-group-manager": "true" });
    assert.deepEqual([claimed.status, claimed.body.status], [201, "pending"]);
    assert.equal((await org.request(claimed.body.id)).proposed_by, org.admin.id);
    assert.deepEqual([await org.target(), await outside.target()], before);
  });

  await t.test("T-FDC-25: um pendente por alvo, também em corrida; lotes de pátios podem coexistir", async () => {
    const org = await organization();
    await org.pending(org.changes.setDefault);
    assert.deepEqual(await org.create(org.otherAdmin, org.changes.setDefault), refused(409, "request_already_pending"));
    const raced = await Promise.all([org.admin, org.otherAdmin].map(who => org.create(who, org.changes.activate)));
    assert.deepEqual(raced.map(answer => answer.status).sort(), [201, 409]);
    assert.deepEqual(raced.find(answer => answer.status === 409)?.body, { error: "request_already_pending" });
    for (const yardId of org.yardIds) await org.pending({ ...org.changes.assign, yardIds: [yardId] });
  });

  await t.test("T-FDC-26: mesma ação com outro segredo é conflito, pendente, aplicada ou em corrida", async () => {
    const org = await organization();
    const action = { ...org.changes.rotate, clientActionId: randomUUID() };
    const other = { ...action, value: liveKey() };
    const created = await org.pending(action);
    const replay = await org.create(org.admin, action);
    assert.deepEqual([replay.status, replay.body.id], [200, created.id]);
    assert.deepEqual(await org.create(org.admin, other), refused(409, "idempotency_conflict"));
    assert.equal((await org.confirm(org.manager, created)).status, 200);
    const after = await org.target();
    assert.deepEqual(await org.create(org.admin, other), refused(409, "idempotency_conflict"));
    const late = await org.create(org.admin, action);
    assert.deepEqual([late.status, late.body.id, late.body.status], [200, created.id, "applied"]);
    assert.deepEqual(await org.target(), after);

    const race = await organization();
    const shared = { ...race.changes.rotate, clientActionId: randomUUID() };
    const values = [shared.value, liveKey()];
    const answers = await Promise.all(values.map(value => race.create(race.admin, { ...shared, value })));
    assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 409]);
    const saved = await rows("SELECT request_digest FROM provider_change_requests WHERE tenant_id = $1::uuid", race.tenant_id);
    assert.equal(saved.length, 1);

    // O resumo do pedido não depende do valor: a diferença de segredo só aparece na marca.
    const twin = await organization();
    const digests: string[] = [];
    for (const value of values) {
      const { id } = await twin.pending({ ...twin.changes.rotate, value });
      digests.push((await twin.request(id)).request_digest);
      await twin.call(twin.admin, `/${id}/cancel`, { reason: decision });
    }
    assert.equal(digests[0], digests[1]);
  });

  await t.test("T-CDA-03/04/05/06/08: designação em sessão persistida conserva uma linha viva e o histórico", async () => {
    const org = await organization();
    const other = await organization();
    const person = await org.person("confirmador", "operator");
    const collection = "/api/v1/provider-change-confirmers";
    const designate = (userId: string) => org.call(org.manager, "", { userId, reason }, {}, collection);
    assert.deepEqual(await designate(org.manager.id), confirmerConflict("self_designation"));
    await assert.rejects(db.query(
      `INSERT INTO provider_change_confirmers (tenant_id, user_id, designated_basis, designated_by, designated_group_id, reason)
       VALUES ($1::uuid, $2::uuid, 'group_manager', $2::uuid, $3::uuid, $4)`,
      [org.tenant_id, org.manager.id, org.groupId, reason],
    ), { code: "23514", constraint: "provider_change_confirmers_not_self_ck" });
    await assert.rejects(db.query(
      `INSERT INTO provider_change_confirmers (tenant_id, user_id, designated_basis, designated_by, reason)
       VALUES ($1::uuid, $2::uuid, 'platform', $3::uuid, $4)`,
      [org.tenant_id, person.id, org.manager.id, reason],
    ), { code: "23514", constraint: "provider_change_confirmers_designator_ck" });
    assert.deepEqual(await designate(other.admin.id), refused(404, "user_not_found"));
    await owner.user.update({ where: { id: person.id }, data: { status: "inactive" } });
    assert.deepEqual(await designate(person.id), refused(422, "user_inactive"));
    await owner.user.update({ where: { id: person.id }, data: { status: "active" } });

    const results = await Promise.all([designate(person.id), designate(person.id)]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    const id = results.find(result => result.status === 201)?.body.id;
    assert.ok(id);
    assert.deepEqual(await other.call(other.admin, "", undefined, {}, collection), { status: 200, body: [] });
    const revoke = () => org.call(org.manager, `/${id}/revoke`, { reason: decision }, {}, collection);
    assert.equal((await revoke()).status, 200);
    assert.deepEqual(await revoke(), confirmerConflict("confirmer_not_live"));
    const renewed = await designate(person.id);
    assert.equal(renewed.status, 201);
    assert.notEqual(renewed.body.id, id);
    const saved = await owner.providerChangeConfirmer.findMany({
      where: { tenant_id: org.tenant_id, user_id: person.id },
    });
    assert.equal(saved.length, 2);
    assert.equal(saved.find(row => row.id === id)?.revoke_reason, decision);
    assert.equal(saved.find(row => row.id === renewed.body.id)?.revoked_at, null);
  });

  await t.test("T-CDA-11: o banco recusa designador, grupo ou revogação incoerentes", async () => {
    const org = await organization();
    const person = await org.person("confirmador", "operator");
    const insert = (basis: string, designator: string | null, group: string | null) => db.query(
      `INSERT INTO provider_change_confirmers (tenant_id, user_id, designated_basis, designated_by, designated_group_id, reason)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
      [org.tenant_id, person.id, basis, designator, group, reason],
    );
    for (const rejected of [
      ["group_manager", null, org.groupId],
      ["group_manager", org.manager.id, null],
      ["platform", org.manager.id, null],
    ] as const) {
      await assert.rejects(insert(...rejected), { code: "23514", constraint: "provider_change_confirmers_designator_ck" });
    }

    const { status, body } = await org.call(org.manager, "", { userId: person.id, reason }, {}, "/api/v1/provider-change-confirmers");
    assert.equal(status, 201);
    // O motivo atende ao CHECK de comprimento. A inconsistência está só na revogação.
    await assert.rejects(db.query(
      "UPDATE provider_change_confirmers SET revoked_at = clock_timestamp(), revoke_reason = $3 WHERE tenant_id = $1::uuid AND id = $2::uuid",
      [org.tenant_id, body.id, decision],
    ), { code: "23514", constraint: "provider_change_confirmers_revocation_ck" });
    const saved = await owner.providerChangeConfirmer.findUniqueOrThrow({ where: { id: body.id } });
    assert.deepEqual([saved.revoked_at, saved.revoked_basis, saved.revoked_by, saved.revoke_reason], [null, null, null, null]);
  });

  await t.test("T-CDB-02/03/04: console registra a trilha e o gestor revoga a designacao da plataforma", async () => {
    const org = await organization();
    const home = await organization();
    const confirmer = await org.person("confirmador", "operator");
    const platformActor = await home.person("plataforma", "super_admin");
    const { createPlatformRouter } = await import("../src/modules/platform/platform.routes.js");
    const server = express().use(express.json()).use("/api/v1/platform", attachAuthenticatedActor(), createPlatformRouter())
      .listen(0, "127.0.0.1");
    servers.push(server);
    const baseUrl = await getBaseUrl(server);
    const collection = "/api/v1/platform/tenants/" + org.tenant_id + "/provider-change-confirmers";
    const post = (target: string, body: Row) => requestJson(baseUrl, target, {
      method: "POST", body, headers: { authorization: "Bearer " + platformActor.token },
    });

    assert.deepEqual(await post(collection, { userId: home.admin.id, reason }), refused(404, "user_not_found"));
    const created = await post(collection, { userId: confirmer.id, reason });
    assert.equal(created.status, 201);
    const id = (created.body as Row).id;
    const row = await owner.providerChangeConfirmer.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([row.designated_basis, row.designated_by, row.designated_group_id], ["platform", null, null]);
    const events = await owner.platformAuditLog.findMany({ where: { entity: "provider_change_confirmer", entity_id: id } });
    assert.deepEqual(events.map(event => [event.action, event.actor_user_id, event.tenant_id, event.metadata]),
      [["provider_change_confirmer.designated", platformActor.id, org.tenant_id, {}]]);
    assert.deepEqual((await org.audits("provider_change_confirmer.designated")).map(event => [event.actor_user_id, event.metadata]),
      [[null, { confirmerId: id, confirmerUserId: confirmer.id, designatedBasis: "platform", origin: "platform", actorType: "system" }]]);
    const local = "/api/v1/provider-change-confirmers";
    assert.equal((await org.call(org.manager, "/" + id + "/revoke", { reason: decision }, {}, local)).status, 200);

    const other = await org.call(org.manager, "", { userId: confirmer.id, reason }, {}, local);
    assert.equal(other.status, 201);
    assert.equal((await post(collection + "/" + other.body.id + "/revoke", { reason: decision })).status, 200);
    assert.equal((await owner.providerChangeConfirmer.findUniqueOrThrow({ where: { id: other.body.id } })).revoked_basis, "platform");
  });

  await t.test("T-FDC-34: pedido sem confirmador designado aparece como no_confirmer, sem aviso, e o gestor o confirma", async () => {
    const org = await organization();
    const created = await org.pending(org.changes.setDefault);
    assert.deepEqual(await org.notices(), []);
    assert.deepEqual((await org.audits("provider_change.requested")).map(row => row.metadata.confirmationRecipientUserIds), [[]]);
    const { body } = await org.call(org.admin);
    assert.deepEqual(body.map((row: Row) => [row.id, row.status, row.confirmationAvailability, row.canConfirm]), [[created.id, "pending", "no_confirmer", false]]);
    const managerList = await org.call(org.manager);
    assert.equal(managerList.status, 200);
    assert.deepEqual(managerList.body.map((row: Row) => [row.id, row.canConfirm]), [[created.id, true]]);
    assert.equal((await org.confirm(org.manager, created)).status, 200);
    assert.deepEqual((await org.notices()).map(row => [row.recipient_user_id, row.type]),
      [org.admin.id, org.otherAdmin.id].sort().map(id => [id, "provider_change.applied"]));
  });

  await t.test("T-FDC-05/22/26/28/29/30: o banco recusa sozinho o que o serviço nunca grava", async () => {
    const org = await organization();
    const bytes = (size: number) => Buffer.alloc(size, 1);
    const proposed = new Date("2027-01-10T12:00:00Z");
    const hours = (count: number) => new Date(proposed.getTime() + count * 3_600_000);
    const base: Row = {
      tenant_id: org.tenant_id, operation: "set_default", ...production, connection_id: org.next, yard_ids: [], expected_state: "{}",
      state_hash: "a".repeat(64), request_digest: "b".repeat(64), client_action_id: randomUUID(), reason, proposed_by: org.admin.id,
      proposed_at: proposed, expires_at: hours(24), status: "cancelled",
    };
    const applied = { status: "applied", approval_basis: "second_user", decided_by: org.manager.id, decided_at: hours(1) };
    const rotation = { operation: "rotate_credential", credential_kind: "api_token", value_mac: bytes(32), value_mac_key_version: 1 };
    const sealed = { pending_ciphertext: bytes(20), pending_iv: bytes(12), pending_auth_tag: bytes(16), pending_key_version: 1 };
    // Cada tentativa é desfeita. Devolve o nome da restrição que recusou, ou null se o banco aceitou.
    const refusedBy = async (overrides: Row): Promise<string | null> => {
      const row = { ...base, ...overrides };
      const names = Object.keys(row);
      await db.query("BEGIN");
      try {
        await db.query(`INSERT INTO provider_change_requests (${names.join(", ")}) VALUES (${names.map((_, i) => "$" + (i + 1)).join(", ")})`,
          Object.values(row));
        return null;
      } catch (error) {
        return String((error as { constraint?: string }).constraint).replace("provider_change_requests_", "");
      } finally {
        await db.query("ROLLBACK");
      }
    };

    const accepted: Record<string, Row> = {
      cancelado: {}, "aplicado por segunda pessoa": applied,
      "aplicado pelo gestor": { ...applied, approval_basis: "group_manager", decided_by: org.admin.id },
      "troca pendente": { ...rotation, ...sealed, status: "pending" }, "troca encerrada": rotation,
      "encerrar pátios": { operation: "end_assignments", connection_id: null, yard_ids: [org.yardIds[0]] },
    };
    for (const [name, overrides] of Object.entries(accepted)) assert.equal(await refusedBy(overrides), null, name);

    const attempts: [string, Row][] = [
      ["second_user_ck", { ...applied, decided_by: org.admin.id }],
      ["group_manager_ck", { ...applied, approval_basis: "group_manager" }],
      ["applied_ck", { ...applied, approval_basis: null }],
      ["applied_ck", { status: "pending", approval_basis: "second_user", decided_by: org.manager.id }],
      ["applied_ck", { ...applied, decided_at: null }],
      ["window_ck", { ...applied, decided_at: hours(24) }],
      ["expiry_ck", { expires_at: hours(25) }],
      ["pending_secret_ck", { ...rotation, ...sealed }],
      ["pending_secret_ck", { ...rotation, status: "pending" }],
      ["pending_secret_ck", { ...rotation, ...sealed, status: "pending", pending_iv: bytes(11) }],
      ["value_mac_ck", { ...rotation, value_mac: null, value_mac_key_version: null }],
      ["value_mac_ck", { ...rotation, value_mac: bytes(31) }],
      ["value_mac_ck", { value_mac: bytes(32), value_mac_key_version: 1 }],
      ["operation_ck", { operation: "retire_connection" }],
      ["status_ck", { status: "approved" }],
      ["basis_ck", { ...applied, approval_basis: "support" }],
      ["hash_ck", { state_hash: "a".repeat(63) }],
      ["reason_ck", { reason: "curto" }],
      ["reason_ck", { reason: "a".repeat(501) }],
      ["connection_ck", { connection_id: null }],
      ["yards_ck", { yard_ids: [org.yardIds[0]] }],
      ["yards_ck", { operation: "assign_yards" }],
      ["yards_ck", { operation: "assign_yards", yard_ids: [null] }],
      ["yards_ck", { operation: "assign_yards", yard_ids: Array.from({ length: 201 }, () => randomUUID()) }],
      ["credential_ck", { credential_kind: "api_token" }],
      ["credential_ck", { ...rotation, credential_kind: null }],
    ];
    for (const [constraint, overrides] of attempts) assert.equal(await refusedBy(overrides), constraint, JSON.stringify(Object.keys(overrides)));
    assert.ok(["kind_ck", "connection_fkey"].includes((await refusedBy({ kind: "invoice" }))!));
    assert.ok(["environment_ck", "connection_fkey"].includes((await refusedBy({ environment: "sandbox" }))!));

    // Referências de outra organização não entram.
    const other = await organization();
    assert.equal(await refusedBy({ connection_id: other.next }), "connection_fkey");
    assert.equal(await refusedBy({ proposed_by: other.admin.id }), "proposer_fkey");
    assert.equal(await refusedBy({ ...applied, decided_by: other.manager.id }), "decider_fkey");
  });
});
