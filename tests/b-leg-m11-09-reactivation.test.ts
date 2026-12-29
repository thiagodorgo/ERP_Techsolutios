import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { Prisma, type PrismaClient } from "@prisma/client";

import { DEFAULT_ROLES, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS, LEGACY_FIXED_ACCESS_PROFILES } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import type { CoreSaasError } from "../src/modules/core-saas/types/core-saas.types.js";
import { LEGACY_PROFILE_CATEGORY_PERMISSIONS } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LegacyUserReactivationRepository } from "../src/modules/legacy-import/legacy-user-reactivation.repository.js";

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const userId = randomUUID();
const reconciliationId = randomUUID();
const permissions = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"] as const;
const requestBody = {
  version: "a".repeat(64), reason: "Revisão sintética", yardIds: [randomUUID(), randomUUID()],
  permissions: [{ key: "legacy_archive:read", decision: "approved" }],
};

test("T-REAT-01 · só administrador da empresa pode aprovar, mesmo com as três chaves de rota", async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ attachAuthenticatedActor }, { signAccessToken }, { createLegacyUserReactivationRouter }] = await Promise.all([
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/legacy-import/legacy-user-reactivation.routes.js"),
  ]);
  let persistedRole: Role = "tenant_admin";
  let approvals = 0;
  let deliveries = 0;
  const approvalId = randomUUID();
  const claimed = new Map<string, "sent">();
  const repository = {
    approve: async () => { approvals++; return { userId, approvalId }; },
    claimInvitation: async (_actor: unknown, _id: string, key: string) => {
      const status = claimed.get(key);
      return status ? { status } : { claimId: key, userId };
    },
    finishInvitation: async (_tenant: string, _id: string, key: string) => {
      claimed.set(key, "sent");
      return { count: 1 };
    },
  };
  const app = express();
  app.use(express.json(), attachAuthenticatedActor(), createLegacyUserReactivationRouter({
    resolveAuthorization: async () => ({ roles: [persistedRole], permissions, source: "persistent_rbac" }),
    resolveRepository: async () => repository as unknown as LegacyUserReactivationRepository,
    deliverInvitation: async () => { assert.equal(approvals, 1); deliveries++; return "sent"; },
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/user-reactivations/${reconciliationId}`;
  const token = await signAccessToken({ tenant_id: tenantId, user_id: userId, email: "actor@example.invalid", roles: ["tenant_admin"] });
  const post = (action: string, body: unknown, headers = { authorization: `Bearer ${token}` }) => fetch(`${base}/${action}`, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  for (const role of DEFAULT_ROLES.filter((value) => value !== "tenant_admin")) {
    persistedRole = role;
    const response = await post("approve", requestBody);
    assert.equal(response.status, 403, role);
    await response.body?.cancel();
  }
  assert.equal(approvals, 0);
  persistedRole = "tenant_admin";
  const accepted = await post("approve", requestBody);
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).data.invitationStatus, "sent");

  const retry = { requestId: randomUUID() };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await post("resend-invitation", retry);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.invitationStatus, "sent");
  }
  assert.equal(approvals, 1);
  assert.equal(deliveries, 2);
});

test("T-REAT-02 · consulta filtrada devolve a mesma falta de conta para outra organização", async () => {
  const findFirst = async ({ where }: { where: { id: string; tenant_id?: string } }) => {
    if (where.id !== reconciliationId || (where.tenant_id && where.tenant_id !== tenantId)) return null;
    return {
      id: reconciliationId, tenant_id: tenantId,
      import_batch: { dry_run: false }, historical_record: { payload: { us_autoridade: 0, us_nome: "Pessoa sintética" } },
      mapped_role_keys: [], mapped_permission_keys: [], withheld_capabilities: [],
    };
  };
  const tx = {
    $executeRaw: async () => 0,
    legacyUserReconciliation: { findFirst },
    role: { findMany: async () => [] },
    yard: { findMany: async () => [] },
    auditLog: { findFirst: async () => null },
  };
  const client = { $transaction: async (operation: (client: typeof tx) => unknown) => operation(tx) };
  const repository = new LegacyUserReactivationRepository(client as unknown as PrismaClient);
  const expected = { statusCode: 404, reason: "legacy_user_not_found" };
  assert.equal((await repository.readSheet(tenantId, reconciliationId)).reconciliationId, reconciliationId);
  await assert.rejects(repository.readSheet(otherTenantId, randomUUID()), expected);
  await assert.rejects(repository.readSheet(otherTenantId, reconciliationId), expected);
});

for (const { key: roleKey, kind } of LEGACY_FIXED_ACCESS_PROFILES) {
  if (kind !== "principal") continue;
  test(`T-REAT-03 · ${roleKey} + PAGAR · revisão nominal`, async () => {
    const nominal = LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR;
    const consultation = LEGACY_ACCESS_ROLE_PERMISSIONS[roleKey];
    const selections: string[][] = [];
    for (let mask = 1; mask < 2 ** nominal.length; mask++) {
      const subset = nominal.filter((_, index) => mask & (1 << index));
      selections.push(subset, [...subset, consultation[0]]);
    }
    for (const complement of [undefined, ...LEGACY_FIXED_ACCESS_PROFILES.filter((profile) => profile.kind !== "principal")]) {
    for (const selected of selections) {
      const extraRolePermission = "authority_units:read";
      const yardId = randomUUID();
      const approvalId = randomUUID();
      const targetId = randomUUID();
      let writes = 0;
      const assignments: unknown[] = [];
      const grants: Record<string, string> = {};
      const account = {
        id: reconciliationId, user_id: null as string | null,
        status: "blocked_historical", normalized_email: "historical@example.invalid",
        import_batch: { dry_run: false }, historical_record: { payload: { us_autoridade: 0, us_nome: "Pessoa sintética" } },
        mapped_role_keys: complement ? [complement.key, roleKey] : [roleKey], mapped_permission_keys: [...LEGACY_PROFILE_CATEGORY_PERMISSIONS.PAGAR], withheld_capabilities: [],
        organization_mapping_version: "org-v1", permission_mapping_version: "map-v1", permission_mapping_issue: null,
      };
      const tx = {
        $executeRaw: async () => 0,
        legacyUserReconciliation: {
          findFirst: async () => account,
          update: async ({ data }: { data: { status: string; user_id: string } }) => Object.assign(account, data),
        },
        user: {
          findFirst: async () => ({ id: userId }),
          findMany: async () => [],
          create: async () => { writes++; return { id: targetId }; },
          updateMany: async () => ({ count: 1 }),
        },
        role: { findMany: async () => [
          ...(complement ? [{ id: complement.key, key: complement.key, role_permissions: [] }] : []),
          {
          id: roleKey, key: roleKey,
          role_permissions: [consultation[0], extraRolePermission].map((key) => ({ permission: { key } })),
        }] },
        yard: { findMany: async () => [{ id: yardId, name: "Pátio sintético" }] },
        permission: { findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
          where.key.in.map((key) => ({ id: key, key })) },
        userRoleAssignment: { createMany: async ({ data }: { data: unknown[] }) => assignments.push(...data) },
        userPermissionGrant: { createMany: async ({ data }: { data: { permission_id: string; effect: string }[] }) => {
          for (const { permission_id, effect } of data) grants[permission_id] = effect;
        } },
        userAccessScope: { createMany: async () => ({ count: 1 }) },
        auditLog: {
          findFirst: async () => null,
          create: async ({ data }: { data: { metadata: { roleKeys: string[] } } }) => {
            assert.deepEqual(data.metadata.roleKeys, []);
            return { id: approvalId };
          },
        },
      };
      const client = { $transaction: async (operation: (client: typeof tx) => unknown) => operation(tx) };
      const repository = new LegacyUserReactivationRepository(client as unknown as PrismaClient);
      const actor = { tenantId, userId };
      const sheet = await repository.readSheet(tenantId, reconciliationId);
      const review = {
        version: sheet.version, reason: "Revisão sintética", yardIds: [yardId],
        permissions: sheet.permissions.map((key) => ({ key, decision: selected.some((item) => item === key) ? "approved" as const : "denied" as const })),
      };

      if (roleKey === "legacy_unit_authority_manager") {
        assert.equal(sheet.canApprove, false);
        await assert.rejects(repository.approve(actor, reconciliationId, review),
          { reason: "legacy_user_not_reviewable" });
        assert.equal(writes, 0);
        assert.deepEqual(assignments, []);
        assert.deepEqual(grants, {});
        continue;
      }

      for (const permissions of [
        review.permissions.slice(1),
        [...review.permissions, review.permissions[0]],
        [...review.permissions, { key: "users:create", decision: "approved" as const }],
        [...review.permissions.slice(1), { key: "users:create", decision: "approved" as const }],
      ]) {
        await assert.rejects(repository.approve(actor, reconciliationId, { ...review, permissions }),
          { reason: "legacy_user_permission_review_incomplete" });
      }
      await assert.rejects(repository.approve(actor, reconciliationId, {
        ...review, permissions: review.permissions.map(({ key }) => ({ key, decision: "denied" })),
      }), { reason: "legacy_user_permission_review_ineligible" });
      await assert.rejects(repository.approve(actor, reconciliationId, {
        ...review, yardIds: [randomUUID()],
        permissions: review.permissions.map(({ key, decision }) => ({
          key, decision: key === consultation[0] ? "approved" : decision,
        })),
      }), { reason: "legacy_user_yard_review_invalid" });
      account.user_id = userId;
      await assert.rejects(repository.approve(actor, reconciliationId, review), { reason: "legacy_user_self_reactivation" });
      account.user_id = null;
      assert.equal(writes, 0);
      assert.deepEqual(grants, {});
      assert.deepEqual(assignments, []);

      const outcome = await repository.approve(actor, reconciliationId, review).then(
        (approval) => approval,
        (error: CoreSaasError) => ({ statusCode: error.statusCode, reason: error.reason }),
      );
      assert.deepEqual(outcome, { userId: targetId, approvalId });
      assert.equal(account.status, "awaiting_invitation");
      const expectedRoles = account.mapped_role_keys.filter((role) =>
        LEGACY_ACCESS_ROLE_PERMISSIONS[role].some((key) => selected.includes(key)));
      if (!expectedRoles.length) expectedRoles.push(roleKey);
      assert.deepEqual(assignments, expectedRoles.map((role_id) => ({ tenant_id: tenantId, user_id: targetId, role_id })));
      assert.deepEqual(grants, Object.fromEntries([
        ...sheet.permissions.filter((key) => !selected.some((item) => item === key)).map((key) => [key, "deny"]),
        ...(expectedRoles.includes(roleKey) ? [[extraRolePermission, "deny"]] : []),
        ...selected.filter((key) => key !== consultation[0]).map((key) => [key, "allow"]),
      ]));
    }
    }
  });

}
test("T-REAT-FILA · normaliza autoridade e pagina somente contas da empresa", async () => {
  const authorities = ["9", " 9 ", "00", " \t0\n", " \t", null, 0, "0",
    ...Array.from({ length: 48 }, () => "0")];
  const rows = authorities.map((authority, index) => ({
    id: String(index).padStart(3, "0"),
    historical_record: { payload: { us_autoridade: authority, us_nome: "Pessoa sintética" } },
    legacy_profile_key: "12", last_activity_at: null, reason: "outside_activity_window",
  }));
  const tx = {
    $executeRaw: async () => 0,
    legacyUserReconciliation: {
      findMany: async ({ where, take }: {
        where: { id?: { gt: string }; historical_record?: { OR: { payload: { equals: unknown } }[] } }; take: number;
      }) => rows.filter((row) =>
        (where.id === undefined || row.id > where.id.gt) &&
        (where.historical_record === undefined || where.historical_record.OR.some(({ payload }) =>
          row.historical_record.payload.us_autoridade === (payload.equals === Prisma.JsonNull ? null : payload.equals)))).slice(0, take),
    },
  };
  const client = { $transaction: async (operation: (client: typeof tx) => unknown) => operation(tx) };
  const repository = new LegacyUserReactivationRepository(client as unknown as PrismaClient);
  const expected = rows.slice(3).map(({ historical_record, ...item }) => ({ ...item, name: historical_record.payload.us_nome }));

  const first = await repository.list(tenantId);
  assert.deepEqual(first.items.map(({ id }) => id), expected.slice(0, 50).map(({ id }) => id));
  assert.deepEqual(first.items, expected.slice(0, 50));
  assert.equal(first.next, expected[49].id);
  assert.deepEqual(await repository.list(tenantId, first.next), { items: expected.slice(50), next: null });
});
