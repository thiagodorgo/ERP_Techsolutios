import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  DELEGATED_ONLY_PERMISSIONS,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";

test("T-04/T-08 leitura por ID usa 404 idêntico para ausente, outra organização e outro pátio", async () => {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const documentId = randomUUID();
  const ownYardId = randomUUID();
  const otherYardId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const rows = new Map([
    [documentId, { id: documentId, tenantId, yardId: ownYardId }],
    [otherYardId, { id: otherYardId, tenantId, yardId: otherYardId }],
    [otherTenantId, { id: otherTenantId, tenantId: otherTenantId, yardId: ownYardId }],
  ]);
  const service = new FiscalDocumentService(
    { findById: async (tenant: string, id: string) => {
      const row = rows.get(id);
      return row?.tenantId === tenant ? row : undefined;
    } } as never,
    {} as never,
    {} as never,
    { assertAccess: async (_actor: unknown, yardId: string) => {
      if (yardId !== ownYardId) throw new Error("yard_scope_forbidden");
    } },
  );
  const read = (id: string) => (service as unknown as { read: (who: typeof actor, id: string) => Promise<unknown> }).read(actor, id);
  assert.equal((await read(documentId) as { id: string }).id, documentId);
  const denied = await Promise.all([randomUUID(), otherTenantId, otherYardId].map(async (id) => {
    try { await read(id); return null; } catch (error) {
      const actual = error as { statusCode: number; code: string; reason: string; message: string };
      return { statusCode: actual.statusCode, code: actual.code, reason: actual.reason, message: actual.message };
    }
  }));
  assert.deepEqual(denied[0], { statusCode: 404, code: "NOT_FOUND", reason: "not_found", message: "Impound process was not found." });
  assert.deepEqual(denied[1], denied[0]);
  assert.deepEqual(denied[2], denied[0]);
});

test("T-35 nenhuma chave de ação fiscal nasce herdada", () => {
  for (const [role, permissions] of Object.entries({ ...ROLE_PERMISSIONS, ...LEGACY_ACCESS_ROLE_PERMISSIONS })) {
    for (const key of ["fiscal_documents:refresh", "fiscal_documents:cancel", "fiscal_documents:archive_rejected"]) {
      assert.equal(permissions.includes(key as never), false, `${role} herdou ${key}`);
    }
  }
});

test("T-27 as três chaves fiscais são delegadas individualmente e nunca por papel", () => {
  const fiscalActions = [
    "fiscal_documents:refresh",
    "fiscal_documents:cancel",
    "fiscal_documents:archive_rejected",
  ] as const;
  for (const key of fiscalActions) {
    assert.equal(PERMISSION_CATALOG.filter((candidate) => candidate === key).length, 1, `${key} deve existir uma vez no catálogo`);
    assert.equal(DELEGATED_ONLY_PERMISSIONS.filter((candidate) => candidate === key).length, 1, `${key} deve ser delegated-only`);
    for (const [role, permissions] of Object.entries({ ...ROLE_PERMISSIONS, ...LEGACY_ACCESS_ROLE_PERMISSIONS })) {
      assert.equal(permissions.includes(key as never), false, `${role} recebeu ${key}`);
    }
  }
});

test("T-09 ações fiscais exigem a chave individual da própria ação", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, { MemoryCoreSaasAdapter }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
  ]);
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = core.createTenant({ name: "Organização fiscal de teste", modules: ["patios"] });
  const roleSets = [
    ...Object.keys(ROLE_PERMISSIONS).map((role) => [role]),
    ["manager", "legacy_complement_manage_fiscal_documents"],
  ];
  const actors = roleSets.map((roles) => {
    const platformRole = roles.some((role) => role === "super_admin" || role === "platform_admin");
    const created = core.createUser({
      tenantId: tenant.id, name: `Ator ${roles.join("+")}`, email: `${randomUUID()}@example.invalid`,
      roles: platformRole ? ["tenant_admin"] : roles,
    });
    // A API de cadastro impede atribuir perfil de plataforma; a fixture representa a sessão de organização já existente.
    const user = platformRole ? store.saveUser({ ...created, roles }) : created;
    return { role: roles.join("+"), user };
  });
  const administrator = actors.find(({ role }) => role === "tenant_admin")!.user;
  const grantee = actors.find(({ role }) => role === "manager")!.user;
  const grant = core.upsertUserPermissionGrant({
    tenantId: tenant.id, userId: grantee.id, permission: "fiscal_documents:cancel",
    effect: "allow", startsAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 3_600_000),
    reason: "Controle de rota fiscal fechada",
  }, { tenantId: tenant.id, userId: administrator.id, roles: ["tenant_admin"],
    // Só concede quem tem: o administrador deste caso recebeu a chave antes.
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "fiscal_documents:cancel"], explicitPermissions: false });
  assert.equal(core.listUserPermissionGrants(grantee.id, tenant.id)[0]?.id, grant.id);
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const { role, user } of actors) {
      for (const action of ["refresh", "cancel", "archive"]) {
        const response = await fetch(`${baseUrl}/api/v1/fiscal/documents/${randomUUID()}/${action}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": tenant.id,
            "x-user-id": user.id,
            "x-role": user.roles[0]!,
          },
          body: JSON.stringify({ client_action_id: randomUUID(), reason: "Motivo de teste" }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = await response.json() as { error?: { reason?: string } };
        assert.equal(response.status, 403, `${role} ${action}: ${JSON.stringify(body)}`);
        assert.equal(body.error?.reason, "permission_required", `${role} ${action}`);
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
