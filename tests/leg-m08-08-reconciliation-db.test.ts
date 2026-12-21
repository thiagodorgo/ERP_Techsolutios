import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { applyLegacyM08People } from "../src/modules/legacy-import/importers/m08.import.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";
import { buildLegM0808Fixture } from "./helpers/leg-m08-08-fixture.js";

const connectionString = process.env.DATABASE_URL;

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

if (!connectionString) {
  test("B-LEG-M08-08 F3 exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  test("T-C1 soma fecha no Postgres com recontagem independente", async () => {
    const world = await createWorld("c1");
    try {
      const branch1 = await world.createBranch("EMP1");
      const branch2 = await world.createBranch("EMP2");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2"] });
      const result = await applyLegacyM08People({
        sourceSystem: "patio_legacy",
        importBatchId: world.batchId,
        inventory: inventoryRows(),
        sourceOrganizationMap: { EMP1: branch1, EMP2: branch2 },
        rows: fixture.rows,
        target: await world.peopleTarget(),
      });
      const batch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId } });
      assert.equal(batch.rows_read, BigInt(fixture.expected.totalRows));
      assert.equal(batch.rows_written, 30n);
      assert.equal(batch.rows_held, 4n);
      assert.equal(batch.rows_skipped_structure_only, 4n);
      assert.equal(batch.rows_read, batch.rows_written + batch.rows_held + batch.rows_skipped_structure_only);
      assert.deepEqual(result.reconciliation, { rowsRead: fixture.expected.totalRows, accounted: fixture.expected.totalRows, closed: true });
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: world.batchId } }), 24);
      assert.equal(await world.admin.party.count({ where: { tenant_id: world.tenantId } }), 12);
      assert.equal(await world.admin.partyMergeEvent.count({ where: { tenant_id: world.tenantId } }), 0);
    } finally {
      await world.close();
    }
  });

  test("T-C2 lote com espera bloqueante ou linha sem destino nao fecha", async () => {
    const world = await createWorld("c2");
    try {
      const branch = await world.createBranch("EMP1");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
      await applyLegacyM08People({
        sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
        sourceOrganizationMap: { EMP1: branch }, rows: fixture.rows, target: await world.peopleTarget(),
      });
      const issues = new LegacyImportIssuesService(new PrismaLegacyImportIssueRepository(world.roleClient));
      await assert.rejects(
        issues.assertBatchCanClose(world.tenantId, world.batchId),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_blocking_issues_open",
      );

      const secondBatchId = await world.createBatch("c2-duplicate");
      const people = fixture.rows.pessoas![0]!;
      await assert.rejects(
        applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: secondBatchId, inventory: inventoryRows(),
          sourceOrganizationMap: { EMP1: branch }, rows: { pessoas: [people, { ...people }] },
          target: await world.peopleTarget(secondBatchId),
        }),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
      );
      const secondBatch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: secondBatchId } });
      assert.equal(secondBatch.rows_read, 0n);
      assert.equal(secondBatch.rows_written, 0n);
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: secondBatchId } }), 0);
      assert.equal(await world.admin.legacyImportIssue.count({ where: { tenant_id: world.tenantId, import_batch_id: secondBatchId } }), 0);
    } finally {
      await world.close();
    }
  });

  test("T-C3 tres organizacoes tem relatorio e banco proprios", async () => {
    const worlds = await Promise.all([createWorld("c3-a"), createWorld("c3-b"), createWorld("c3-c")]);
    try {
      for (const [index, world] of worlds.entries()) {
        const codes = [`ORG${index + 1}A`, `ORG${index + 1}B`];
        const fixture = buildLegM0808Fixture({ organizations: codes });
        const firstBranch = await world.createBranch(codes[0]!);
        const secondBranch = await world.createBranch(codes[1]!);
        const result = await applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
          sourceOrganizationMap: { [codes[0]!]: firstBranch, [codes[1]!]: secondBranch },
          rows: { veiculos: fixture.rows.veiculos }, target: await world.peopleTarget(),
        });
        assert.deepEqual(Object.keys(result.byOrganization).sort(), [...codes].sort());
        const own = await withTenantRls(world.roleClient, world.tenantId, async (tx) => ({
          parties: await tx.party.count(),
          maps: await tx.legacyRecordMap.count(),
          issues: await tx.legacyImportIssue.count(),
        }));
        assert.deepEqual(own, { parties: 6, maps: 14, issues: 4 });
      }
    } finally {
      for (const world of worlds) await world.close();
    }
  });
}

async function createWorld(label: string) {
  const admin = createPrismaClient(connectionString!);
  const suffix = `${label}-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const org = await createOrgWithUser(admin, { name: suffix, slug: suffix, email: `${suffix}@example.invalid`, password: "Senha-M08-08-123!" });
  await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId } });
  const batch = await admin.legacyImportBatch.create({ data: {
    tenant_id: org.tenantId, source_snapshot: suffix, extractor_version: "test", transformer_version: "test",
    dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId,
  } });
  const role = await createEphemeralRole(admin, connectionString!);
  const actor: AuthenticatedActor = { tenantId: org.tenantId, userId: org.userId, email: `${suffix}@example.invalid`, roles: ["tenant_admin"], authType: "jwt" };
  const reader = {
    async listByUserForTenant(userId: string, tenantId: string) {
      return admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenantId } });
    },
  };
  const batchIds = [batch.id];
  return {
    admin,
    roleClient: role.client,
    tenantId: org.tenantId,
    userId: org.userId,
    batchId: batch.id,
    async createBranch(code: string) {
      const branch = await admin.branch.create({ data: { tenant_id: org.tenantId, name: `Filial ${code}`, code: `${code}-${suffix}` } });
      return branch.id;
    },
    async createBatch(snapshot: string) {
      const created = await admin.legacyImportBatch.create({ data: {
        tenant_id: org.tenantId, source_snapshot: `${snapshot}-${suffix}`, extractor_version: "test", transformer_version: "test",
        dictionary_version: "test", scope: "people", operator_id: org.userId, created_by: org.userId, updated_by: org.userId,
      } });
      batchIds.push(created.id);
      return created.id;
    },
    peopleTarget(importBatchId = batch.id) {
      return createPrismaM08PeopleTarget(role.client, { actor, importBatchId, accessScopeReader: reader });
    },
    async close() {
      await role.drop();
      const where = { tenant_id: org.tenantId };
      await admin.processPartyRole.deleteMany({ where });
      await admin.partyDocument.deleteMany({ where });
      await admin.partyContact.deleteMany({ where });
      await admin.partyKind.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where: { id: { in: batchIds } } });
      await admin.party.deleteMany({ where });
      await admin.branch.deleteMany({ where });
      await admin.userAccessScope.deleteMany({ where });
      await cleanupIdentityFixture(admin, [org.tenantId]);
      await admin.$disconnect();
    },
  };
}
