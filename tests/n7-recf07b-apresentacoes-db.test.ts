import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { RlsPrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";

const url = process.env.DATABASE_URL?.trim();
test("listagem recorta por pátio ou autoridade antes de contar e paginar", async () => {
  assert.ok(url, "DATABASE_URL é obrigatório para este teste");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url, createPrismaClient);
  const tenant = randomUUID();
  const authorityUser = randomUUID(), yardUser = randomUUID();
  const profile = randomUUID(), otherProfile = randomUUID();
  const yard = randomUUID(), otherYard = randomUUID();
  // A obrigação fora dos dois alcances vem primeiro na ordenação da lista.
  const cases = [
    { profileId: otherProfile, yardId: otherYard, dueAt: new Date("2026-12-01T12:00:00Z") },
    { profileId: profile, yardId: otherYard, dueAt: new Date("2026-12-02T12:00:00Z") },
    { profileId: otherProfile, yardId: yard, dueAt: new Date("2026-12-03T12:00:00Z") },
    { profileId: profile, yardId: yard, dueAt: new Date("2026-12-04T12:00:00Z") },
  ].map((record) => ({ ...record, processId: randomUUID(), presentationId: randomUUID() }));
  try {
    await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'Teste',$2)", tenant, `n7-${tenant}`);
    for (const user of [authorityUser, yardUser]) {
      await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Teste',$3)", user, tenant, `${user}@example.invalid`);
    }
    await admin.$executeRawUnsafe(
      "INSERT INTO jurisdiction_profiles (id,tenant_id,name,scope) VALUES ($1::uuid,$3::uuid,'Perfil A','PUBLIC_AGREEMENT'), ($2::uuid,$3::uuid,'Perfil B','PUBLIC_AGREEMENT')",
      profile, otherProfile, tenant,
    );
    const fixtureBranchId = await insertFilialSql(admin, tenant);
    for (const id of [yard, otherYard]) await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address, branch_id) VALUES ($1::uuid,$2::uuid,'Teste','Teste', $3::uuid)", id, tenant, fixtureBranchId);
    await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,jurisdiction_profile_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'AUTHORITY',$3::uuid,$2::uuid,$2::uuid)", tenant, authorityUser, profile);
    await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)", tenant, yardUser, yard);
    for (const { processId, presentationId, profileId, yardId, dueAt } of cases) {
      const release = randomUUID();
      await admin.$executeRawUnsafe(
        "INSERT INTO impound_processes (id,tenant_id,profile_id,yard_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'Teste',true,'Identificadores ilegíveis','RELEASED_FOR_REPAIR',now())",
        processId, tenant, profileId, yardId,
      );
      await admin.$executeRawUnsafe("INSERT INTO impound_releases (id,tenant_id,process_id,kind,status,repair_deadline) VALUES ($1::uuid,$2::uuid,$3::uuid,'FOR_REPAIR','AUTHORIZED',$4::timestamptz)", release, tenant, processId, dueAt);
      await admin.$executeRawUnsafe("INSERT INTO impound_presentations (id,tenant_id,process_id,release_id,due_at,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::timestamptz,$6::uuid,$6::uuid)", presentationId, tenant, processId, release, dueAt, authorityUser);
    }
    const service = new PresentationService(new RlsPrismaPresentationRepository(role.client), undefined, new RlsPrismaImpoundRepository(role.client), new RlsUserAccessScopeRepository(role.client));
    const [outside, byAuthority, byYard, shared] = cases;
    for (const [scope, userId, first] of [
      ["AUTHORITY", authorityUser, byAuthority],
      ["YARD", yardUser, byYard],
    ] as const) {
      const actor = { tenantId: tenant, userId, roles: [], permissions: [] } as const;
      const result = await service.list(actor, { page_size: 1 });
      assert.equal(result.total, 2, `${scope}: total inclui somente as obrigações no alcance`);
      assert.deepEqual(result.items.map(({ presentation }) => presentation.id), [first.presentationId]);
      const next = await service.list(actor, { page: 2, page_size: 1 });
      assert.equal(next.total, 2);
      assert.deepEqual(next.items.map(({ presentation }) => presentation.id), [shared.presentationId]);
      await assert.rejects(() => service.history(actor, outside.processId, outside.presentationId), { statusCode: 404, reason: "presentation_not_found" });
    }
  } finally {
    await admin.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of ["user_access_scopes", "impound_presentations", "impound_releases", "impound_processes", "yards", "jurisdiction_profiles", "users"]) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant);
      }
      await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenant);
      await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenant);
    });
    await role.drop();
    await admin.$disconnect();
  }
});
