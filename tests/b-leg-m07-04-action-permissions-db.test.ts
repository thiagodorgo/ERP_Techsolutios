import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import {
  FiscalDocumentService,
  FiscalPersonalYardScope,
} from "../src/modules/fiscal/fiscal-document.service.js";

const ACTIONS = [
  ["refresh", "fiscal_documents:refresh"],
  ["cancel", "fiscal_documents:cancel"],
  ["archive", "fiscal_documents:archive_rejected"],
] as const;

function fiscalDocument(tenantId: string, yardId: string, status = "CONFIRMED") {
  const now = new Date();
  return {
    id: randomUUID(), tenantId, processId: randomUUID(), chargeId: randomUUID(), yardId,
    documentType: "NFSE", status, number: "N-1", accessKey: null, issuedAt: now,
    confirmedAt: now, cancelledAt: null, rejectionMessage: null, cancelReason: null,
    failureCode: null, archivedAt: null, totalAmount: "10.00", currency: "BRL",
    recipientRole: "OWNER", recipientSnapshot: {}, classificationId: randomUUID(),
    taxRuleId: randomUUID(), issuerSettingId: randomUUID(), serviceSnapshot: {},
    actorId: randomUUID(), clientActionId: randomUUID(), payloadDigest: "a".repeat(64),
    dispatchState: "DONE", externalId: "external-1", refreshLeaseUntil: null,
    createdBy: randomUUID(), updatedBy: randomUUID(), createdAt: now, updatedAt: now,
  } as never;
}

