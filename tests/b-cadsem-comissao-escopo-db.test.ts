import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { RlsPrismaCommissionRepository } from "../src/modules/commissions/commission-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o teste de banco");

test("FK composta de política recusa pátio de outra organização", async () => {
  const db = createPrismaClient(url);
  const tenantA = randomUUID(), tenantB = randomUUID(), yard = randomUUID(), suffix = randomUUID();
  try {
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'A',$3),($2::uuid,'B',$4)", tenantA, tenantB, `f18-a-${suffix}`, `f18-b-${suffix}`);
    const branchId = await insertFilialSql(db, tenantB);
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address,branch_id) VALUES ($1::uuid,$2::uuid,'Pátio','Endereço',$3::uuid)", yard, tenantB, branchId);
    await assert.rejects(db.$executeRawUnsafe("INSERT INTO commission_policies (tenant_id,name,scope,vertical,effective_from,yard_id,updated_at) VALUES ($1::uuid,'inválida','yard','field_services',now(),$2::uuid,now())", tenantA, yard), /commission_policies_yard_fkey/);
    await db.$executeRawUnsafe("INSERT INTO commission_policies (tenant_id,name,scope,vertical,effective_from,yard_id,updated_at) VALUES ($1::uuid,'válida','yard','field_services',now(),$2::uuid,now())", tenantB, yard);
    const count = await db.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM commission_policies WHERE tenant_id=$1::uuid AND name='inválida'", tenantA);
    assert.equal(count[0]?.count, 0n);
  } finally {
    await db.$disconnect();
  }
});

test("criação de comissão exige critérios e recusa pátio de outro tenant", async () => {
  const db = createPrismaClient(url);
  const role = await createEphemeralRole(db, url);
  const tenantA = randomUUID(), tenantB = randomUUID(), userId = randomUUID(), yard = randomUUID(), suffix = randomUUID();
  try {
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'A',$3),($2::uuid,'B',$4)", tenantA, tenantB, `f18-ca-${suffix}`, `f18-cb-${suffix}`);
    await db.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuário',$3)", userId, tenantA, `f18-c-${suffix}@example.test`);
    await db.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenantA, userId);
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenantA, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
    const branchId = await insertFilialSql(db, tenantB);
    await db.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address,branch_id) VALUES ($1::uuid,$2::uuid,'Pátio','Endereço',$3::uuid)", yard, tenantB, branchId);
    const actor = { tenantId: tenantA, userId, roles: [], permissions: [] };
    const service = new CommissionService(new RlsPrismaCommissionRepository(role.client));
    const body = { name: "Comissão", vertical: "field_services", effectiveFrom: "2026-01-01", rules: [] };
    await assert.rejects(service.createPolicy(actor, body), { statusCode: 422, reason: "policy_scope_incomplete" });
    await assert.rejects(service.createPolicy(actor, { ...body, scope: "yard", yardId: yard }), { statusCode: 404, reason: "policy_yard_not_found" });
    const created = await service.createPolicy(actor, { ...body, scope: "tenant" });
    assert.equal(created.scope, "tenant");
    await assert.rejects(service.createPolicy(actor, { ...body, scope: "tenant" }), { statusCode: 409, reason: "policy_name_exists" });
    assert.equal(await db.commissionPolicy.count({ where: { tenant_id: tenantA } }), 1);
  } finally {
    await role.drop();
    await db.$disconnect();
  }
});
