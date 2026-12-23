import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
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

  test("T-S1/T-S2/T-S3: três organizações mantêm contagens, documento e espera isolados", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const organizations = [];
    const role = await createEphemeralRole(admin, connectionString);
    try {
      for (const label of ["A", "B", "C"]) {
        const org = await createOrgWithUser(admin, {
          name: `M08 isolamento ${label} ${suffix}`,
          slug: `m08-isolation-${label.toLowerCase()}-${suffix}`,
          email: `m08-isolation-${label.toLowerCase()}-${suffix}@example.invalid`,
          password: "Senha-M08-08-123!",
        });
        const branch = await admin.branch.create({
          data: { tenant_id: org.tenantId, name: `Filial ${label}`, code: `${label}-${suffix}` },
        });
        const yard = await admin.yard.create({
          data: { tenant_id: org.tenantId, branch_id: branch.id, name: `Pátio ${label}`, address: `Rua ${label}` },
        });
        const batch = await admin.legacyImportBatch.create({
          data: {
            tenant_id: org.tenantId,
            source_snapshot: `snapshot-${label}-${suffix}`,
            extractor_version: "test",
            transformer_version: "test",
            dictionary_version: "test",
            scope: "people",
            operator_id: org.userId,
            created_by: org.userId,
            updated_by: org.userId,
          },
        });
        organizations.push({ ...org, branchId: branch.id, yardId: yard.id, batchId: batch.id });
      }

      const partyIds: string[] = [];
      for (const org of organizations) {
        const actor: AuthenticatedActor = {
          tenantId: org.tenantId,
          userId: org.userId,
          email: org.email,
          roles: ["tenant_admin"],
          authType: "jwt",
        };
        // Cliente administrativo proposital: além do FORCE RLS medido abaixo, o predicado explícito de tenant
        // precisa impedir deduplicação cruzada mesmo quando a conexão tem bypass (M-06).
        const target = await createPrismaM08ProjectionTarget(admin, {
          actor,
          importBatchId: org.batchId,
          accessScopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
        });
        const created = await target.runTable(
          { branchId: org.branchId, yardId: org.yardId },
          async (writer) => {
            const party = await writer.ensureParty({
              kind: "PERSON",
              displayName: `Pessoa ${org.tenantId}`,
              documentType: "CPF",
              documentKey: "52998224725",
              documentCountry: "BR",
              identityConfidence: "CONFIRMED",
            });
            await writer.createIssue({
              tenant_id: org.tenantId,
              import_batch_id: org.batchId,
              source_table: "pessoas",
              source_key_ref: "mesma-chave",
              issue_code: "ORPHAN_PARENT",
              severity: "blocking",
              reason: "Espera sintética para provar isolamento.",
              created_by: org.userId,
              updated_by: org.userId,
            });
            return party;
          },
        );
        assert.equal(created.created, true);
        partyIds.push(created.id);
      }

      assert.equal(new Set(partyIds).size, 3, "T-S2: o mesmo documento gera três Party distintas");
      const counts = [];
      for (const org of organizations) {
        const visibleParties = await withTenantRls(role.client, org.tenantId, (tx) =>
          tx.party.findMany({
            where: { document_type: "CPF", document_key: "52998224725" },
            select: { id: true, tenant_id: true },
          }),
        );
        assert.deepEqual(visibleParties.map((party) => party.tenant_id), [org.tenantId]);
        counts.push(visibleParties.length);

        const visibleIssues = await withTenantRls(role.client, org.tenantId, (tx) =>
          tx.legacyImportIssue.findMany({
            where: { issue_code: "ORPHAN_PARENT" },
            select: { tenant_id: true, issue_code: true },
          }),
        );
        assert.deepEqual(
          visibleIssues,
          [{ tenant_id: org.tenantId, issue_code: "ORPHAN_PARENT" }],
          "T-S3: a espera e o mesmo issue_code não atravessam organização",
        );
      }
      assert.equal(counts.reduce((sum, count) => sum + count, 0), 3, "T-S1: contagens por organização somam o total");
      assert.equal(await admin.party.count({ where: { id: { in: partyIds } } }), 3);
    } finally {
      await role.drop();
      const tenantIds = organizations.map((org) => org.tenantId);
      if (tenantIds.length > 0) {
        await admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.party.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await cleanupIdentityFixture(admin, tenantIds);
      }
      await admin.$disconnect();
    }
  });
}
