import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import type { PrismaClient } from "@prisma/client";

import { DEFAULT_ROLES, type Role } from "../src/modules/core-saas/permissions/catalog.js";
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
