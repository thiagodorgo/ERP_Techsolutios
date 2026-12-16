import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { createPrismaM08ProjectionTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M08-08 F2 isolamento exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  test("T-G2 escopo forjado pelo chamador nao amplia o ator", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const orgA = await createOrgWithUser(admin, { name: `M08 A ${suffix}`, slug: `m08-a-${suffix}`, email: `m08-a-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const orgB = await createOrgWithUser(admin, { name: `M08 B ${suffix}`, slug: `m08-b-${suffix}`, email: `m08-b-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const branchA = await admin.branch.create({ data: { tenant_id: orgA.tenantId, name: "A", code: `A-${suffix}` } });
    const branchB = await admin.branch.create({ data: { tenant_id: orgB.tenantId, name: "B", code: `B-${suffix}` } });
    const yardA = await admin.yard.create({ data: { tenant_id: orgA.tenantId, branch_id: branchA.id, name: "A", address: "A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: orgB.tenantId, branch_id: branchB.id, name: "B", address: "B" } });
    await admin.userAccessScope.create({ data: { tenant_id: orgA.tenantId, user_id: orgA.userId, scope_type: "YARD", yard_id: yardA.id, created_by: orgA.userId, updated_by: orgA.userId } });
    const batch = await admin.legacyImportBatch.create({ data: { tenant_id: orgA.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test", dictionary_version: "test", scope: "people", operator_id: orgA.userId, created_by: orgA.userId, updated_by: orgA.userId } });
    const role = await createEphemeralRole(admin, connectionString);
    const actor: AuthenticatedActor = { tenantId: orgA.tenantId, userId: orgA.userId, email: orgA.email, roles: ["tenant_admin"], authType: "jwt" };
    const reader = { async listByUserForTenant(userId: string, tenantId: string) { return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } }); } };
    try {
      const forgedContext = {
        actor,
        importBatchId: batch.id,
        accessScopeReader: reader,
        tenantId: orgB.tenantId,
        accessScopes: { organizationWide: true, yardIds: new Set([yardB.id]), branchIds: new Set([branchB.id]) },
      };
      const target = await createPrismaM08ProjectionTarget(role.client, forgedContext);

      const allowed = await target.runTable({ branchId: branchA.id, yardId: yardA.id }, (writer) =>
        writer.ensureParty({ kind: "PERSON", displayName: "Permitido A", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
      );
      assert.ok(allowed.id);

      await assert.rejects(
        target.runTable({ branchId: branchB.id, yardId: yardB.id }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado B", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );
      await assert.rejects(
        target.runTable({ yardId: randomUUID() }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado desconhecido", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );

      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: { startsWith: "Negado" } } }), 0);
      assert.equal(await admin.party.count({ where: { tenant_id: orgB.tenantId } }), 0);
      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: "Permitido A" } }), 1);
      const unchanged = await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } });
      assert.equal(unchanged.checkpoint, null);
      assert.equal(unchanged.rows_written, 0n);
    } finally {
      await role.drop();
      await admin.party.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.yard.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.branch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await cleanupIdentityFixture(admin, [orgA.tenantId, orgB.tenantId]);
      await admin.$disconnect();
    }
  });

  test("T-F2-YARD escopo YARD alcanca o proprio patio e nao os dos outros", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const orgA = await createOrgWithUser(admin, { name: `M08 A ${suffix}`, slug: `m08-ya-${suffix}`, email: `m08-ya-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const orgB = await createOrgWithUser(admin, { name: `M08 B ${suffix}`, slug: `m08-yb-${suffix}`, email: `m08-yb-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const branchA = await admin.branch.create({ data: { tenant_id: orgA.tenantId, name: "A", code: `A-${suffix}` } });
    const branchB = await admin.branch.create({ data: { tenant_id: orgB.tenantId, name: "B", code: `B-${suffix}` } });
    const yardA = await admin.yard.create({ data: { tenant_id: orgA.tenantId, branch_id: branchA.id, name: "A", address: "A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: orgB.tenantId, branch_id: branchB.id, name: "B", address: "B" } });
    await admin.userAccessScope.create({ data: { tenant_id: orgA.tenantId, user_id: orgA.userId, scope_type: "YARD", yard_id: yardA.id, created_by: orgA.userId, updated_by: orgA.userId } });
    const batch = await admin.legacyImportBatch.create({ data: { tenant_id: orgA.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test", dictionary_version: "test", scope: "people", operator_id: orgA.userId, created_by: orgA.userId, updated_by: orgA.userId } });
    const role = await createEphemeralRole(admin, connectionString);
    const actor: AuthenticatedActor = { tenantId: orgA.tenantId, userId: orgA.userId, email: orgA.email, roles: ["tenant_admin"], authType: "jwt" };
    const reader = { async listByUserForTenant(userId: string, tenantId: string) { return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } }); } };
    try {
      const target = await createPrismaM08ProjectionTarget(role.client, { actor, importBatchId: batch.id, accessScopeReader: reader });
      const allowed = await target.runTable({ yardId: yardA.id }, (writer) =>
        writer.ensureParty({ kind: "PERSON", displayName: "Permitido A", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
      );
      assert.ok(allowed.id);
      await assert.rejects(
        target.runTable({ yardId: yardB.id }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado B", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );
      await assert.rejects(
        target.runTable({ yardId: randomUUID() }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado desconhecido", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );
      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: { startsWith: "Negado" } } }), 0);
      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: "Permitido A" } }), 1);
      assert.equal(await admin.party.count({ where: { tenant_id: orgB.tenantId } }), 0);
    } finally {
      await role.drop();
      await admin.party.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.yard.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.branch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await cleanupIdentityFixture(admin, [orgA.tenantId, orgB.tenantId]);
      await admin.$disconnect();
    }
  });

  test("T-F2-BRANCH ator BRANCH alcanca o patio da propria filial e nao os dos outros", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const orgA = await createOrgWithUser(admin, { name: `M08 A ${suffix}`, slug: `m08-ba-${suffix}`, email: `m08-ba-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const orgB = await createOrgWithUser(admin, { name: `M08 B ${suffix}`, slug: `m08-bb-${suffix}`, email: `m08-bb-${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
    const branchA = await admin.branch.create({ data: { tenant_id: orgA.tenantId, name: "A", code: `A-${suffix}` } });
    const branchB = await admin.branch.create({ data: { tenant_id: orgB.tenantId, name: "B", code: `B-${suffix}` } });
    const yardA = await admin.yard.create({ data: { tenant_id: orgA.tenantId, branch_id: branchA.id, name: "A", address: "A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: orgB.tenantId, branch_id: branchB.id, name: "B", address: "B" } });
    await admin.userAccessScope.create({ data: { tenant_id: orgA.tenantId, user_id: orgA.userId, scope_type: "BRANCH", branch_id: branchA.id, created_by: orgA.userId, updated_by: orgA.userId } });
    const batch = await admin.legacyImportBatch.create({ data: { tenant_id: orgA.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test", dictionary_version: "test", scope: "people", operator_id: orgA.userId, created_by: orgA.userId, updated_by: orgA.userId } });
    const role = await createEphemeralRole(admin, connectionString);
    const actor: AuthenticatedActor = { tenantId: orgA.tenantId, userId: orgA.userId, email: orgA.email, roles: ["tenant_admin"], authType: "jwt" };
    const reader = { async listByUserForTenant(userId: string, tenantId: string) { return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } }); } };
    try {
      const target = await createPrismaM08ProjectionTarget(role.client, { actor, importBatchId: batch.id, accessScopeReader: reader });
      const allowed = await target.runTable({ branchId: branchA.id, yardId: yardA.id }, (writer) =>
        writer.ensureParty({ kind: "PERSON", displayName: "Permitido A", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
      );
      assert.ok(allowed.id);
      await assert.rejects(
        target.runTable({ branchId: branchB.id, yardId: yardB.id }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado B", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );
      await assert.rejects(
        target.runTable({ branchId: randomUUID() }, (writer) =>
          writer.ensureParty({ kind: "PERSON", displayName: "Negado desconhecido", documentType: "NONE", documentKey: null, identityConfidence: "PROVISIONAL" }),
        ),
        /legacy_m08_scope_denied/,
      );
      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: { startsWith: "Negado" } } }), 0);
      assert.equal(await admin.party.count({ where: { tenant_id: orgA.tenantId, display_name: "Permitido A" } }), 1);
      assert.equal(await admin.party.count({ where: { tenant_id: orgB.tenantId } }), 0);
    } finally {
      await role.drop();
      await admin.party.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.yard.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await admin.branch.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await cleanupIdentityFixture(admin, [orgA.tenantId, orgB.tenantId]);
      await admin.$disconnect();
    }
  });
}