test("T-29 cada POST exige a chave individual da própria ação", async () => {
  process.env.NODE_ENV = "test";
  const tenantId = randomUUID();
  const calls = new Map<string, number>();
  const permissionsByUser = new Map<string, readonly string[]>();
  const service = {
    refresh: async () => { calls.set("refresh", (calls.get("refresh") ?? 0) + 1); return { id: randomUUID(), status: "CONFIRMED" }; },
    cancel: async () => { calls.set("cancel", (calls.get("cancel") ?? 0) + 1); return { document: { id: randomUUID(), status: "CANCELLING" }, replayed: false }; },
    archiveRejected: async () => { calls.set("archive", (calls.get("archive") ?? 0) + 1); return { document: { id: randomUUID(), status: "REJECTED" }, replayed: false }; },
  } as never;
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { userId: String(request.header("x-user-id")), tenantId: String(request.header("x-tenant-id")),
      roles: ["manager"], authType: "jwt" } as never;
    next();
  });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => service, async ({ userId }) => ({
    roles: ["manager"], permissions: [...(permissionsByUser.get(userId) ?? [])], deniedPermissions: [],
  })));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (let index = 0; index < ACTIONS.length; index++) {
      const [action, ownPermission] = ACTIONS[index]!;
      const sisterPermission = ACTIONS[(index + 1) % ACTIONS.length]![1];
      const sisterUser = randomUUID();
      permissionsByUser.set(sisterUser, [sisterPermission]);
      const denied = await fetch(`${baseUrl}/api/v1/fiscal/documents/${randomUUID()}/${action}`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenantId,
          "x-user-id": sisterUser, "x-role": "manager" }, body: JSON.stringify({ client_action_id: randomUUID(), reason: "Motivo" }),
      });
      assert.equal(denied.status, 403, `${action} com chave irmã`);
      assert.equal((await denied.json() as { error: { reason: string } }).error.reason, "permission_required");
      assert.equal(calls.get(action) ?? 0, 0, `${action} não chegou ao controller`);

      const ownUser = randomUUID();
      permissionsByUser.set(ownUser, [ownPermission]);
      const allowed = await fetch(`${baseUrl}/api/v1/fiscal/documents/${randomUUID()}/${action}`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenantId,
          "x-user-id": ownUser, "x-role": "manager" }, body: JSON.stringify({ client_action_id: randomUUID(), reason: "Motivo" }),
      });
      const allowedBody = await allowed.json();
      assert.equal(allowed.status, action === "cancel" ? 202 : 200, `${action} com chave própria: ${JSON.stringify(allowedBody)}`);
      assert.equal(calls.get(action), 1);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-30/T-31 escopo pessoal abre pátio/ORGANIZATION e ignora marca ampla de gestor", async () => {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const userId = randomUUID();
  const yardId = randomUUID();
  const otherYardId = randomUUID();
  const ownRefresh = fiscalDocument(tenantId, yardId);
  const ownCancel = { ...fiscalDocument(tenantId, yardId), id: randomUUID() };
  const ownArchive = { ...fiscalDocument(tenantId, yardId, "REJECTED"), id: randomUUID(), externalId: null };
  const otherYard = { ...fiscalDocument(tenantId, otherYardId), id: randomUUID() };
  const otherTenant = { ...fiscalDocument(otherTenantId, yardId), id: randomUUID() };
  const rows = new Map([ownRefresh, ownCancel, ownArchive, otherYard, otherTenant].map((row) => [row.id, row]));
  const actor = { tenantId, userId, email: `${userId}@example.invalid`, authType: "jwt", roles: ["manager"],
    permissions: ACTIONS.map(([, permission]) => permission) } as never;
  const repository = {
    findById: async (targetTenant: string, id: string) => {
      const row = rows.get(id); return row?.tenantId === targetTenant ? row : undefined;
    },
    claimRefresh: async (targetTenant: string, id: string) => {
      const row = rows.get(id); return row?.tenantId === targetTenant ? { ...row, refreshGeneration: 1 } : undefined;
    },
    finishRefresh: async (_tenant: string, _id: string, _generation: number, next: unknown) => next,
    releaseRefresh: async () => {},
  } as never;
  const broadManagerMark = { assertAccess: async () => {}, resolveAccessScope: async () => ({ organizationWide: true,
    branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() }) };
  const scopes: Array<{ scope_type: string; yard_id?: string | null }> = [];
  const personal = new FiscalPersonalYardScope({ listByUserForTenant: async () => scopes });
  const actions = {
    reserveAction: async (input: { documentId: string; action: string; reason?: string | null }) => ({
      document: rows.get(input.documentId), replayed: false,
      action: { id: randomUUID(), generation: 1, stableKey: randomUUID(), reason: input.reason ?? null },
    }),
    completeAction: async ({ actionId }: { actionId: string }) => ({ ...ownCancel, status: "CANCELLING", id: actionId }),
    undoClosedIntent: async () => {},
  } as never;
  const service = new FiscalDocumentService(
    repository,
    { resolveDocumentIssuer: async () => ({ issuerSettingId: randomUUID(), document: "issuer",
      municipalityCode: "3550308", credentialSecretRef: "opaque" }) } as never,
    {} as never,
    broadManagerMark,
    { queryStatus: async () => ({ kind: "cancelled" }),
      cancel: async () => ({ kind: "accepted" }) } as never,
    actions,
    personal,
  );

  const errorShape = async (promise: Promise<unknown>) => {
    try { await promise; return null; } catch (error) {
      const value = error as { statusCode: number; code: string; reason: string; message: string };
      return { statusCode: value.statusCode, code: value.code, reason: value.reason, message: value.message };
    }
  };
  const invoke = (action: string, id: string) => action === "refresh"
    ? service.refresh(actor, id)
    : action === "cancel"
      ? service.cancel(actor, id, { client_action_id: randomUUID(), reason: "Motivo válido" })
      : service.archiveRejected(actor, id, { client_action_id: randomUUID() });
  const ownIds = new Map([["refresh", ownRefresh.id], ["cancel", ownCancel.id], ["archive", ownArchive.id]]);
  const deniedByManagerMark = { statusCode: 404, code: "NOT_FOUND", reason: "not_found", message: "Impound process was not found." };
  for (const [action] of ACTIONS) assert.deepEqual(await errorShape(invoke(action, ownIds.get(action)!)), deniedByManagerMark);

  scopes.push({ scope_type: "YARD", yard_id: yardId });
  for (const [action] of ACTIONS) {
    assert.equal(await errorShape(invoke(action, ownIds.get(action)!)), null, `${action}: pátio próprio executa`);
    for (const id of [otherYard.id, otherTenant.id, randomUUID()]) {
      assert.deepEqual(await errorShape(invoke(action, id)), deniedByManagerMark, `${action}: negativo uniforme`);
    }
  }

  scopes.splice(0, scopes.length, { scope_type: "ORGANIZATION", yard_id: null });
  assert.deepEqual(await service.readCapabilities(actor, ownRefresh), { canRefresh: true, canCancel: true, canArchive: false });
  assert.deepEqual(await service.readCapabilities(actor, ownArchive), { canRefresh: false, canCancel: false, canArchive: true });
  assert.equal(await errorShape(service.refresh(actor, otherYard.id)), null, "ORGANIZATION pessoal abre qualquer pátio do tenant");
  assert.deepEqual(await errorShape(service.refresh(actor, otherTenant.id)), deniedByManagerMark,
    "ORGANIZATION pessoal nunca cruza organização");
});

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("T-30/T-31 -db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-30/T-31 -db usa papel NOSUPERUSER NOBYPASSRLS", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    try {
      const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName,
      );
      assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
      const tenant = await admin.tenant.create({ data: { name: "Escopo fiscal DB", slug: `fiscal-scope-${randomUUID()}` } });
      const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Ator fiscal",
        email: `${randomUUID()}@example.invalid`, status: "active" } });
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio próprio",
        address: "Rua fiscal, 1", city_ibge_code: "3550308" } });
      const otherYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio alheio",
        address: "Rua fiscal, 2", city_ibge_code: "3550308" } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "YARD",
        yard_id: yard.id, created_by: user.id, updated_by: user.id } });
      const personal = new FiscalPersonalYardScope(new RlsUserAccessScopeRepository(role.client));
      const actor = { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: [] } as never;
      assert.equal(await personal.canActInYard(actor, yard.id), true);
      assert.equal(await personal.canActInYard(actor, otherYard.id), false);
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenant.id, user_id: user.id } });
      await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION",
        created_by: user.id, updated_by: user.id } });
      assert.equal(await personal.canActInYard(actor, yard.id), true);
      assert.equal(await personal.canActInYard(actor, otherYard.id), true);
    } finally {
      await role.drop();
      await admin.$disconnect();
    }
  });
}
