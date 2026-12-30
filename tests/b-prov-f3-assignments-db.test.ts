import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import express from "express";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";
import { PROVISIONED_GLOBAL_ROLE_KEYS } from "./helpers/shared-global-roles.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const path = "/api/v1/provider-assignments";
const sandbox = { kind: "payment", environment: "sandbox" } as const;
const production = { kind: "payment", environment: "production" } as const;
const reason = "Alteração de provedor";
const missingYard = { status: 404, body: { error: "yard_not_found" } };
const missingConnection = { status: 404, body: { error: "connection_not_found" } };
const forbidden = { status: 403, body: { error: "forbidden" } };
const confirmation = { status: 422, body: { error: "second_confirmation_required" } };
type Environment = "sandbox" | "production";

function bothHaveRead() {
  const ready = new AbortController();
  const deadline = AbortSignal.timeout(8_000);
  let readers = 0;
  return async () => {
    readers += 1;
    if (readers === 2) ready.abort();
    else if (!ready.signal.aborted) await once(ready.signal, "abort", { signal: deadline });
  };
}

test("F3 atribuições HTTP em banco migrado sem seed", { timeout: 600_000 }, async t => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "O arquivo exige o PostgreSQL de backend-postgres");
  const admin = createPrismaClient(connectionString);
  const database = "prov_f3_" + randomUUID().replaceAll("-", "");
  const target = new URL(connectionString);
  target.pathname = "/" + database;
  let createdDatabase = false;
  let disconnectAppDb: (() => Promise<void>) | undefined;
  let server: Server | undefined;
  const singleton = globalThis as { prisma?: unknown };
  const previousClient = singleton.prisma;
  t.after(async () => {
    try {
      if (server) await closeServer(server);
    } finally {
      try {
        await disconnectAppDb?.();
        if (createdDatabase) await admin.$executeRawUnsafe('DROP DATABASE "' + database + '"');
      } finally {
        singleton.prisma = previousClient;
        await admin.$disconnect();
      }
    }
  });
  await admin.$executeRawUnsafe('CREATE DATABASE "' + database + '" TEMPLATE template0');
  createdDatabase = true;
  Object.assign(process.env, { DATABASE_URL: target.toString(), CORE_SAAS_PERSISTENCE: "prisma", NODE_ENV: "test", LOG_LEVEL: "silent" });
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve("prisma/build/index.js"), "migrate", "deploy"], {
    timeout: 480_000,
  });

  const appDb = createPrismaClient(target.toString());
  disconnectAppDb = () => appDb.$disconnect();
  let onReadLive: (() => Promise<void>) | undefined;
  singleton.prisma = appDb.$extends({
    query: {
      yardProviderAssignment: {
        async findMany({ args, query }) {
          const rows = await query(args);
          if (args.select?.id && args.select.connection_id) await onReadLive?.();
          return rows;
        },
      },
    },
  });
  const [{ prisma: db }, { withTenantRls }, { attachAuthenticatedActor }, { signAccessToken }, { createProviderRouter }] =
    await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/database/rls.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/provider-connections/provider.routes.js"),
    ]);
  await provisionMigrationGrants(db, PROVISIONED_GLOBAL_ROLE_KEYS, grantStatements("20261230160100_provider_permissions"));

  async function organization(yardCount: number, delegateByGroup = false) {
    const tenant_id = randomUUID();
    const yardIds = Array.from({ length: yardCount }, () => randomUUID());
    const oid = randomUUID();
    const operator = randomUUID();
    const auditor = randomUUID();
    const [sandboxId, replacementId, productionId] = Array.from({ length: 3 }, () => randomUUID());

    await withTenantRls(db, tenant_id, async tx => {
      await tx.tenant.create({ data: { id: tenant_id, name: "Organização F3", slug: tenant_id, status: "active" } });
      const fixtureBranchId = await insertFilialSql(tx, tenant_id);
      const groups = delegateByGroup ? await Promise.all(["Grupo do delegado", "Outro grupo"].map(name =>
        tx.yardGroup.create({ data: { tenant_id, name } }))) : [];
      await tx.yard.createMany({ data: yardIds.map((id, index) => ({
        id, tenant_id, branch_id: fixtureBranchId, yard_group_id: groups[index === 0 ? 0 : 1]?.id,
        name: "Pátio F3", address: "Rua de teste", active: true,
      })) });
      for (const [id, key] of [[oid, "tenant_admin"], [operator, "operator"], [auditor, "auditor"]]) {
        const role = await tx.role.findFirstOrThrow({ where: { tenant_id: null, key } });
        await tx.user.create({ data: { id, tenant_id, name: key, email: id + "@example.invalid", status: "active" } });
        await tx.userRoleAssignment.create({ data: { tenant_id, user_id: id, role_id: role.id } });
      }
      const permission = await tx.permission.findUniqueOrThrow({ where: { key: "provider_connections:manage" } });
      await tx.userPermissionGrant.create({ data: {
        tenant_id, user_id: operator, permission_id: permission.id, effect: "allow",
        starts_at: new Date(), reason, created_by: oid, updated_by: oid,
      } });
      await tx.userAccessScope.create({ data: {
        tenant_id, user_id: operator, created_by: oid, updated_by: oid,
        ...(groups[0] ? { scope_type: "YARD_GROUP", yard_group_id: groups[0].id }
          : { scope_type: "YARD", yard_id: yardIds[0] }),
      } });
      await tx.providerConnection.createMany({ data: [sandboxId, replacementId, productionId].map(id => ({
        id, tenant_id, label: "Stripe F3", kind: "payment", provider: "stripe", status: "active",
        environment: id === productionId ? "production" : "sandbox",
        is_default: id === productionId, created_by: oid, activated_by: oid, activated_at: new Date(),
      })) });
    });
    const sessionFor = async (user_id: string, role: "tenant_admin" | "auditor" | "operator") => {
      const session = await withTenantRls(db, tenant_id, tx => tx.authSession.create({ data: {
        tenant_id, user_id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 600_000),
      } }));
      return signAccessToken({ tenant_id, user_id, email: user_id + "@example.invalid", session_id: session.id, roles: [role] });
    };
    const snapshot = () => withTenantRls(db, tenant_id, async tx => ({
      rows: await tx.yardProviderAssignment.findMany({ where: { tenant_id }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id, entity: "provider_assignment" }, orderBy: { id: "asc" } }),
    }));
    const insertProductionAssignment = () => withTenantRls(db, tenant_id, tx => tx.yardProviderAssignment.create({ data: {
      tenant_id, yard_id: yardIds[0], ...production, connection_id: productionId, assigned_by: oid,
    } }));
    return {
      yardIds, sandboxId, replacementId, productionId, insertProductionAssignment, snapshot,
      admin: await sessionFor(oid, "tenant_admin"), auditor: await sessionFor(auditor, "auditor"), delegate: await sessionFor(operator, "operator"),
    };
  }

  server = express().use(express.json()).use("/api/v1", attachAuthenticatedActor(), createProviderRouter())
    .listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);
  const call = (token: string, suffix: string, body?: Record<string, unknown>) =>
    requestJson(baseUrl, path + suffix, { method: body === undefined ? "GET" : "POST", body,
      headers: { authorization: "Bearer " + token } });
  const list = (token: string, environment: Environment = "sandbox") =>
    call(token, "?kind=payment&environment=" + environment);
  const assign = (token: string, connectionId: string, yardIds: string[]) =>
    call(token, "", { kind: "payment", connectionId, yardIds, reason });
  const end = (token: string, yardIds: string[], environment: Environment = "sandbox") =>
    call(token, "/end", { kind: "payment", environment, yardIds, reason });
  const a = await organization(100);
  const b = await organization(1);

  await t.test("T-F3-05/06: 404 uniforme e lote inválido não muda atribuições nem trilha", async () => {
    const beforeA = await a.snapshot();
    const beforeB = await b.snapshot();
    assert.deepEqual(beforeA, { rows: [], audit: [] });
    for (const connectionId of [b.sandboxId, randomUUID()]) {
      assert.deepEqual(await assign(a.admin, connectionId, [a.yardIds[0]]), missingConnection);
    }
    for (const yardId of [b.yardIds[0], randomUUID()]) {
      assert.deepEqual(await assign(a.admin, a.sandboxId, [...a.yardIds.slice(0, 99), yardId]), missingYard);
    }
    assert.deepEqual(await a.snapshot(), beforeA);
    assert.deepEqual(await b.snapshot(), beforeB);
  });

  await t.test("T-F3-14: recusa atribuir e encerrar pagamento de produção sem gravar", async () => {
    await a.insertProductionAssignment();
    const before = await a.snapshot();
    assert.equal(before.rows.length, 1);
    assert.deepEqual(await assign(a.admin, a.productionId, a.yardIds.slice(0, 2)), confirmation);
    assert.deepEqual(await end(a.admin, a.yardIds.slice(0, 2), "production"), confirmation);
    assert.deepEqual(await a.snapshot(), before);
    assert.deepEqual(await assign(a.admin, a.productionId, [a.yardIds[0]]), { status: 200, body: { changed: 0 } });
    assert.deepEqual(await end(a.admin, [a.yardIds[1]], "production"), { status: 200, body: { changed: 0 } });
    assert.deepEqual(await a.snapshot(), before);
  });

  await t.test("T-F3-02/03/09/15/18: histórico, trilha, recorte delegado e leitura do auditor sem seed", async () => {
    const yardIds = a.yardIds.slice(0, 2);
    const [inScope, outOfScope] = yardIds;
    assert.deepEqual(await assign(a.admin, a.sandboxId, yardIds), { status: 200, body: { changed: 2 } });
    const before = await a.snapshot();
    const auditorList = await list(a.auditor);
    assert.equal(auditorList.status, 200);
    assert.ok(Array.isArray(auditorList.body));
    assert.deepEqual(auditorList.body.map((row: { yardId: string }) => row.yardId).sort(), [...yardIds].sort());
    assert.deepEqual(await assign(a.auditor, a.replacementId, yardIds), forbidden);
    assert.deepEqual(await end(a.auditor, yardIds), forbidden);
    assert.deepEqual(await list(b.admin), { status: 200, body: [] });

    const scopedList = await list(a.delegate);
    assert.equal(scopedList.status, 200);
    assert.ok(Array.isArray(scopedList.body));
    assert.deepEqual(scopedList.body.map((row: { yardId: string }) => row.yardId), [inScope]);
    for (const unavailable of [outOfScope, randomUUID()]) {
      assert.deepEqual(await assign(a.delegate, a.replacementId, [inScope, unavailable]), missingYard);
      assert.deepEqual(await end(a.delegate, [inScope, unavailable]), missingYard);
    }
    assert.deepEqual(await a.snapshot(), before);
    assert.deepEqual(await assign(a.delegate, a.replacementId, [inScope]), { status: 200, body: { changed: 1 } });
    assert.deepEqual(await end(a.delegate, [inScope]), { status: 200, body: { changed: 1 } });
    assert.deepEqual(await list(a.delegate), { status: 200, body: [] });
    const after = await a.snapshot();
    const history = after.rows.filter(row => row.yard_id === inScope && row.environment === "sandbox");
    assert.deepEqual(history.map(row => row.connection_id).sort(), [a.sandboxId, a.replacementId].sort());
    assert.ok(history.every(row => row.ended_at instanceof Date && row.reason === reason));
    const audit = after.audit.filter(row => !before.audit.some(old => row.id === old.id));
    assert.deepEqual(audit.map(row => {
      const data = row.metadata as Record<string, unknown>;
      return [row.action, data.yardId, data.fromConnectionId, data.toConnectionId];
    }).sort(), [
      ["provider_assignment.changed", inScope, a.sandboxId, a.replacementId],
      ["provider_assignment.ended", inScope, a.replacementId, null],
    ]);
    const productionList = await list(a.delegate, "production");
    assert.equal(productionList.status, 200);
    assert.ok(Array.isArray(productionList.body));
    assert.deepEqual(productionList.body.map((row: { connectionId: string }) => row.connectionId), [a.productionId]);
  });

  await t.test("P-GRUPO-DOIS-LEITORES em banco: sessão delegada opera os pátios do seu grupo", async () => {
    const org = await organization(2, true);
    const [inScope, outOfScope] = org.yardIds;
    assert.deepEqual(await assign(org.admin, org.sandboxId, org.yardIds), { status: 200, body: { changed: 2 } });

    const catalog = await requestJson(baseUrl, "/api/v1/provider-connections?includeAuthority=1", {
      method: "GET", headers: { authorization: "Bearer " + org.delegate },
    });
    assert.equal(catalog.status, 200);
    const { items, manageYardIds } = catalog.body as { items: { id: string }[]; manageYardIds: string[] };
    assert.deepEqual(manageYardIds, [inScope]);
    assert.ok(items.some(item => item.id === org.replacementId));

    const scopedList = await list(org.delegate);
    assert.equal(scopedList.status, 200);
    assert.ok(Array.isArray(scopedList.body));
    assert.deepEqual(scopedList.body.map((row: { yardId: string }) => row.yardId), [inScope]);
    assert.deepEqual(await assign(org.delegate, org.replacementId, [inScope, outOfScope]), missingYard);
    assert.deepEqual(await assign(org.delegate, org.replacementId, [inScope]), { status: 200, body: { changed: 1 } });
  });

  await t.test("T-F3-10: dois lotes concorrentes no mesmo pátio devolvem um 200 e um 409", async () => {
    const before = await a.snapshot();
    const yardIds = [a.yardIds[2]];
    const candidates = [a.sandboxId, a.replacementId];
    onReadLive = bothHaveRead();
    try {
      const responses = await Promise.all(candidates.map(id => assign(a.admin, id, yardIds)));
      assert.deepEqual(responses.map(result => result.status).sort(), [200, 409]);
      assert.deepEqual(responses.find(result => result.status === 200)?.body, { changed: 1 });
      assert.deepEqual(responses.find(result => result.status === 409)?.body, { error: "assignment_conflict" });
      const winner = candidates[responses.findIndex(result => result.status === 200)];
      const after = await a.snapshot();
      assert.deepEqual(after.rows.filter(row => row.yard_id === yardIds[0]).map(row => [row.connection_id, row.ended_at]),
        [[winner, null]]);
      const newAudit = after.audit.filter(row => !before.audit.some(old => row.id === old.id));
      assert.equal(newAudit.length, 1);
      assert.equal((newAudit[0].metadata as Record<string, unknown>).toConnectionId, winner);
    } finally {
      onReadLive = undefined;
    }
  });
});
