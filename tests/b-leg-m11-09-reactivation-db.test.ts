import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_PROFILE_CATEGORY_PERMISSIONS } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LegacyUserReactivationRepository } from "../src/modules/legacy-import/legacy-user-reactivation.repository.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
const postgres = { skip: databaseUrl ? false : "Executado no backend-postgres do CI." };
const roleKey = "legacy_consultation";
const approvedKey = LEGACY_ACCESS_ROLE_PERMISSIONS[roleKey][0];
const payables = "financial_payables:read";
const payablesCategory = LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR;
const requiredPermissions = [
  "legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve", "legacy_import:read_reconciliation",
];

test("T-REAT-DB · aprovação HTTP, escopo nominal, rollback e convite após commit", postgres, async (t) => {
  const [{ attachAuthenticatedActor }, { signAccessToken }, { createPersistentAuthorizationResolver },
    { createLegacyUserReactivationRouter }] = await Promise.all([
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    import("../src/modules/legacy-import/legacy-user-reactivation.routes.js"),
  ]);
  const client = createPrismaClient(databaseUrl!);
  const cleanup: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    try {
      for (const work of cleanup) await work();
    } finally {
      await client.$disconnect();
    }
  });
  const adminRole = await ensureSharedGlobalRole(client, { key: "tenant_admin" });

  async function organization() {
    const tenant = await client.tenant.create({ data: { name: "Organização sintética", slug: randomUUID() } });
    const tenant_id = tenant.id;
    cleanup.push(() =>
      withTenantRls(client, tenant_id, async (tx) => {
        const where = { tenant_id };
        await tx.auditLog.deleteMany({ where });
        await tx.legacyReconciliationResult.deleteMany({ where });
        await tx.legacyUserReconciliation.deleteMany({ where });
        await tx.historicalRecord.deleteMany({ where });
        await tx.legacyImportBatch.deleteMany({ where });
        await tx.userPermissionGrant.deleteMany({ where });
        await tx.userAccessScope.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.yard.deleteMany({ where });
        await tx.branch.deleteMany({ where });
        await tx.user.deleteMany({ where });
        await tx.tenant.delete({ where: { id: tenant_id } });
      }));
    return withTenantRls(client, tenant_id, async (tx) => {
      const legacyRole = await tx.role.findFirstOrThrow({ where: { key: roleKey, tenant_id: null } });
      const admin = await tx.user.create({
        data: { tenant_id, name: "Admin sintético", email: `${randomUUID()}@example.invalid` },
      });
      await tx.userRoleAssignment.create({ data: { tenant_id, user_id: admin.id, role_id: adminRole.id } });
      for (const key of [...new Set([...LEGACY_ACCESS_ROLE_PERMISSIONS[roleKey], ...payablesCategory, ...requiredPermissions])]) {
        const permission = await tx.permission.upsert({ where: { key }, create: { key, description: key }, update: {} });
        const grantRoleId = requiredPermissions.includes(key) ? adminRole.id : key === approvedKey ? legacyRole.id : null;
        if (grantRoleId) {
          await tx.rolePermission.upsert({
            where: { role_id_permission_id: { role_id: grantRoleId, permission_id: permission.id } },
            create: { role_id: grantRoleId, permission_id: permission.id }, update: {},
          });
        }
      }
      const branch_id = await insertFilialSql(tx, tenant_id);
      const yards = [];
      for (const name of ["Sintético A", "Sintético B", "Sintético C"]) {
        yards.push(await tx.yard.create({ data: { tenant_id, branch_id, name, address: "Endereço sintético" } }));
      }
      const batch = await tx.legacyImportBatch.create({
        data: {
          tenant_id, source_snapshot: "synthetic", scope: "people", extractor_version: "1",
          transformer_version: "1", dictionary_version: "1",
        },
      });
      return { tenantId: tenant_id, admin, yards, batch };
    });
  }

  const org = await organization();
  const other = await organization();
  async function createAccount(usAutoridade: string, email = `${randomUUID()}@example.invalid`) {
    return withTenantRls(client, org.tenantId, async (tx) => {
      const source_key = randomUUID();
      const historical = await tx.historicalRecord.create({
        data: {
          tenant_id: org.tenantId, source_key, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios",
          record_class: "historical", period_state: "closed", payload_schema_version: "usuarios@1",
          payload: { us_nome: "Pessoa sintética", us_autoridade: usAutoridade, us_patio: "0", us_setor: "0" }, import_batch_id: org.batch.id,
        },
      });
      return tx.legacyUserReconciliation.create({
        data: {
          tenant_id: org.tenantId, source_key, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios",
          status: "blocked_historical", reason: "outside_activity_window", next_action: "request_reactivation_review",
          normalized_email: email, cutoff_at: new Date(), business_timezone: "UTC",
          organization_mapping_version: "org-v1", permission_mapping_version: "map-v1", legacy_profile_key: "12",
          mapped_role_keys: [roleKey], mapped_permission_keys: [...payablesCategory], withheld_capabilities: ["F10", "F11"],
          historical_record_id: historical.id, import_batch_id: org.batch.id,
        },
      });
    });
  }
  const account = await createAccount(" \t0\n");
  const rollback = await createAccount(" \t");
  const self = await createAccount("0", org.admin.email);
  await createAccount(" 9 ");
  let failAudit = false;
  const testClient = new Proxy(client, {
    get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (operation: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: Parameters<PrismaClient["$transaction"]>[1]) =>
        client.$transaction((tx) => operation(failAudit ? new Proxy(tx, {
          get(transaction, property, transactionReceiver) {
            if (property === "auditLog") return {
              findFirst: transaction.auditLog.findFirst.bind(transaction.auditLog),
              create: () => { throw new Error("synthetic_approval_write_failure"); },
            };
            return Reflect.get(transaction, property, transactionReceiver);
          },
        }) : tx), options);
    },
  });
  const repository = new LegacyUserReactivationRepository(testClient);
  let deliveries = 0;
  const app = express();
  app.use(express.json(), attachAuthenticatedActor(), createLegacyUserReactivationRouter({
    resolveAuthorization: createPersistentAuthorizationResolver(client),
    resolveRepository: async () => repository,
    deliverInvitation: async ({ tenantId }, id) => {
      const committed = await withTenantRls(client, tenantId, (tx) => tx.user.findFirstOrThrow({
        where: { tenant_id: tenantId, id }, include: { access_scopes: true, permission_grants: true },
      }));
      assert.equal(committed.status, "active");
      assert.deepEqual(committed.access_scopes.map(({ yard_id }) => yard_id).sort(), [org.yards[0].id, org.yards[1].id].sort());
      assert.ok(committed.permission_grants.some(({ effect }) => effect === "deny"));
      deliveries++;
      return "sent";
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import`;
  const tokenFor = ({ tenantId, admin }: typeof org) => signAccessToken({
    tenant_id: tenantId, user_id: admin.id, email: admin.email, roles: ["tenant_admin"],
  });
  const token = await tokenFor(org);
  const otherToken = await tokenFor(other);
  const path = (id: string) => `user-reactivations/${id}`;
  async function call(route: string, bearer = token, input?: unknown) {
    const response = await fetch(`${base}/${route}`, {
      method: input === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    return { status: response.status, body: await response.json() };
  }
  const listed = await call("user-reactivations");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.data.items.map(({ id }: { id: string }) => id),
    [account.id, rollback.id, self.id].sort());
  assert.equal(listed.body.data.next, null);

  const missing = await call(path(randomUUID()), otherToken);
  assert.equal(missing.status, 404);
  assert.deepEqual(await call(path(account.id), otherToken), missing);

  const pendingReport = await call(`user-reactivation-acceptance/${org.batch.id}`);
  assert.equal(pendingReport.status, 200);
  assert.equal(pendingReport.body.data.state, "depends_on_rehearsals");
  const receipt = {
    importBatchIds: [randomUUID(), randomUUID()], permissionMappingVersion: "map-v1",
    counts: { classified: 3, reviewed: 1, awaitingInvitation: 1, retained: 2, missing: 0 },
    uncoveredRequiredRoles: [{ unitId: "unidade-sintetica", yardId: org.yards[2].id, roleKey }],
  };
  await withTenantRls(client, org.tenantId, (tx) => tx.legacyReconciliationResult.create({
    data: {
      tenant_id: org.tenantId, import_batch_id: org.batch.id, report_version: "legacy-user-reactivation-v1",
      dimension: "counts", status: "ready", result: receipt,
      integrity_sha256: createHash("sha256").update(JSON.stringify(receipt)).digest("hex"),
    },
  }));
  const acceptedReport = await call(`user-reactivation-acceptance/${org.batch.id}`);
  assert.equal(acceptedReport.body.data.state, "accepted");
  assert.deepEqual(acceptedReport.body.data.acceptance, receipt);

  async function approvalFor(id: string, onlyPayables = false) {
    const response = await call(path(id));
    assert.equal(response.status, 200);
    const sheet = response.body.data;
    assert.deepEqual(sheet.withheldCapabilities, ["F10", "F11"]);
    return {
      version: sheet.version, yardIds: [org.yards[0].id, org.yards[1].id], reason: "Revisão sintética",
      permissions: (sheet.permissions as string[]).map((key) => ({
        key, decision: key === payables || (!onlyPayables && key === approvedKey) ? "approved" : "denied",
      })),
    };
  }
  const review = await approvalFor(account.id, true);
  assert.deepEqual(await call(`${path(account.id)}/approve`, otherToken, review),
    await call(`${path(randomUUID())}/approve`, otherToken, review));
  assert.equal((await call(`${path(account.id)}/approve`, token, { ...review, yardIds: [other.yards[0].id] })).status, 409);
  assert.equal((await call(`${path(account.id)}/approve`, token, { ...review, permissions: review.permissions.slice(1) })).status, 409);
  assert.equal((await call(`${path(self.id)}/approve`, token, await approvalFor(self.id))).status, 403);

  const rollbackReview = await approvalFor(rollback.id);
  failAudit = true;
  const failed = await call(`${path(rollback.id)}/approve`, token, rollbackReview);
  failAudit = false;
  assert.ok(failed.status >= 400);
  await withTenantRls(client, org.tenantId, async (tx) => {
    assert.equal(await tx.user.count({ where: { tenant_id: org.tenantId, email: rollback.normalized_email! } }), 0);
    const historical = await tx.legacyUserReconciliation.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: rollback.id } });
    assert.equal(historical.status, "blocked_historical");
    assert.equal(historical.user_id, null);
    assert.equal(await tx.userAccessScope.count({ where: { tenant_id: org.tenantId } }), 0);
    assert.equal(await tx.userPermissionGrant.count({ where: { tenant_id: org.tenantId } }), 0);
    assert.equal(await tx.userRoleAssignment.count({ where: { tenant_id: org.tenantId } }), 1);
  });
  assert.equal(deliveries, 0);

  const approved = await call(`${path(account.id)}/approve`, token, review);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.invitationStatus, "sent");
  const effective = await createPersistentAuthorizationResolver(client)({ tenantId: org.tenantId, userId: approved.body.data.userId });
  assert.deepEqual(effective.roles, [roleKey]);
  assert.ok(effective.permissions.includes(payables));
  for (const key of [...LEGACY_ACCESS_ROLE_PERMISSIONS[roleKey], ...payablesCategory].filter((key) => key !== payables)) {
    assert.ok(!effective.permissions.includes(key), key);
  }
  const resend = { requestId: randomUUID() };
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await call(`${path(account.id)}/resend-invitation`, token, resend)).body.data.invitationStatus, "sent");
  }
  assert.equal(deliveries, 2);
});
