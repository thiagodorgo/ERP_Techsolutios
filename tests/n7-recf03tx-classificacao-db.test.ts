import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
test("T-F03TX-DB: concessão retirada após a verificação inicial impede a gravação", async () => {
  assert.ok(url, "DATABASE_URL é obrigatório");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { buildPrismaFiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { setBranchResourceScopeHooksForTests } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url, createPrismaClient);
  try {
    const tenantId = randomUUID();
    const tag = randomUUID().slice(0, 8);
    await admin.$executeRaw`INSERT INTO tenants (id,name,slug) VALUES (${tenantId}::uuid, ${`Fiscal ${tag}`}, ${`f03tx-${tag}`})`;
    const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Fiscal", email: `f03tx-${tag}@example.test` } });
    const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: `f03${tag}` } });
    await admin.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,branch_id,created_by,updated_by) VALUES (${tenantId}::uuid,${user.id}::uuid,'BRANCH',${branch.id}::uuid,${user.id}::uuid,${user.id}::uuid)`;
    let called = false;
    setBranchResourceScopeHooksForTests({ beforeResourceLockInTx: async () => {
      called = true;
      await admin.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${user.id}::uuid FOR NO KEY UPDATE`;
        await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: user.id } });
      });
    } });
    const service = buildPrismaFiscalService(role.client);
    const actor = { tenantId, userId: user.id, roles: [], permissions: ["fiscal_config:manage"] };
    await assert.rejects(
      service.createServiceClassification(actor, {
        branch_id: branch.id,
        service_code: "F03TX",
        description: "Teste",
        effective_from: "2026-01-01",
      }),
      (error: any) => error.statusCode === 403 && error.reason === "branch_scope_forbidden",
    );
    assert.equal(called, true);
    assert.equal(await admin.fiscalServiceClassification.count({ where: { tenant_id: tenantId, service_code: "F03TX" } }), 0);
  } finally {
    setBranchResourceScopeHooksForTests();
    await role.drop();
    await admin.$disconnect();
  }
});
