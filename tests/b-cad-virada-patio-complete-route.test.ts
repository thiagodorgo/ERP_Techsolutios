import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { LegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";

test("T-17/T-20 POST complete: critério, cadastro, repetição e alçada antes de delegar", async (t) => {
  const { createApp } = await import("../src/app.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const issueId = randomUUID();
  const yardId = randomUUID();
  const newUserId = randomUUID();
  let userWrites = 0;
  let offeredCompletion: boolean | undefined;
  let offeredUser: boolean;
  let roles: Role[] = ["tenant_admin"];
  let permissions: Permission[] = ["legacy_import:run", "legacy_import:hold_resolve"];
  let delegated = 0;
  let writes = 0;
  const repository = {
    async completeUser(actor, id, answers) {
      assert.equal(actor.tenantId, tenantId);
      assert.equal(id, issueId);
      assert.deepEqual(answers, { email: "corrigido@example.invalid" });
      userWrites++;
      return newUserId;
    },
    async completeYard(actor, id, input) {
      delegated++;
      assert.equal(actor.tenantId, tenantId);
      assert.equal(actor.userId, userId);
      assert.equal(id, issueId);
      if (writes > 0) return { kind: "already_decided", yardId };
      if (!input.answers.address) {
        const { creationRequirementMissing } = await import("../src/modules/creation-requirements/creation-requirements.js");
        throw creationRequirementMissing("yard", "address");
      }
      writes++;
      return { kind: "completed", yardId };
    },
  } satisfies Pick<LegacyImportIssueRepository, "completeYard" | "completeUser">;
  const service = new LegacyImportIssuesService({
    ...repository,
    async list() { return []; },
    async listWithSummary(_tenantId, _filters, scope) {
      offeredCompletion = scope?.includeCompletion;
      offeredUser = scope?.userCompletionActor !== undefined;
      return { data: [], summary: { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null } };
    },
    async summary() { return { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null }; },
    async countOpenBlockingIssues() { return 0; },
    async resolveIssue() { throw new Error("resolve genérico chamado"); },
  }, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] }, { listYardBranches: async () => [] });
  let resolved = 0;
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveLegacyImportIssuesService: async () => { resolved++; return service; },
    resolveLegacyImportIssuesAuthorization: async (actor) => {
      assert.equal(actor.tenantId, tenantId);
      assert.equal(actor.userId, userId);
      return { roles, permissions, source: "persistent_rbac" };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function complete(answers: Record<string, unknown>, sessionTenantId = tenantId, kind?: "user") {
    const token = await signAccessToken({ user_id: userId, tenant_id: sessionTenantId, email: "fixture@example.invalid", roles });
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/legacy-import/holds/${issueId}/complete`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ answers, kind }),
    });
    return { status: response.status, body: await response.json() };
  }

  assert.equal((await complete({ address: "Rua de teste" })).status, 403, "T-17 exige yard:create");
  assert.equal(delegated, 0);
  permissions.push("yard:create");
  const missing = await complete({});
  assert.equal(missing.status, 422);
  assert.equal(missing.body.error.field, "address");
  assert.equal(writes, 0);

  const completed = await complete({ address: "Rua de teste" });
  assert.deepEqual(completed, { status: 200, body: { data: { yardId } } });
  assert.deepEqual(await complete({ address: "Rua de teste" }), completed);
  assert.equal(writes, 1);

  permissions = ["legacy_import:run"];
  assert.equal((await complete({ address: "Rua de teste" })).status, 403);
  permissions = ["legacy_import:hold_resolve"];
  assert.equal((await complete({ address: "Rua de teste" })).status, 403);
  roles = ["platform_admin"];
  permissions = ["platform:legacy-import:run", "legacy_import:hold_resolve"];
  assert.equal((await complete({ address: "Rua de teste" }, "platform")).status, 403);
  assert.equal(resolved, 4);
  assert.equal(delegated, 3);
  permissions.push("yard:create");
  assert.deepEqual(await complete({ address: "Rua de teste" }), completed);
  assert.equal(writes, 1);

  roles = ["tenant_admin"];
  permissions = ["legacy_import:run", "legacy_import:hold_resolve"];
  assert.equal((await complete({ email: "malformado" }, tenantId, "user")).status, 400);
  assert.equal(userWrites, 0);
  assert.equal((await complete({ email: "corrigido@example.invalid" }, tenantId, "user")).status, 403, "T-20 exige users.manage");
  assert.equal(userWrites, 0);
  permissions.push("users.manage");
  assert.deepEqual(await complete({ email: "corrigido@example.invalid" }, tenantId, "user"), {
    status: 200, body: { data: { userId: newUserId } },
  });
  assert.equal(userWrites, 1);

  const reader = {
    tenantId, userId, roles: ["tenant_admin"] as const, explicitPermissions: true,
    permissions: ["legacy_import:read", "legacy_import:read_holds", "legacy_import:run"] as const,
  };
  await service.listWithSummary(reader, {});
  assert.equal(offeredCompletion, undefined, "T-17-permissão: a lista omite completação sem hold_resolve");
  const resolver = [...reader.permissions, "legacy_import:hold_resolve"] as const;
  await service.listWithSummary({ ...reader, permissions: resolver }, {});
  assert.equal(offeredCompletion, undefined, "Sem yard:create a lista omite a completação de pátio");
  await service.listWithSummary({ ...reader, permissions: [...resolver, "yard:create"] }, {});
  assert.equal(offeredCompletion, true, "T-17-permissão: a lista oferece completação com o predicado da rota");
  assert.equal(offeredUser, false);
  await service.listWithSummary({ ...reader, permissions: [...resolver, "users.manage"] }, {});
  assert.equal(offeredCompletion, undefined);
  assert.equal(offeredUser, true);
});
