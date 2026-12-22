// B-GRV-1034-CHAVE — sonda S4 do j1034b como teste: no alvo Prisma real, sob papel sem bypass de RLS,
// a mesma chave em duas empresas da mesma tabela não pode ser contada como gravada sem estar no acervo.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/auth/types/auth.types.js";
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
  test("B-GRV-1034-CHAVE exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  test("T-02 mesma chave em duas empresas da mesma tabela nao some no Postgres", async () => {
    const world = await createWorld("t02");
    try {
      const branch1 = await world.createBranch("EMP1");
      const branch2 = await world.createBranch("EMP2");
      const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2"] });
      const emp1 = fixture.rows.veiculos!.find((row) => row.ve_empresa === "EMP1")!;
      const emp2 = fixture.rows.veiculos!.find((row) => row.ve_empresa === "EMP2")!;
      const rows = { veiculos: [{ ...emp1, ve_id: "30" }, { ...emp2, ve_id: "30" }] };
      const roleFlags = await world.roleClient.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "select rolsuper, rolbypassrls from pg_roles where rolname = current_user",
      );
      assert.deepEqual(roleFlags, [{ rolsuper: false, rolbypassrls: false }]);
      await assert.rejects(
        applyLegacyM08People({
          sourceSystem: "patio_legacy", importBatchId: world.batchId, inventory: inventoryRows(),
          sourceOrganizationMap: { EMP1: branch1, EMP2: branch2 }, rows, target: await world.peopleTarget(),
        }),
        (error: unknown) => typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
      );
      const batch = await world.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: world.batchId } });
      const archived = await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, import_batch_id: world.batchId } });
      assert.equal(batch.rows_read, 1n);
      assert.equal(batch.rows_written, 1n);
      assert.equal(archived, 1);
      assert.equal(batch.rows_written, BigInt(archived));
      assert.equal(await world.admin.historicalRecord.count({ where: { tenant_id: world.tenantId, branch_id: branch2 } }), 0);
    } finally {
      await world.close();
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
